import { join } from 'node:path';

import { z } from 'zod';

import { nowIso } from '../../ids.js';
import { agentsDir } from './agent.store.js';
import { JsonStore } from '../json-store.js';
import {
  isClaimableQueuedInboxItem,
  isReadInEndedRun,
  isDeferredQueuedInboxItem,
  isHeldInboxItem,
  isPrimaryRunningInboxItem,
  InboxItemSchema,
  type InboxItem,
} from '../../../shared/inbox.js';

// The wake queue file has two sections, and a third when needed:
// - `items`: active work only — `queued` items and unsettled `running` items (#377).
// - `seen`: compact dedupe markers for settled item ids, for every item kind.
//   Settling an item atomically moves its id from `items` to `seen` in one file
//   update, so enqueue dedupe never depends on another store (the message
//   ledger remains history, not dedupe authority). Markers are pruned by age
//   and count; the retention window comfortably covers transport redelivery
//   horizons and the memory-coherence per-day id scheme (2-day catchup).
// - `unreadable`: rows this version can't read, kept as they are. A newer Anima
//   writes kinds an older one doesn't know, and after a downgrade one such row
//   would otherwise stop the agent's whole queue. Every read tries them again, so
//   a version that knows them runs them.
export interface WakeQueueSeenMarker {
  kind: string;
  settledAt: string;
}

export interface WakeQueueFile {
  items: Record<string, InboxItem>;
  seen: Record<string, WakeQueueSeenMarker>;
  unreadable?: Record<string, unknown>;
}

export const WAKE_SEEN_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
export const WAKE_SEEN_MAX_ENTRIES = 4096;

// Legacy status values that predate the current enum. Remap them on read so
// old queue entries don't break validation.
const LEGACY_STATUS_MAP: Record<string, string> = {
  received: 'completed',
};

const WakeQueueSeenMarkerSchema = z.object({
  kind: z.string(),
  settledAt: z.string(),
});

export const WakeQueueFileSchema = z.preprocess(
  migrateWakeQueueFile,
  z.object({
    items: z.record(z.string(), z.unknown()),
    seen: z.record(z.string(), WakeQueueSeenMarkerSchema),
    unreadable: z.record(z.string(), z.unknown()).optional(),
  }).transform(({ items: rows, seen, unreadable: kept }): WakeQueueFile => {
    const items: Record<string, InboxItem> = {};
    const unreadable: Record<string, unknown> = {};
    for (const [id, row] of Object.entries({ ...kept, ...rows })) {
      const item = InboxItemSchema.safeParse(row);
      if (item.success) items[id] = item.data;
      else unreadable[id] = row;
    }
    return { items, seen, ...(Object.keys(unreadable).length > 0 ? { unreadable } : {}) };
  }),
);

// v1 files were a flat Record<id, InboxItem>. #383 additionally retained
// settled memory_coherence items in that flat map as dedupe markers. Migrate:
// active rows become `items`, settled memory_coherence rows become `seen`
// markers, and any other settled row (pre-#377 leftovers) is dropped.
function migrateWakeQueueFile(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { items: {}, seen: {} };
  const record = raw as Record<string, unknown>;
  if (isV2Shape(record)) return record;
  const items: Record<string, unknown> = {};
  const seen: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(record)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const item = remapLegacyStatus(value as Record<string, unknown>);
    const handling = (item.handling ?? {}) as Record<string, unknown>;
    if (isActiveHandling(handling)) {
      items[id] = item;
      continue;
    }
    if (item.kind === 'memory_coherence') {
      seen[id] = {
        kind: 'memory_coherence',
        settledAt: firstString(
          handling.settledAt,
          handling.completedAt,
          handling.failedAt,
          handling.updatedAt,
        ) ?? nowIso(),
      };
    }
  }
  return { items, seen };
}

function isV2Shape(record: Record<string, unknown>): boolean {
  return (
    typeof record.items === 'object' && record.items !== null && !Array.isArray(record.items) &&
    typeof record.seen === 'object' && record.seen !== null && !Array.isArray(record.seen)
  );
}

function remapLegacyStatus(item: Record<string, unknown>): Record<string, unknown> {
  const { handling } = item as { handling?: Record<string, unknown> };
  if (!handling || typeof handling.status !== 'string') return item;
  const mapped = LEGACY_STATUS_MAP[handling.status];
  if (!mapped) return item;
  return { ...item, handling: { ...handling, status: mapped } };
}

function isActiveHandling(handling: Record<string, unknown>): boolean {
  if (handling.status === 'queued') return true;
  return handling.status === 'running' && !handling.settledAt;
}

function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string');
}

export const getWakeQueueFileStore = (agentId: string): JsonStore<WakeQueueFile> =>
  new JsonStore<WakeQueueFile>({
    empty: () => ({ items: {}, seen: {} }),
    parse: (value) => normalizedWakeQueueFile(WakeQueueFileSchema.parse(value)),
    path: () => join(agentsDir(), agentId, 'wake-queue.json'),
  });

const warnedUnreadable = new Set<string>();

function warnAboutUnreadable(agentId: string, unreadable: Record<string, unknown> = {}): void {
  for (const [id, row] of Object.entries(unreadable)) {
    const key = `${agentId}/${id}`;
    if (warnedUnreadable.has(key)) continue;
    warnedUnreadable.add(key);
    const kind = (row as { kind?: unknown } | null)?.kind;
    console.warn(`Agent ${agentId}: this version of Anima can't read queue item ${id} (kind ${String(kind)}). It stays in the queue for a version that can.`);
  }
}

interface WakeQueueFilePersistence {
  read(): Promise<WakeQueueFile>;
  update(op: (current: WakeQueueFile) => WakeQueueFile | Promise<WakeQueueFile>): Promise<WakeQueueFile>;
}

/**
 * How far back from the last follow-up a run read the others are delivered again
 * after that run ended early. The agent may not have dealt with those yet.
 */
export const READ_AGAIN_WINDOW_MS = 10 * 60 * 1000;

export interface TakeNextRunnableInput {
  currentWorkerId?: string;
  isWorkerAlive: (workerId: string, claimedAt?: string) => boolean;
  now?: Date;
  /** Called with the follow-ups this claim settled because an ended run had read them. */
  onReadSettled?: (items: InboxItem[]) => void;
  staleRunningMs?: number;
  workerId: string;
}

export interface TakeNextRunnableResult {
  item?: InboxItem;
  recovered: InboxItem[];
  /** Follow-ups settled because the agent read them in a run that has ended. */
  settled: InboxItem[];
}

export class WakeQueueStore {
  constructor(
    readonly agentId: string,
    private readonly store: WakeQueueFilePersistence = getWakeQueueFileStore(agentId),
  ) {}

  async find(itemId: string): Promise<InboxItem | undefined> {
    return (await this.read()).items[itemId];
  }

  /** True when the id is active work or a settled dedupe marker. */
  async has(itemId: string): Promise<boolean> {
    const file = await this.read();
    return Boolean(file.items[itemId] ?? file.seen[itemId] ?? file.unreadable?.[itemId]);
  }

  /**
   * `holdUntilRun` inserts context that must not wake the agent. It is held only
   * while the agent is doing no work, decided in the same update; during work it is
   * queued normally so that run takes it.
   */
  async insertIfAbsent(event: InboxItem, options: { holdUntilRun?: boolean } = {}): Promise<{ inserted: boolean; item: InboxItem }> {
    const parsed = activeInboxItem(event);
    let result: { inserted: boolean; item: InboxItem } | undefined;
    await this.update((current) => {
      const existing = current.items[parsed.id];
      if (existing) {
        result = { inserted: false, item: existing };
        return current;
      }
      if (current.seen[parsed.id] || current.unreadable?.[parsed.id]) {
        result = { inserted: false, item: parsed };
        return current;
      }
      const hold = options.holdUntilRun && !hasRunningAgentWork(current.items);
      const item = hold ? { ...parsed, handling: { ...parsed.handling, heldAt: nowIso() } } : parsed;
      result = { inserted: true, item };
      return { items: { ...current.items, [item.id]: item }, seen: current.seen };
    });
    if (!result) throw new Error(`Wake queue insert failed: ${parsed.id}`);
    return result;
  }

  /**
   * Release held context so it can wake the agent. `replacement` (same id and kind)
   * replaces the held content in the same update, keeping its queue position.
   * Returns false, changing nothing, when the item is no longer held.
   */
  async releaseHeld(itemId: string, replacement?: InboxItem): Promise<boolean> {
    const update = replacement ? activeInboxItem(replacement) : undefined;
    let released = false;
    await this.update((current) => {
      const item = current.items[itemId];
      if (!item || !isHeldInboxItem(item)) return current;
      if (update && (update.id !== itemId || update.kind !== item.kind)) throw new Error(`Held item replacement mismatch: ${itemId}`);
      released = true;
      const source = update ? { ...update, handling: item.handling } as InboxItem : item;
      return { items: { ...current.items, [itemId]: releasedItem(source, nowIso()) }, seen: current.seen };
    });
    return released;
  }

  /** Settle held context to seen without delivering it. Undefined when it is not held. */
  async withdrawHeld(itemId: string): Promise<InboxItem | undefined> {
    let withdrawn: InboxItem | undefined;
    await this.update((current) => {
      const item = current.items[itemId];
      if (!item || !isHeldInboxItem(item)) return current;
      withdrawn = item;
      const items = { ...current.items };
      delete items[itemId];
      return { items, seen: withSeenMarker(current.seen, item, nowIso()) };
    });
    return withdrawn;
  }

  /**
   * Clear `stagedAt` so workers may claim. No-op if missing, claimed, or already published.
   */
  async publishStaged(itemId: string): Promise<InboxItem | undefined> {
    let published: InboxItem | undefined;
    await this.update((current) => {
      const item = current.items[itemId];
      if (!item || item.handling.status !== 'queued' || item.handling.workerId) return current;
      if (!item.handling.stagedAt) return current;
      const now = nowIso();
      const handling = { ...item.handling, updatedAt: now };
      delete handling.stagedAt;
      published = { ...item, handling };
      return { items: { ...current.items, [itemId]: published }, seen: current.seen };
    });
    return published;
  }

  /**
   * Remove an unclaimed queued item and record it as seen. Used to compensate
   * an enqueue that later turns out to be a duplicate (legacy ledger horizon).
   * Returns undefined when the item is absent or already claimed.
   */
  async withdrawQueued(itemId: string): Promise<InboxItem | undefined> {
    const settled = await this.withdrawQueuedBatch([itemId]);
    return settled[0];
  }

  /**
   * Atomically settle a set of still-claimable queued items (no worker, not
   * staged) to seen. Used by cursor-delivery same-surface coalescing so the
   * selected set moves in one queue-store update.
   */
  async withdrawQueuedBatch(itemIds: string[]): Promise<InboxItem[]> {
    if (itemIds.length === 0) return [];
    const want = new Set(itemIds);
    const settled: InboxItem[] = [];
    await this.update((current) => {
      settled.length = 0;
      let seen = current.seen;
      const items = { ...current.items };
      let changed = false;
      const now = nowIso();
      for (const itemId of want) {
        const item = items[itemId];
        if (!item || item.handling.status !== 'queued' || item.handling.workerId) continue;
        if (item.handling.stagedAt) continue;
        settled.push(item);
        delete items[itemId];
        seen = withSeenMarker(seen, item, now);
        changed = true;
      }
      return changed ? { items, seen } : current;
    });
    return settled;
  }

  /**
   * Drop an uncommitted staged row without a seen tombstone so the same fire id
   * can be staged again after cancel/snooze. No-op if missing, published, or claimed.
   */
  async abandonStaged(itemId: string): Promise<InboxItem | undefined> {
    let abandoned: InboxItem | undefined;
    await this.update((current) => {
      const item = current.items[itemId];
      if (
        !item
        || item.handling.status !== 'queued'
        || item.handling.workerId
        || !item.handling.stagedAt
      ) {
        return current;
      }
      abandoned = item;
      const items = { ...current.items };
      delete items[itemId];
      return { items, seen: current.seen };
    });
    return abandoned;
  }

  async replaceItem(item: InboxItem): Promise<InboxItem> {
    const parsed = activeInboxItem(item);
    await this.update((current) => {
      if (!current.items[parsed.id]) throw new Error(`Wake queue item not found: ${parsed.id}`);
      return { items: { ...current.items, [parsed.id]: parsed }, seen: current.seen };
    });
    return parsed;
  }

  async replaceQueuedItem(item: InboxItem): Promise<boolean> {
    const parsed = activeInboxItem(item);
    let replaced = false;
    await this.update((current) => {
      const currentItem = current.items[parsed.id];
      if (!currentItem || currentItem.handling.status !== 'queued') return current;
      replaced = true;
      return {
        items: { ...current.items, [parsed.id]: { ...parsed, handling: currentItem.handling } },
        seen: current.seen,
      };
    });
    return replaced;
  }

  async list(): Promise<InboxItem[]> {
    return Object.values((await this.read()).items)
      .sort((a, b) => itemSortAt(a).localeCompare(itemSortAt(b)));
  }

  /** Whether takeNextRunnable has anything to do. Claims and changes nothing. */
  async hasRunnable(input: TakeNextRunnableInput): Promise<boolean> {
    const file = await this.read();
    // Said here and not on every read: `anima` commands read the queue in their own process.
    warnAboutUnreadable(this.agentId, file.unreadable);
    return hasPotentialRunnableWork(file, input, (input.now ?? new Date()).getTime());
  }

  async takeNextRunnable(input: TakeNextRunnableInput): Promise<TakeNextRunnableResult> {
    let result: TakeNextRunnableResult | undefined;
    const now = input.now ?? new Date();
    const nowText = now.toISOString();
    const nowMs = now.getTime();
    if (!await this.hasRunnable({ ...input, now })) return { recovered: [], settled: [] };

    await this.update((current) => {
      const next = { ...current.items };
      const recovered: InboxItem[] = [];
      const settled: InboxItem[] = [];
      const lostFollowups = new Map<string, InboxItem[]>();
      let seen = current.seen;
      let changed = false;
      for (const [itemId, item] of Object.entries(current.items)) {
        if (item.handling.status !== 'running') continue;
        if (!shouldRecoverRunningItem(item, input, nowMs)) continue;
        const parentItemId = item.handling.appendedToItemId;
        if (parentItemId) {
          lostFollowups.set(parentItemId, [...lostFollowups.get(parentItemId) ?? [], item]);
          continue;
        }
        // The run died with its process, so its item continues as after a restart.
        const wasRunning = isPrimaryRunningInboxItem(item);
        const requeued = requeuedItem(item, nowText, {
          ...(item.handling.drainRequestedAt || wasRunning ? { resumeReason: 'runtime_restart' as const } : {}),
          interrupted: wasRunning && !item.handling.drainRequestedAt,
        });
        next[itemId] = requeued;
        recovered.push(requeued);
        changed = true;
      }
      for (const followups of lostFollowups.values()) {
        for (const requeued of requeuedFollowups(followups, nowText)) {
          next[requeued.id] = requeued;
          recovered.push(requeued);
          changed = true;
        }
      }
      for (const item of Object.values(next)) {
        if (!isReadInEndedRun(item)) continue;
        delete next[item.id];
        seen = withSeenMarker(seen, item, nowText);
        settled.push(settledItem(item, 'completed', nowText));
        changed = true;
      }

      if (Object.values(next).some((item) => isPrimaryRunningInboxItem(item))) {
        result = { recovered, settled };
        return changed ? { items: next, seen } : current;
      }

      const item = Object.values(next)
        .filter((candidate) => isClaimableQueuedInboxItem(candidate, nowMs))
        .sort((a, b) => itemSortAt(a).localeCompare(itemSortAt(b)))[0];
      if (!item) {
        result = { recovered, settled };
        return changed ? { items: next, seen } : current;
      }

      const claimed = withHandling(item, {
        startedAt: nowText,
        status: 'running',
        workerId: input.workerId,
      }, nowText);
      // Claim always publishes: stagedAt must not survive onto a running item.
      if (claimed.handling.stagedAt) delete claimed.handling.stagedAt;
      next[item.id] = claimed;
      // The agent is starting work, so held context joins it as ordinary follow-ups.
      if (isAgentWork(item)) releaseAllHeld(next, nowText);
      result = { item: claimed, recovered, settled };
      return { items: next, seen };
    });
    return result ?? { recovered: [], settled: [] };
  }

  async complete(itemId: string): Promise<void> {
    await this.settleItem(itemId);
  }

  async fail(itemId: string): Promise<void> {
    await this.settleItem(itemId);
  }

  /**
   * Atomically settle a still-deferred queued item to `seen` and insert a new
   * claimable retry wake. One file update so the old notBefore cannot fire
   * after the retry is created (and a concurrent retry races cleanly).
   */
  async swapDeferredForRetry(
    itemId: string,
    buildRetry: (previous: InboxItem, now: string) => InboxItem,
  ): Promise<SwapDeferredForRetryResult> {
    let result: SwapDeferredForRetryResult | undefined;
    await this.update((current) => {
      const previous = current.items[itemId];
      if (!previous) {
        result = { kind: 'not_found' };
        return current;
      }
      if (previous.handling.workerId) {
        result = { kind: 'race' };
        return current;
      }
      if (!isDeferredQueuedInboxItem(previous)) {
        result = { kind: 'not_deferred' };
        return current;
      }
      const now = nowIso();
      const retry = activeInboxItem(buildRetry(previous, now));
      if (retry.id === previous.id || current.items[retry.id] || current.seen[retry.id]) {
        result = { kind: 'race' };
        return current;
      }
      const items = { ...current.items };
      delete items[itemId];
      items[retry.id] = retry;
      result = { kind: 'ok', previous, retry };
      return {
        items,
        seen: withSeenMarker(current.seen, previous, now),
      };
    });
    return result ?? { kind: 'race' };
  }

  async completeAppendedTo(parentItemId: string): Promise<InboxItem[]> {
    return this.settleAppendedTo(parentItemId, 'completed');
  }

  async failAppendedTo(parentItemId: string): Promise<InboxItem[]> {
    return this.settleAppendedTo(parentItemId, 'failed');
  }

  async takeQueuedBatch(input: {
    activeItemId: string;
    itemIds: string[];
    workerId: string;
  }): Promise<InboxItem[]> {
    let claimed: InboxItem[] = [];
    await this.update((current) => {
      const active = current.items[input.activeItemId];
      if (
        !active ||
        active.handling.status !== 'running' ||
        active.handling.workerId !== input.workerId
      ) return current;
      const selected: InboxItem[] = [];
      for (const itemId of input.itemIds) {
        const item = current.items[itemId];
        if (!item || !isClaimableQueuedInboxItem(item)) return current;
        selected.push(item);
      }
      const now = nowIso();
      claimed = selected.map((item) => withHandling(item, {
        claimedForItemId: input.activeItemId,
        startedAt: now,
        status: 'running',
        workerId: input.workerId,
      }, now));
      const items = { ...current.items };
      for (const item of claimed) items[item.id] = item;
      // Real work joining a run (e.g. Dreaming) wakes the agent like a claim does.
      if (claimed.some(isAgentWork)) releaseAllHeld(items, now);
      return { items, seen: current.seen };
    });
    return claimed;
  }

  async requestDrain(input: {
    itemId: string;
    timeoutMs: number;
  }): Promise<InboxItem> {
    return this.updateItem(input.itemId, (item, now) => withHandling(item, {
      drainRequestedAt: now,
      drainTimeoutMs: input.timeoutMs,
    }, now));
  }

  async clearDrainRequest(itemId: string): Promise<InboxItem> {
    return this.updateItem(itemId, (item, now) => {
      const handling = { ...item.handling };
      delete handling.drainRequestedAt;
      delete handling.drainTimeoutMs;
      return { ...item, handling: { ...handling, updatedAt: now } };
    });
  }

  async requeue(itemId: string, options: RequeueOptions = {}): Promise<void> {
    await this.updateItem(itemId, (item, now) => requeuedItem(item, now, options));
  }

  async requeueBatch(itemIds: string[]): Promise<InboxItem[]> {
    const updated: InboxItem[] = [];
    const selected = new Set(itemIds);
    await this.update((current) => {
      const now = nowIso();
      const items = { ...current.items };
      for (const item of Object.values(current.items)) {
        if (!selected.has(item.id)) continue;
        const next = requeuedItem(item, now);
        items[item.id] = next;
        updated.push(next);
      }
      return updated.length > 0 ? { items, seen: current.seen } : current;
    });
    return updated;
  }

  /**
   * Put the follow-ups of a run that ended early back in the queue. The ones the
   * agent has read stay in its session, so only the last of them are delivered
   * again. With `sessionLost` the agent starts without that session and gets all.
   */
  async requeueAppendedTo(
    parentItemId: string,
    options: { sessionLost?: boolean } = {},
  ): Promise<InboxItem[]> {
    let updated: InboxItem[] = [];
    await this.update((current) => {
      const now = nowIso();
      const followups = Object.values(current.items).filter((item) => (
        item.handling.status === 'running' && item.handling.appendedToItemId === parentItemId
      ));
      updated = options.sessionLost
        ? followups.map((item) => requeuedItem(item, now))
        : requeuedFollowups(followups, now);
      if (updated.length === 0) return current;
      const items = { ...current.items };
      for (const item of updated) items[item.id] = item;
      return { items, seen: current.seen };
    });
    return updated;
  }

  /** Forget where the cursors stood, once they are back there. */
  async clearShownAfter(itemIds: string[]): Promise<void> {
    await this.update((current) => {
      const items = { ...current.items };
      for (const itemId of itemIds) {
        const item = items[itemId];
        if (!item?.handling.shownAfter) continue;
        const { shownAfter: _, ...handling } = item.handling;
        items[itemId] = { ...item, handling };
      }
      return { items, seen: current.seen };
    });
  }

  /** Remember where the cursors stand before the first prompt of `itemId` moves them. */
  async recordShownAfter(
    itemId: string,
    shownAfter: NonNullable<InboxItem['handling']['shownAfter']>,
  ): Promise<void> {
    await this.updateItem(itemId, (item, now) => withHandling(item, { shownAfter }, now));
  }

  /**
   * Attach queued items to the run of `parentItemId`, whose first prompt shows them,
   * unless something else took them in the meantime. They count as handed to the
   * provider when the run began, as that item itself does.
   */
  async attachShown(input: {
    itemIds: string[];
    parentItemId: string;
    workerId: string;
  }): Promise<InboxItem[]> {
    const attached: InboxItem[] = [];
    await this.update((current) => {
      attached.length = 0;
      const now = nowIso();
      const startedAt = current.items[input.parentItemId]?.handling.startedAt ?? now;
      const items = { ...current.items };
      for (const itemId of input.itemIds) {
        const item = items[itemId];
        if (!item || !isClaimableQueuedInboxItem(item)) continue;
        items[itemId] = withHandling(item, {
          appendedAt: startedAt,
          appendedToItemId: input.parentItemId,
          startedAt,
          status: 'running',
          workerId: input.workerId,
        }, now);
        attached.push(items[itemId]);
      }
      return attached.length > 0 ? { items, seen: current.seen } : current;
    });
    return attached;
  }

  /** Settle what the first prompt of `itemId` showed besides that item. Returns what this settled. */
  async settleShown(itemId: string, shownItemIds: string[]): Promise<InboxItem[]> {
    const settled: InboxItem[] = [];
    await this.update((current) => {
      settled.length = 0;
      const now = nowIso();
      const items = { ...current.items };
      let seen = current.seen;
      for (const shownItemId of shownItemIds) {
        const shown = items[shownItemId];
        if (shown?.handling.appendedToItemId !== itemId) continue;
        settled.push(shown);
        delete items[shownItemId];
        seen = withSeenMarker(seen, shown, now);
      }
      const item = items[itemId];
      if (item?.handling.shownAfter) {
        const { shownAfter: _, ...handling } = item.handling;
        items[itemId] = { ...item, handling };
      }
      return { items, seen };
    });
    return settled;
  }

  /** Record that the provider gave these running items to the agent's model. */
  async markRead(itemIds: string[]): Promise<void> {
    await this.update((current) => {
      const now = nowIso();
      const items = { ...current.items };
      let changed = false;
      for (const itemId of itemIds) {
        const item = items[itemId];
        if (!item || item.handling.status !== 'running' || item.handling.readAt) continue;
        items[itemId] = withHandling(item, { readAt: now }, now);
        changed = true;
      }
      return changed ? { items, seen: current.seen } : current;
    });
  }

  /**
   * Requeue the follow-ups appended to `parentItemId` after `appendedSince`,
   * leaving the others running for the caller to settle.
   * Only the earliest requeued item carries `resumeReason`, so the next run
   * shows its note once.
   */
  async requeueAppendedSince(
    parentItemId: string,
    appendedSince: string,
    options: { resumeReason?: 'stalled_run' } = {},
  ): Promise<InboxItem[]> {
    const updated: InboxItem[] = [];
    await this.update((current) => {
      const now = nowIso();
      updated.length = 0;
      const selected = Object.values(current.items)
        .filter((item) => item.handling.status === 'running'
          && item.handling.appendedToItemId === parentItemId
          && item.handling.appendedAt !== undefined
          && item.handling.appendedAt > appendedSince)
        .sort((a, b) => itemSortAt(a).localeCompare(itemSortAt(b)));
      if (selected.length === 0) return current;
      const items = { ...current.items };
      selected.forEach((item, index) => {
        const next = requeuedItem(item, now, index === 0 ? options : {});
        items[item.id] = next;
        updated.push(next);
      });
      return { items, seen: current.seen };
    });
    return updated;
  }

  async requestStop(itemId: string): Promise<InboxItem> {
    return this.updateItem(itemId, (item, now) => withHandling(item, { stopRequestedAt: now }, now));
  }

  async markRunning(input: {
    itemId: string;
    startedAt?: string;
    workerId: string;
  }): Promise<InboxItem> {
    return this.updateItem(input.itemId, (item, now) => withHandling(item, {
      startedAt: input.startedAt ?? item.handling.startedAt ?? now,
      status: 'running',
      workerId: input.workerId,
    }, now));
  }

  async markAppended(input: {
    itemId: string;
    parentItemId: string;
    workerId: string;
  }): Promise<InboxItem> {
    return this.updateItem(input.itemId, (item, now) => withHandling(item, {
      appendedAt: now,
      appendedToItemId: input.parentItemId,
      startedAt: item.handling.startedAt ?? now,
      status: 'running',
      workerId: input.workerId,
    }, now));
  }

  /**
   * Mark a batch as appended to `parentItemId`. `appendedAt` is when the batch
   * was handed to the provider; it defaults to now.
   */
  async markAppendedBatch(input: {
    appendedAt?: string;
    itemIds: string[];
    parentItemId: string;
    shownAfter?: ReadonlyMap<string, NonNullable<InboxItem['handling']['shownAfter']>>;
    workerId: string;
  }): Promise<InboxItem[]> {
    const updated: InboxItem[] = [];
    await this.update((current) => {
      const selected = input.itemIds.map((itemId) => {
        const item = current.items[itemId];
        if (
          !item ||
          item.handling.status !== 'running' ||
          item.handling.workerId !== input.workerId ||
          item.handling.appendedToItemId
        ) throw new Error(`Wake queue batch changed before append commit: ${input.itemIds.join(', ')}`);
        return item;
      });
      const now = nowIso();
      const items = { ...current.items };
      for (const item of selected) {
        const shownAfter = input.shownAfter?.get(item.id);
        const next = withHandling(item, {
          appendedAt: input.appendedAt ?? now,
          appendedToItemId: input.parentItemId,
          ...(shownAfter ? { shownAfter } : {}),
          startedAt: item.handling.startedAt ?? now,
          status: 'running',
          workerId: input.workerId,
        }, now);
        items[item.id] = next;
        updated.push(next);
      }
      return { items, seen: current.seen };
    });
    return updated;
  }

  async markSettled(input: {
    itemId: string;
    workerId: string;
  }): Promise<InboxItem | undefined> {
    let updated: InboxItem | undefined;
    await this.update((current) => {
      const item = current.items[input.itemId];
      if (!item || item.handling.workerId !== input.workerId) return current;
      const now = nowIso();
      updated = withHandling(item, { settledAt: now }, now);
      const items = { ...current.items };
      delete items[input.itemId];
      return { items, seen: withSeenMarker(current.seen, item, now) };
    });
    return updated;
  }

  private async settleItem(itemId: string): Promise<void> {
    let found = false;
    await this.update((current) => {
      const item = current.items[itemId];
      if (!item) return current;
      found = true;
      const items = { ...current.items };
      delete items[itemId];
      return { items, seen: withSeenMarker(current.seen, item, nowIso()) };
    });
    if (!found) throw new Error(`Wake queue item not found: ${itemId}`);
  }

  private async settleAppendedTo(
    parentItemId: string,
    outcome: 'completed' | 'failed',
  ): Promise<InboxItem[]> {
    const updated: InboxItem[] = [];
    await this.update((current) => {
      const now = nowIso();
      updated.length = 0;
      const items: Record<string, InboxItem> = {};
      let seen = current.seen;
      for (const [itemId, item] of Object.entries(current.items)) {
        if (item.handling.status === 'running' && item.handling.appendedToItemId === parentItemId) {
          updated.push(settledItem(item, outcome, now));
          seen = withSeenMarker(seen, item, now);
        } else {
          items[itemId] = item;
        }
      }
      return updated.length > 0 ? { items, seen } : current;
    });
    return updated;
  }

  private async updateItem(
    itemId: string,
    update: (item: InboxItem, now: string) => InboxItem,
  ): Promise<InboxItem> {
    const item = await this.updateItemIfPresent(itemId, update);
    if (!item) throw new Error(`Wake queue item not found: ${itemId}`);
    return item;
  }

  private async updateItemIfPresent(
    itemId: string,
    update: (item: InboxItem, now: string) => InboxItem | undefined,
  ): Promise<InboxItem | undefined> {
    let updated: InboxItem | undefined;
    await this.update((current) => {
      const item = current.items[itemId];
      if (!item) return current;
      const nextItem = update(item, nowIso());
      if (!nextItem) return current;
      updated = nextItem;
      return { items: { ...current.items, [itemId]: updated }, seen: current.seen };
    });
    return updated;
  }

  private async read(): Promise<WakeQueueFile> {
    return normalizedWakeQueueFile(await this.store.read());
  }

  private async update(
    op: (current: WakeQueueFile) => WakeQueueFile,
  ): Promise<void> {
    await this.store.update((rawCurrent) => {
      const current = normalizedWakeQueueFile(rawCurrent);
      const next = op(current);
      if (next === current) return rawCurrent;
      // The file schema would set a bad row aside; one we write ourselves is a bug.
      for (const [id, item] of Object.entries(next.items)) {
        if (item !== current.items[id]) InboxItemSchema.parse(item);
      }
      return { ...current, items: next.items, seen: pruneSeen(next.seen, Date.now()) };
    });
  }
}

function withHandling(
  item: InboxItem,
  patch: Partial<InboxItem['handling']>,
  now: string,
): InboxItem {
  return { ...item, handling: { ...item.handling, ...patch, updatedAt: now } };
}

function settledItem(item: InboxItem, outcome: 'completed' | 'failed', now: string): InboxItem {
  return withHandling(
    item,
    outcome === 'completed'
      ? { completedAt: now, status: 'completed' }
      : { failedAt: now, status: 'failed' },
    now,
  );
}

function itemSortAt(item: InboxItem): string {
  return item.handling.queuedAt ?? item.handling.startedAt ?? item.handling.updatedAt;
}

export interface RequeueOptions {
  /** Bounded rate-limit deferral counter carried on the requeued item. */
  deferrals?: number;
  /** Anima went down during the item's run without a requested restart: count it. */
  interrupted?: boolean;
  /** Keep the item queued but unclaimable until this ISO instant. */
  notBefore?: string;
  resumeReason?: 'deferred_retry' | 'runtime_restart' | 'stalled_run';
}

export type SwapDeferredForRetryResult =
  | { kind: 'ok'; previous: InboxItem; retry: InboxItem }
  | { kind: 'not_deferred' }
  | { kind: 'not_found' }
  | { kind: 'race' };

// Memory maintenance passes run on a schedule; they are not the agent waking for work.
function isAgentWork(item: InboxItem): boolean {
  return item.kind !== 'memory_coherence';
}

function hasRunningAgentWork(items: Record<string, InboxItem>): boolean {
  return Object.values(items).some((item) => item.handling.status === 'running' && isAgentWork(item));
}

function releaseAllHeld(items: Record<string, InboxItem>, now: string): void {
  for (const [id, item] of Object.entries(items)) if (isHeldInboxItem(item)) items[id] = releasedItem(item, now);
}

function releasedItem(item: InboxItem, now: string): InboxItem {
  const handling = { ...item.handling, updatedAt: now };
  delete handling.heldAt;
  return { ...item, handling };
}

function requeuedItem(
  item: InboxItem,
  now: string,
  options: RequeueOptions = {},
): InboxItem {
  const handling = { ...item.handling };
  delete handling.startedAt;
  delete handling.workerId;
  delete handling.appendedAt;
  delete handling.appendedToItemId;
  delete handling.claimedForItemId;
  delete handling.settledAt;
  delete handling.drainRequestedAt;
  delete handling.drainTimeoutMs;
  delete handling.resumeReason;
  delete handling.notBefore;
  delete handling.readAt;
  return {
    ...item,
    handling: {
      ...handling,
      ...(options.resumeReason ? { resumeReason: options.resumeReason } : {}),
      ...(options.notBefore ? { notBefore: options.notBefore } : {}),
      ...(options.deferrals !== undefined ? { deferrals: options.deferrals } : {}),
      ...(options.interrupted ? { interruptions: (item.handling.interruptions ?? 0) + 1 } : {}),
      status: 'queued',
      updatedAt: now,
    },
  };
}

/**
 * Requeue the follow-ups of a run that ended early. One the agent hasn't read is
 * delivered as it was. One it has read is in its session, so it is delivered again
 * only when it was among the last ones read, and only once: a run that ends early
 * each time then has less to read each time. The very last one is always delivered
 * again, so the agent wakes up to what the run left open. A Linear request stays
 * open until it is answered, so it is always delivered again.
 */
function requeuedFollowups(followups: InboxItem[], now: string): InboxItem[] {
  const readMs = (item: InboxItem): number => (
    item.kind !== 'linear' && item.handling.readAt ? Date.parse(item.handling.readAt) : Number.NaN
  );
  const lastRead = followups.filter((item) => Number.isFinite(readMs(item)))
    .sort((a, b) => readMs(b) - readMs(a) || itemSortAt(b).localeCompare(itemSortAt(a)))[0];
  return followups.map((item) => {
    const requeued = requeuedItem(item, now);
    if (!lastRead || !Number.isFinite(readMs(item))) return requeued;
    const again = item === lastRead
      || (!item.handling.readBefore && readMs(lastRead) - readMs(item) <= READ_AGAIN_WINDOW_MS);
    delete requeued.handling.shownAfter; // Read too, with the item.
    return withHandling(requeued, again ? { readBefore: true } : { readInEndedRun: true }, now);
  });
}

function withSeenMarker(
  seen: Record<string, WakeQueueSeenMarker>,
  item: InboxItem,
  settledAt: string,
): Record<string, WakeQueueSeenMarker> {
  return { ...seen, [item.id]: { kind: item.kind, settledAt } };
}

function pruneSeen(
  seen: Record<string, WakeQueueSeenMarker>,
  nowMs: number,
): Record<string, WakeQueueSeenMarker> {
  const fresh = Object.entries(seen).filter(([, marker]) => {
    const settledMs = Date.parse(marker.settledAt);
    return Number.isNaN(settledMs) || nowMs - settledMs < WAKE_SEEN_RETENTION_MS;
  });
  const bounded = fresh.length > WAKE_SEEN_MAX_ENTRIES
    ? fresh
        .sort(([, a], [, b]) => b.settledAt.localeCompare(a.settledAt))
        .slice(0, WAKE_SEEN_MAX_ENTRIES)
    : fresh;
  return Object.fromEntries(bounded);
}

// Injected persistences (tests) may hand back legacy flat files or items in
// non-active states; normalize to the v2 shape with active-only items.
function normalizedWakeQueueFile(file: WakeQueueFile): WakeQueueFile {
  const migrated = migrateWakeQueueFile(file) as WakeQueueFile;
  const items = Object.fromEntries(
    Object.entries(migrated.items ?? {}).filter(([, item]) => isActiveWakeQueueItem(item)),
  );
  return { ...migrated, items, seen: migrated.seen ?? {} };
}

function isActiveWakeQueueItem(item: InboxItem): boolean {
  return item.handling.status === 'queued' || (item.handling.status === 'running' && !item.handling.settledAt);
}

function activeInboxItem(item: InboxItem): InboxItem {
  const parsed = InboxItemSchema.parse(item);
  if (
    parsed.handling.status !== 'queued' &&
    (parsed.handling.status !== 'running' || parsed.handling.settledAt)
  ) {
    throw new Error(`Wake queue only stores active items; got ${parsed.handling.status} for ${parsed.id}`);
  }
  return parsed;
}

function shouldRecoverRunningItem(
  item: InboxItem,
  input: TakeNextRunnableInput,
  nowMs: number,
): boolean {
  const workerAlive = item.handling.workerId
    ? input.isWorkerAlive(item.handling.workerId, item.handling.startedAt)
    : false;
  const workerReplaced = workerChangedInCurrentProcess(item.handling.workerId, input.currentWorkerId);
  return !workerAlive || workerReplaced || staleRunningItem(item, nowMs, input.staleRunningMs);
}

function hasPotentialRunnableWork(
  file: WakeQueueFile,
  input: TakeNextRunnableInput,
  nowMs: number,
): boolean {
  return Object.values(file.items).some((item) => (
    isClaimableQueuedInboxItem(item, nowMs) ||
    (item.handling.status === 'running' && shouldRecoverRunningItem(item, input, nowMs))
  ));
}

function workerChangedInCurrentProcess(
  itemWorkerId: string | undefined,
  currentWorkerId: string | undefined,
): boolean {
  if (!itemWorkerId || !currentWorkerId || itemWorkerId === currentWorkerId) return false;
  const itemPid = workerPid(itemWorkerId);
  const currentPid = workerPid(currentWorkerId);
  return itemPid !== undefined && itemPid === currentPid;
}

function workerPid(workerId: string): number | undefined {
  const pidText = workerId.split(':').at(-1);
  const pid = pidText ? Number.parseInt(pidText, 10) : Number.NaN;
  return Number.isFinite(pid) && pid > 0 ? pid : undefined;
}

function staleRunningItem(item: InboxItem, nowMs: number, staleRunningMs: number | undefined): boolean {
  if (staleRunningMs === undefined || staleRunningMs <= 0) return false;
  const startedAtMs = Date.parse(item.handling.startedAt ?? item.handling.updatedAt);
  const updatedAtMs = Date.parse(item.handling.updatedAt);
  if (Number.isNaN(startedAtMs) || Number.isNaN(updatedAtMs)) return false;
  return nowMs - startedAtMs >= staleRunningMs && nowMs - updatedAtMs >= staleRunningMs;
}
