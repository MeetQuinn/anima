import { dateKey } from '@/lib/format';
import { buildActivityFeed, buildMessageFeed, type ActivityFeedItem } from '@/lib/activity-feed';
import { isNarrativeStep } from '@/lib/activities';
import { inboundText, isMessageItem, isRuntimePost } from '@/lib/message-model';
import type { Activity as ActivityRecord, AgentActivityFeedPage } from '@shared/activity';
import type { AgentMessageHistoryPage, AgentMessageRecord } from '@shared/messages';

export type Step = Extract<ActivityFeedItem, { kind: 'step' }>;
export type LinearStep = Extract<ActivityFeedItem, { kind: 'linear-api' }>;

export type DayBlock = { type: 'msgs' | 'steps' | 'system'; items: ActivityFeedItem[] };

export type TimelineEntry =
  | { type: 'conv'; ts: number; timestamp: string; item: ActivityFeedItem }
  | { type: 'lifecycle'; ts: number; timestamp: string; step: Step }
  | { type: 'fold'; ts: number; timestamp: string; id: string; steps: (Step | LinearStep)[] };

type TimelineAtom =
  | { ts: number; timestamp: string; kind: 'conv'; item: ActivityFeedItem }
  | { ts: number; timestamp: string; kind: 'lifecycle'; step: Step }
  | { ts: number; timestamp: string; kind: 'fold'; step: Step | LinearStep };

export function mergeActivityPages(
  pages: AgentActivityFeedPage[] | undefined,
): Pick<AgentActivityFeedPage, 'events'> | undefined {
  if (!pages?.length) return undefined;
  const eventMap = new Map<string, ActivityRecord>();
  for (const page of pages) {
    for (const event of page.events ?? []) {
      eventMap.set(event.activityId, event);
    }
  }
  return { events: Array.from(eventMap.values()) };
}

export function mergeMessagePages(
  pages: AgentMessageHistoryPage[] | undefined,
): Pick<AgentMessageHistoryPage, 'entries'> | undefined {
  if (!pages?.length) return undefined;
  const messageMap = new Map<string, AgentMessageRecord>();
  for (const page of pages) {
    for (const entry of page.entries ?? []) {
      messageMap.set(entry.messageId, entry);
    }
  }
  return { entries: Array.from(messageMap.values()) };
}

// The conversation spine is built in two halves that change at different
// rates: message rows follow the message ledger; send-hold rows and Linear
// writes follow the activity feed. Keeping them separate lets the view memoise
// each half on its own input, so an activity-only poll (the common case while
// an agent works) keeps every message item's identity and the memoised message
// rows skip.
export function buildMessageConversationItems(
  messagesData: Pick<AgentMessageHistoryPage, 'entries'> | undefined,
  { insideIssue = false } = {},
): ActivityFeedItem[] {
  if (!messagesData) return [];
  return buildMessageFeed(messagesData)
    .filter((item) => (isMessageItem(item) && !isRoutineRuntimePost(item)) || item.kind === 'system-event')
    .map((item) =>
      item.kind === 'message-in' && item.message.linearKind === 'notification' ? linearEvent(item, insideIssue) : item,
    );
}

// Anima acknowledges Linear work on its own ("Received by Anima…"). Nobody asked
// and the agent never saw it, so only its trouble notices stay.
function isRoutineRuntimePost(item: ActivityFeedItem): boolean {
  return isRuntimePost(item) && !(item.kind === 'message-out' && item.linearKind === 'error');
}

// An issue changed and nobody said anything, so it reads as a line, not a message.
// The server words these for the agent ("unassigned you from ANI-5"); a reader
// gets the issue first, which is also the part a phone must not cut off. Inside
// the issue's own conversation the header already names it.
function linearEvent(item: Extract<ActivityFeedItem, { kind: 'message-in' }>, insideIssue: boolean): ActivityFeedItem {
  const { message, surface } = item;
  const text = inboundText(message);
  const name = message.actorDisplayName ?? message.actor;
  const actor = name === 'Linear' ? undefined : name;
  const [, change, key] = /^(changed the status of|unassigned you from) (.+)$/.exec(text) ?? [];
  const issue = key === 'the issue' ? 'Issue' : key;
  const happened = change?.startsWith('changed') ? 'status changed' : 'unassigned';
  const body = change
    ? [insideIssue ? happened[0]!.toUpperCase() + happened.slice(1) : `${issue} ${happened}`, actor && `by ${actor}`].filter(Boolean).join(' ')
    : [actor, text].filter(Boolean).join(' ');
  return {
    kind: 'system-event',
    eventKind: 'linear',
    label: 'Linear',
    body,
    ...(surface.issueTitle && !insideIssue ? { meta: surface.issueTitle } : {}),
    ...(surface.href ? { href: surface.href } : {}),
    timestamp: item.timestamp,
  };
}

// Conversation rows that live only on the activity stream (never the message
// ledger): send-hold rows, so held never silently vanishes and never renders
// as an empty message-out, and Linear API calls, which join the steps around them.
export function buildActivityConversationItems(
  activitiesData: Pick<AgentActivityFeedPage, 'events'> | undefined,
): ActivityFeedItem[] {
  if (!activitiesData) return [];
  return buildActivityFeed(activitiesData, false).filter(
    (item) =>
      (item.kind === 'system-event' && item.eventKind === 'held') || item.kind === 'linear-api',
  );
}

export function combineConversationItems(
  fromMessages: ActivityFeedItem[],
  fromActivity: ActivityFeedItem[],
): ActivityFeedItem[] {
  if (fromActivity.length === 0) return fromMessages;
  return [...fromMessages, ...fromActivity].sort((a, b) =>
    a.timestamp.localeCompare(b.timestamp),
  );
}

export function buildConversationItems(
  messagesData: Pick<AgentMessageHistoryPage, 'entries'> | undefined,
  activitiesData?: Pick<AgentActivityFeedPage, 'events'> | undefined,
): ActivityFeedItem[] {
  return combineConversationItems(
    buildMessageConversationItems(messagesData),
    buildActivityConversationItems(activitiesData),
  );
}

export function buildStepItems(
  activitiesData: Pick<AgentActivityFeedPage, 'events'> | undefined,
): Step[] {
  if (!activitiesData) return [];
  const feed = buildActivityFeed(activitiesData, false);
  const failedProviderToolIds = new Set<string>();
  for (const item of feed) {
    if (item.kind === 'step' && item.activity.type === 'tool.call.failed') {
      const pid = item.activity.payload?.['providerToolId'];
      if (typeof pid === 'string' && pid) failedProviderToolIds.add(pid);
    }
  }
  let compactingAt = -Infinity;
  return feed.filter((item): item is Step => {
    if (item.kind !== 'step') return false;
    if (!isNarrativeStep(item.activity)) return false;
    // The runtime repeats this every half minute until it is done. Say it once
    // for each compaction.
    const [, compaction] = /\.compact\.(started|completed|failed)$/.exec(String(item.activity.payload?.['eventType'])) ?? [];
    if (compaction === 'started') {
      const repeated = Date.parse(item.timestamp) - compactingAt < 60_000;
      compactingAt = Date.parse(item.timestamp);
      if (repeated) return false;
    } else if (compaction) compactingAt = -Infinity;
    if (item.activity.type === 'tool.call.started' && failedProviderToolIds.size > 0) {
      const pid = item.activity.payload?.['providerToolId'];
      if (typeof pid === 'string' && pid && failedProviderToolIds.has(pid)) return false;
    }
    return true;
  });
}

export function sortConversationItems(conversationItems: ActivityFeedItem[]): ActivityFeedItem[] {
  return [...conversationItems].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
}

export function latestMessageKey(conversationItems: ActivityFeedItem[]): string | null {
  if (conversationItems.length === 0) return null;
  let maxTs = conversationItems[0]!.timestamp;
  for (const item of conversationItems) {
    if (item.timestamp > maxTs) maxTs = item.timestamp;
  }
  return `${conversationItems.length}|${maxTs}`;
}

export function isSpecialSystemStep(activity: ActivityRecord): boolean {
  return activity.type === 'runtime.aborted' || activity.type === 'memory_coherence.outcome';
}

export function atomRank(
  kind: 'conv-in' | 'conv-out' | 'lifecycle' | 'fold',
  idle: boolean,
): number {
  if (kind === 'conv-in') return 0;
  if (kind === 'conv-out') return 1;
  if (kind === 'lifecycle') return 2;
  return idle ? 4 : 3;
}

export function buildBlocks(items: ActivityFeedItem[]): DayBlock[] {
  const blocks: DayBlock[] = [];
  for (const item of items) {
    const type: DayBlock['type'] =
      item.kind === 'step' ? 'steps' : item.kind === 'system-event' ? 'system' : 'msgs';
    const last = blocks[blocks.length - 1];
    if (last && last.type === type) last.items.push(item);
    else blocks.push({ type, items: [item] });
  }
  return blocks;
}

export function buildTimelineByDay(
  conversationItems: ActivityFeedItem[],
  stepItems: Step[],
): [string, TimelineEntry[]][] {
  const atoms: TimelineAtom[] = [];
  for (const item of conversationItems) {
    const ts = Date.parse(item.timestamp);
    if (!Number.isFinite(ts)) continue;
    // Reading or changing an issue is work, like any other tool call.
    if (item.kind === 'linear-api') atoms.push({ ts, timestamp: item.timestamp, kind: 'fold', step: item });
    else atoms.push({ ts, timestamp: item.timestamp, kind: 'conv', item });
  }
  for (const step of stepItems) {
    const ts = Date.parse(step.timestamp);
    if (!Number.isFinite(ts)) continue;
    if (isSpecialSystemStep(step.activity)) {
      atoms.push({ ts, timestamp: step.timestamp, kind: 'lifecycle', step });
    } else {
      atoms.push({ ts, timestamp: step.timestamp, kind: 'fold', step });
    }
  }

  const rankOf = (atom: TimelineAtom): number => {
    if (atom.kind === 'conv') {
      return atomRank(atom.item.kind === 'message-in' ? 'conv-in' : 'conv-out', false);
    }
    if (atom.kind === 'lifecycle') return atomRank('lifecycle', false);
    return atomRank('fold', atom.step.kind === 'step' && atom.step.activity.type === 'runtime.completed');
  };

  const days = new Map<string, TimelineAtom[]>();
  for (const atom of atoms) {
    const key = dateKey(atom.timestamp);
    const list = days.get(key);
    if (list) list.push(atom);
    else days.set(key, [atom]);
  }

  const result: [string, TimelineEntry[]][] = [];
  for (const [day, list] of days) {
    list.sort((a, b) => a.ts - b.ts || rankOf(a) - rankOf(b));
    const entries: TimelineEntry[] = [];
    let pending: (Step | LinearStep)[] = [];
    const flush = () => {
      if (pending.length === 0) return;
      const first = pending[0]!;
      entries.push({
        type: 'fold',
        ts: Date.parse(first.timestamp),
        timestamp: first.timestamp,
        id: `fold:${first.kind === 'step' ? first.activity.activityId : first.timestamp}`,
        steps: pending,
      });
      pending = [];
    };
    for (const atom of list) {
      if (atom.kind === 'fold') {
        pending.push(atom.step);
        continue;
      }
      flush();
      if (atom.kind === 'conv') {
        entries.push({ type: 'conv', ts: atom.ts, timestamp: atom.timestamp, item: atom.item });
      } else {
        entries.push({ type: 'lifecycle', ts: atom.ts, timestamp: atom.timestamp, step: atom.step });
      }
    }
    flush();
    result.push([day, entries]);
  }
  result.sort(([a], [b]) => a.localeCompare(b));
  return result;
}

export function oldestConversationTimestamp(conversationItems: ActivityFeedItem[]): number | null {
  let min = Infinity;
  for (const item of conversationItems) {
    const timestamp = Date.parse(item.timestamp);
    if (Number.isFinite(timestamp) && timestamp < min) min = timestamp;
  }
  return min === Infinity ? null : min;
}

export function oldestActivityTimestamp(
  activitiesData: Pick<AgentActivityFeedPage, 'events'> | undefined,
): number | null {
  if (!activitiesData?.events.length) return null;
  let min = Infinity;
  for (const event of activitiesData.events) {
    const timestamp = Date.parse(event.createdAt);
    if (Number.isFinite(timestamp) && timestamp < min) min = timestamp;
  }
  return min === Infinity ? null : min;
}

export function activityCoverageDecision(input: {
  oldestMessageTs: number | null;
  oldestActivityTs: number | null;
  interleaving: boolean;
  hasNextActivityPage: boolean;
  isFetchingNextActivityPage: boolean;
}): { activityCoversMessages: boolean; shouldFetchMoreActivity: boolean } {
  const activityCoversMessages =
    input.oldestMessageTs === null ||
    (input.oldestActivityTs !== null && input.oldestActivityTs <= input.oldestMessageTs);
  return {
    activityCoversMessages,
    shouldFetchMoreActivity:
      input.interleaving &&
      !activityCoversMessages &&
      input.hasNextActivityPage &&
      !input.isFetchingNextActivityPage,
  };
}

export function latestCurrentItemActivity(input: {
  currentItemId: string | undefined;
  currentItemStartedAt: string | undefined;
  activitiesData: Pick<AgentActivityFeedPage, 'events'> | undefined;
}): ActivityRecord | undefined {
  if (!input.currentItemId || !input.activitiesData) return undefined;
  const activities = input.activitiesData.events;
  const itemActivities = input.currentItemStartedAt
    ? activities.filter((activity) => activity.createdAt >= input.currentItemStartedAt!)
    : activities;
  if (!itemActivities.length) return undefined;
  return itemActivities.reduce((latest, activity) =>
    activity.createdAt > latest.createdAt ? activity : latest,
  );
}

export function currentTurnHasStep(input: {
  currentItemId: string | undefined;
  currentItemStartedAt: string | undefined;
  stepItems: Step[];
}): boolean {
  if (!input.currentItemId || !input.currentItemStartedAt) return false;
  return input.stepItems.some(
    (item) =>
      item.activity.createdAt >= input.currentItemStartedAt! &&
      !isSpecialSystemStep(item.activity),
  );
}
