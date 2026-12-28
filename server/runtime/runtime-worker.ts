import { randomUUID } from 'node:crypto';

import type { AgentRuntime } from '../providers/contract.js';
import type { ProviderSessionCorruptionError } from '../providers/session-corruption.js';
import { defaultAgentRegistryService } from '../agents/agent.service.js';
import { errorMessage, nowIso } from '../ids.js';
import { PROVIDER_IDLE_TIMEOUT_MS_DEFAULT } from '../../shared/agent-config.js';
import type { WakeQueueService } from '../inbox/wake-queue.service.js';
import { onWake } from '../inbox/wake-signal.js';
import {
  memoryCoherenceDigest,
  recordMemoryCoherenceCompleted,
  recordMemoryCoherenceFailed,
} from '../memory/memory-coherence-outcome.js';
import { readRestartDrainActive } from './intake-gate.js';
import type {
  ItemStopReason,
  RuntimeWorkerConfig,
  RuntimeItemContext,
} from './types.js';
import { isHeldInboxItem, isReadInEndedRun, type InboxItem } from '../../shared/inbox.js';
import { AgentRuntimeBridge } from './runtime-bridge.js';
import { runtimeContextForItem, runtimeContextForItemId } from './context.js';
import { clearActiveRuntimeItem, setActiveRuntimeItem } from './active-item.js';
import {
  recordRuntimeAborted,
  recordRuntimeEvent,
  recordSessionRotationActivity,
} from './activity.js';
import { STALL_WITH_WAITING_INPUT_MS, startActiveRunControl, type ActiveRunHandle } from './active-run-control.js';
import { appendQueuedFollowupsUntilFinished } from './followup-appender.js';
import {
  isProviderRateLimitedError,
  recordFinalRuntimeFailure,
  runProviderWithCrashRetries,
  type ProviderRetryOptions,
} from './provider-runner.js';
import { classifyProviderRetry } from '../providers/provider-retry.js';
import { RunInterruptedError, type RuntimeItemFailure } from './failure-notice.js';
import { FirstPrompt } from './first-prompt.js';
import { defaultAgentHealthService, isProviderFailureReason } from './agent-health.service.js';
import { runtimeSessionServiceForAgent } from './runtime-session.service.js';
import { activitiesTaggedToItem } from './item-activities.js';
import { isWorkerAlive } from './worker-liveness.js';
import type { AgentRuntimeHandleSnapshot } from '../../shared/snapshot.js';
import { TeamRunLimiter } from './team-run-limiter.js';
import {
  prepareCursorDelivery,
  rewindUnreadCursors,
} from './cursor-delivery.js';
import { readNamesFor } from './observed-readable-names.js';
import { backfillActiveSlackWakeJournal } from './cursor-wake-journal-backfill.js';
import { LinearStore } from '../storage/schema/linear.store.js';
import type { TakeNextRunnableInput } from '../storage/schema/wake-queue.store.js';

// Executor for one agent: claims queued inbox items, runs the provider runtime,
// appends follow-up items into the active run, and settles item lifecycle state.
const IDLE_TIMEOUT_MS_DEFAULT = PROVIDER_IDLE_TIMEOUT_MS_DEFAULT;
const STALE_RUNNING_RECOVERY_MS = 30 * 60 * 1000;
/**
 * How many times one item may be deferred for provider rate limits before it
 * is failed and the requester told. Each deferral waits until the provider's
 * reported reset (bounded in provider-retry.ts), so this is hours, not minutes.
 */
export const MAX_RATE_LIMIT_DEFERRALS = 6;
/** How often an item continues after Anima went down during its run. The run itself may be the cause. */
export const MAX_INTERRUPTIONS = 3;

interface AgentRuntimeWorkerOptions extends RuntimeWorkerConfig {
  agentRuntime: AgentRuntime;
  idleTimeoutMs?: number;
  /** Test seam: provider silence allowed while a message waits on the run. */
  stallTimeoutMs?: number;
  /** Test seam: inject a deferred restart-drain probe. */
  isRestartDrainActive?: () => Promise<boolean>;
  onItemStarted?: (context: RuntimeItemContext) => Promise<void>;
  /** Terminal failure (retries exhausted or non-retryable): tell the requester. */
  onItemFailed?: (context: RuntimeItemContext, failure: RuntimeItemFailure) => Promise<void>;
  onItemFollowupAppended?: (activeContext: RuntimeItemContext, context: RuntimeItemContext) => Promise<void>;
  /** `requeued` are follow-ups the run never reached; they go back to the queue instead of ending with it. */
  onItemAborted?: (context: RuntimeItemContext, reason: ItemStopReason, requeued: InboxItem[]) => Promise<void>;
  onItemSettled?: (context: RuntimeItemContext) => Promise<void>;
  onIdle?: () => Promise<void>;
  transportHealth?: () => AgentRuntimeHandleSnapshot['transports'];
  pollIntervalMs?: number;
  providerRetry?: ProviderRetryOptions;
  queue: WakeQueueService;
  workerIsAlive?: (workerId: string, claimedAt?: string) => boolean;
  workerId?: string;
}

export interface AgentRuntimeWorkerCloseOptions {
  abortReason?: ItemStopReason;
  drainActive?: boolean;
  forceAfterMs?: number;
}

export class AgentRuntimeWorker {
  private readonly workerIsAlive: (workerId: string, claimedAt?: string) => boolean;
  private readonly workerId: string;
  private readonly idleTimeoutMs: number;
  private readonly stallTimeoutMs: number;
  private readonly queue: WakeQueueService;
  private readonly runtimeBridge: AgentRuntimeBridge;
  private activeItem?: ActiveRunHandle;
  private activeDrain?: Promise<number>;
  private closing = false;
  private intakePaused = false;
  /** The settled hooks of items that are done without ending a run. */
  private settling: Promise<void> = Promise.resolve();
  private pendingWake = false;
  private pollTimer?: NodeJS.Timeout;
  private unsubscribeWake?: () => void;
  /**
   * In-flight pre-drain journal backfill only. Not a lifetime success cache:
   * every drain re-runs (deduped observes are cheap) so transient top-level
   * queue/store failures are retried, and pre-journal active wakes are covered
   * without treating once-only startup as the sole correctness boundary.
   * Concurrent callers share one in-flight promise.
   */
  private journalBackfillInFlight?: Promise<void>;

  constructor(
    private readonly options: AgentRuntimeWorkerOptions,
    private readonly logger: Pick<Console, 'error' | 'log'> = console,
    private readonly runLimiter = new TeamRunLimiter(),
  ) {
    this.workerIsAlive = options.workerIsAlive ?? isWorkerAlive;
    this.workerId = options.workerId ?? `${options.agentId}:${randomUUID()}:${process.pid}`;
    this.idleTimeoutMs = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS_DEFAULT;
    this.stallTimeoutMs = options.stallTimeoutMs ?? STALL_WITH_WAITING_INPUT_MS;
    this.queue = options.queue;
    this.runtimeBridge = new AgentRuntimeBridge(options.agentRuntime);
  }

  async drainOnce(): Promise<number> {
    if (this.activeDrain) {
      this.pendingWake = true;
      return 0;
    }
    const drain = this.drainLoop();
    this.activeDrain = drain;
    try {
      return await drain;
    } finally {
      if (this.activeDrain === drain) {
        this.activeDrain = undefined;
        if (this.pendingWake && !this.closing) {
          this.pendingWake = false;
          this.tick();
        }
      }
    }
  }

  private async drainLoop(): Promise<number> {
    // Before any claim: backfill active Slack wakes missing from the journal
    // (upgrade/pre-journal recovery). Producers must also journal; this is not
    // the sole boundary for post-start wakes.
    await this.ensureJournalBackfill();
    let processed = 0;
    while (!this.closing && await this.runOne()) processed += 1;
    if (!this.closing) await this.options.onIdle?.();
    return processed;
  }

  /**
   * Pre-drain migration. Coalesces concurrent callers; always clears after
   * settle so the next drain retries after a transient top-level failure
   * (and re-scans active wakes that arrived mid-flight).
   */
  private ensureJournalBackfill(): Promise<void> {
    if (this.journalBackfillInFlight) return this.journalBackfillInFlight;
    this.journalBackfillInFlight = backfillActiveSlackWakeJournal({
      agentId: this.options.agentId,
      queue: this.queue,
      logger: this.logger,
    }).then(() => undefined).catch((error: unknown) => {
      // Fail-soft on the migration itself: prepare remains fail-closed for
      // any still-missing trigger. Do not block the worker forever.
      this.logger.error(
        `cursor-wake journal backfill failed for ${this.options.agentId}: ${errorMessage(error)}`,
      );
    }).finally(() => {
      if (this.journalBackfillInFlight) {
        // Clear only if we are still the in-flight owner (always true here).
        this.journalBackfillInFlight = undefined;
      }
    });
    return this.journalBackfillInFlight;
  }

  start(): NodeJS.Timeout {
    const intervalMs = this.options.pollIntervalMs ?? 15_000;
    this.unsubscribeWake = onWake(this.options.agentId, () => this.tick());
    // Fallback covers missed wake notifications and stale-running crash recovery.
    this.pollTimer = setInterval(() => this.tick(), intervalMs);
    // Kick backfill then drain; do not claim until ensureJournalBackfill resolves.
    void this.ensureJournalBackfill().then(() => {
      if (!this.closing) this.tick();
    });
    return this.pollTimer;
  }

  isActive(): boolean {
    return Boolean(this.activeItem);
  }

  async hasPendingItems(): Promise<boolean> {
    const items = await this.queue.list();
    return items.some((item) => item.handling.status === 'running' ||
      (item.handling.status === 'queued' && !isHeldInboxItem(item) && !isReadInEndedRun(item)));
  }

  isProviderQuiescent(): boolean | undefined {
    return this.options.agentRuntime.isProviderQuiescent?.();
  }

  setIntakePaused(paused: boolean): void {
    this.intakePaused = paused;
  }

  waitForProviderQuiescent(signal?: AbortSignal): Promise<void> {
    return this.options.agentRuntime.waitForProviderQuiescent?.(signal) ?? Promise.resolve();
  }

  health(): AgentRuntimeHandleSnapshot {
    const active = this.activeItem;
    const provider = this.options.agentRuntime.health?.();
    const transports = this.options.transportHealth?.();
    return {
      ...(active ? {
        activeItemId: active.itemId,
        activeItemStartedAt: isoFromMs(active.startedAt),
      } : {}),
      processId: process.pid,
      ...(provider?.child ? { providerChild: provider.child } : {}),
      providerChildExpected: provider?.childExpected ?? false,
      ...(provider?.providerWork ? { providerWork: provider.providerWork } : {}),
      ...(transports ? { transports } : {}),
      workerId: this.workerId,
    };
  }

  private tick(): void {
    if (this.closing) return;
    void this.drainOnce()
      .catch((error: unknown) => {
        this.logger.error(`Runtime worker drain failed for ${this.options.agentId}: ${errorMessage(error)}`);
      });
  }

  async close(options: AgentRuntimeWorkerCloseOptions = {}): Promise<void> {
    this.closing = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
    this.unsubscribeWake?.();
    this.unsubscribeWake = undefined;
    if (!options.drainActive) {
      this.activeItem?.abortController.abort(options.abortReason ?? 'shutdown');
      await this.options.agentRuntime.close?.(
        options.forceAfterMs === undefined ? undefined : { forceAfterMs: options.forceAfterMs },
      );
    }
    while (this.activeDrain) {
      await this.activeDrain.catch((error: unknown) => {
        this.logger.error(`Runtime worker drain failed for ${this.options.agentId}: ${errorMessage(error)}`);
      });
    }
    await this.settling;
    if (options.drainActive) {
      await this.options.agentRuntime.close?.(
        options.forceAfterMs === undefined ? undefined : { forceAfterMs: options.forceAfterMs },
      );
    }
  }

  private async runOne(): Promise<boolean> {
    // Await drain only, then sync pause/closing in this same continuation.
    {
      const drainActive = await this.readDrainActive();
      if (this.closing || this.intakePaused || drainActive) return false;
    }
    // Slots go out in the order they are asked for. An idle agent that asked would hold a place
    // from before its next message arrived, ahead of agents whose messages came first.
    if (!await this.queue.hasRunnable(this.claimInput())) return false;
    const releaseRunSlot = await this.runLimiter.acquire();
    try {
      {
        const drainActive = await this.readDrainActive();
        if (this.closing || this.intakePaused || drainActive) return false;
      }
      const item = await this.takeNextRunnable();
      if (!item) return false;
      // Fail-closed after claim: drain probe, sync pause/closing, then either
      // requeue or invoke processClaimedItem with no await between the pause
      // read and starting processClaimedItem.
      const drainActive = await this.readDrainActive();
      if (this.closing || this.intakePaused || drainActive) {
        await this.queue.requeue(item.id, restartNoteOf(item));
        return false;
      }
      const outcome = await this.processClaimedItem(item);
      // 'deferred' stops this drain cycle (item requeued without tombstone).
      return outcome !== 'deferred';
    } finally {
      releaseRunSlot();
    }
  }

  private readDrainActive(): Promise<boolean> {
    return readRestartDrainActive(this.options.isRestartDrainActive);
  }

  private claimInput(): TakeNextRunnableInput {
    return {
      currentWorkerId: this.workerId,
      isWorkerAlive: this.workerIsAlive,
      onReadSettled: (items) => this.settledWithoutRun(items),
      staleRunningMs: STALE_RUNNING_RECOVERY_MS,
      workerId: this.workerId,
    };
  }

  private async takeNextRunnable(): Promise<InboxItem | undefined> {
    const result = await this.queue.takeNextRunnable(this.claimInput());
    // Before the claimed item's context is prepared, so that it shows what was missed.
    if (result) {
      await rewindUnreadCursors({ agentId: this.options.agentId, queue: this.queue }).catch((error: unknown) => {
        this.logger.error(`Runtime worker could not put back the cursors of unread follow-ups: ${errorMessage(error)}`);
      });
    }
    return result;
  }

  /**
   * Runs the settled hooks of items that are done without ending a run: follow-ups an
   * ended run had read, and what a prompt showed. A long run can leave hundreds, so
   * nothing waits for this, and closing waits for one only.
   */
  private settledWithoutRun(items: InboxItem[]): void {
    this.settling = this.settling.then(async () => {
      for (const item of items) {
        if (this.closing) return;
        await this.notifyItemSettled(item);
      }
    });
  }

  private async notifyItemSettled(item: InboxItem): Promise<void> {
    try {
      await this.notifySettledItems([await runtimeContextForItem(item, this.options)]);
    } catch (error) {
      this.logger.error(`Runtime worker could not settle item ${item.id}: ${errorMessage(error)}`);
    }
  }

  /**
   * @returns `'ran'` when a provider turn ran; `'deferred'` when requeued without
   * tombstone (e.g. cursor-delivery prepare fail-closed) — stop this drain
   * cycle to avoid a hot reclaim loop.
   */
  private async processClaimedItem(item: InboxItem): Promise<'ran' | 'deferred'> {
    let context: RuntimeItemContext | undefined;
    let memoryCoherenceBeforeDigest: string | undefined;
    let runtimeFailureRecorded = false;
    let recordedFailure: RuntimeItemFailure | undefined;
    const itemAbort = new AbortController();
    const handle = this.registerActiveItem(item.id, itemAbort);
    let followupLoop: Promise<void> | undefined;
    let followupError: unknown;
    /** What left the queue with the run, besides its item. */
    let endedWithRun: InboxItem[] = [];
    // Cut (b): follow-up appender starts only after initial cursor commit so it
    // cannot race the snapshot (or coalesce under a half-committed cursor).
    let releaseFollowups: (() => void) | undefined;
    const followupsGate = new Promise<void>((resolve) => {
      releaseFollowups = resolve;
    });
    try {
      context = await runtimeContextForItemId(item.id, this.options, this.queue);
      const activeContext = context;
      const interruptions = item.handling.interruptions ?? 0;
      if (interruptions > MAX_INTERRUPTIONS) throw new RunInterruptedError(interruptions);

      // Prepare cursor delivery (flag-off → disabled, no behavior change).
      const prepared = await prepareCursorDelivery({
        agentId: this.options.agentId,
        item: context.item,
        ...await readNamesFor(this.options.agentId, context.item),
      });
      if (prepared.kind === 'failed') {
        // Fail-closed without tombstone: requeue so repair can retry later.
        // Do not queue.fail — that moves the id to seen and loses the wake.
        this.logger.error(
          `Cursor delivery prepare failed for item ${item.id}: ${prepared.error.message} (${prepared.error.reason})`,
        );
        // Quiet requeue: no wake signal (avoids pendingWake → immediate reclaim hot loop).
        await this.queue.requeueQuiet(item.id, restartNoteOf(item));
        releaseFollowups?.();
        return 'deferred';
      }
      if (prepared.kind === 'prepared') {
        context.cursorDelivery = prepared.plan;
      }

      memoryCoherenceBeforeDigest = await this.memoryCoherenceDigest(context);
      // Gate-off / no plan: preserve pre-cut-(b) behavior — follow-ups run
      // without waiting on runtime.started (fake/test runtimes may omit it).
      // Gate-on: hold follow-ups until cursor commit at runtime.started.
      const holdFollowupsForCursorCommit = Boolean(context.cursorDelivery);
      if (!holdFollowupsForCursorCommit) {
        releaseFollowups?.();
      }
      followupLoop = followupsGate
        .then(() => appendQueuedFollowupsUntilFinished({
          activeContext,
          agentRuntime: this.options.agentRuntime,
          isIntakePaused: () => this.intakePaused,
          ...(this.options.isRestartDrainActive
            ? { isRestartDrainActive: this.options.isRestartDrainActive }
            : {}),
          itemDone: itemAbort.signal,
          logger: this.logger,
          onFollowupAppended: async (followupContext, _text) => {
            await this.notifyItemFollowupAppended(activeContext, followupContext);
          },
          onFollowupSettled: (followupContext) => this.notifySettledItems([followupContext]),
          onShownSettled: (items) => this.settledWithoutRun(items),
          queue: this.queue,
          runtimeBridge: this.runtimeBridge,
          runtimeConfig: this.options,
          workerId: this.workerId,
        }))
        .catch((error: unknown) => {
          followupError = error;
        });
      const agentConfig = await defaultAgentRegistryService.serviceFor(this.options.agentId).getConfig();
      const slackIdentity = agentConfig.slack.botUserId
        ? { handle: agentConfig.slack.botHandle, userId: agentConfig.slack.botUserId }
        : undefined;
      const linearIdentity = agentConfig.linear?.connected === true
        ? await linearRuntimeIdentity(this.options.agentId, agentConfig.linear.appUserId)
        : undefined;
      await setActiveRuntimeItem({
        agentId: this.options.agentId,
        startedAt: isoFromMs(handle.startedAt),
        itemId: context.item.id,
        workerId: this.workerId,
      }, this.queue);
      await this.notifyItemStarted(context);
      if (context.item.handling.resumeReason === 'runtime_restart') {
        await this.recordRestartResumeActivity(context);
      }
      if (!restartedDuringTurn(context.item)) {
        await this.startNewProviderSessionAtContextLimit(context);
      }
      const runContext = context;
      const firstPrompt = new FirstPrompt({
        agentRuntime: this.options.agentRuntime,
        item: context.item,
        logger: this.logger,
        onShownSettled: (items) => this.settledWithoutRun(items),
        ...(context.cursorDelivery ? { plan: context.cursorDelivery } : {}),
        queue: this.queue,
        workerId: this.workerId,
      });
      let providerProgressHealthClearStarted = false;
      const clearProviderFailureOnProviderProgress = () => {
        if (providerProgressHealthClearStarted) return;
        providerProgressHealthClearStarted = true;
        void (async () => {
          const current = await defaultAgentHealthService.get(this.options.agentId);
          if (!isProviderFailureReason(current?.reason)) return;
          await defaultAgentHealthService.writeHealth({
            agentId: this.options.agentId,
            clearProviderFailure: true,
            runtime: this.health(),
            state: 'healthy',
            updatedAt: nowIso(),
          });
        })().catch((error: unknown) => {
          providerProgressHealthClearStarted = false;
          this.logger.error(`Runtime worker provider-progress health clear failed for item ${item.id}: ${errorMessage(error)}`);
        });
      };
      const onRuntimeStarted = async () => {
        // Commit cursor + coalesce once at the provider-neutral runtime.started seam.
        if (runContext.cursorDelivery) {
          await firstPrompt.started();
          // Release follow-ups only after cursor commit when gate-on.
          releaseFollowups?.();
        }
      };
      const result = await runProviderWithCrashRetries({
        agentId: this.options.agentId,
        agentRuntime: this.options.agentRuntime,
        buildInput: (retryNotice) => this.runtimeBridge.runInput({
          context: runContext,
          onActivity: () => handle.noteActivity(),
          onPromptRead: () => firstPrompt.reportedRead(),
          onProviderProgress: () => {
            clearProviderFailureOnProviderProgress();
            firstPrompt.progress();
          },
          onRuntimeStarted,
          profile: {
            displayName: agentConfig.profile?.displayName ?? this.options.agentId,
            ...(agentConfig.profile?.role ? { role: agentConfig.profile.role } : {}),
            ...(slackIdentity ? { slackIdentity } : {}),
            ...(linearIdentity ? { linearIdentity } : {}),
            transports: {
              feishu: agentConfig.feishu.connected,
              linear: agentConfig.linear?.connected === true,
              zoom: agentConfig.zoom?.enabled === true,
              slack: agentConfig.slack.connected,
            },
          },
          retryNotice,
          session: runContext.session,
          signal: itemAbort.signal,
          suppressFailureRecord: true,
        }),
        itemId: item.id,
        onFinalFailureRecorded: (failure) => {
          runtimeFailureRecorded = true;
          recordedFailure = failure;
        },
        itemRanBefore: () => this.itemRanBefore(runContext, handle),
        recoverCorruptSession: (error) => this.recoverCorruptProviderSession(
          runContext,
          item.id,
          error,
        ),
        ...(this.options.providerRetry ? { retry: this.options.providerRetry } : {}),
        signal: itemAbort.signal,
      });
      itemAbort.abort('completed');
      // Ensure follow-ups are released even if runtime.started never fired.
      releaseFollowups?.();
      await followupLoop;
      if (followupError) throw followupError;
      this.logger.log(JSON.stringify({
        agentRuntime: this.options.agentRuntime.kind,
        event: 'runtime.completed',
        itemId: context.item.id,
        textLength: result.text?.length ?? 0,
        workerId: this.workerId,
      }, null, 2));
      await defaultAgentHealthService.writeHealth({
        agentId: this.options.agentId,
        clearProviderFailure: true,
        runtime: this.health(),
        state: 'healthy',
        updatedAt: nowIso(),
      });
      await this.recordMemoryCoherenceCompleted(
        context,
        result.text,
        isoFromMs(handle.startedAt),
        memoryCoherenceBeforeDigest,
      );
      await this.queue.complete(item.id);
      endedWithRun = await this.queue.completeAppendedTo(item.id);
      return 'ran';
    } catch (error) {
      releaseFollowups?.();
      if (!itemAbort.signal.aborted) itemAbort.abort('failed');
      await followupLoop;
      if (followupError) {
        this.logger.error(`Runtime worker follow-up loop failed for item ${item.id}: ${errorMessage(followupError)}`);
      }
      const abortReason = itemAbort.signal.aborted ? abortReasonOf(itemAbort.signal) : undefined;
      let itemSettled = false;
      if (abortReason && context) {
        endedWithRun = await this.settleAbortedItem(context, abortReason, handle);
        itemSettled = true;
      } else if (context && isProviderRateLimitedError(error)) {
        const deferrals = (context.item.handling.deferrals ?? 0) + 1;
        if (deferrals <= MAX_RATE_LIMIT_DEFERRALS) {
          // Rate limit: keep the wake, park it until the provider's reset.
          await this.queue.requeueDeferred(item.id, {
            deferrals,
            notBefore: error.resumeAt.toISOString(),
          });
          await this.queue.requeueAppendedTo(item.id);
          this.logger.log(JSON.stringify({
            agentRuntime: this.options.agentRuntime.kind,
            deferrals,
            event: 'runtime.rate_limit_deferred',
            itemId: item.id,
            resumeAt: error.resumeAt.toISOString(),
            workerId: this.workerId,
          }, null, 2));
          return 'deferred';
        }
        await recordFinalRuntimeFailure({
          agentId: this.options.agentId,
          agentRuntime: this.options.agentRuntime,
          error: error.cause,
          itemId: item.id,
          providerFailure: true,
          retryAttempts: deferrals - 1,
          retryClass: 'rate_limited',
        });
        runtimeFailureRecorded = true;
      } else if (context && !runtimeFailureRecorded) {
        await recordFinalRuntimeFailure({
          agentId: this.options.agentId,
          agentRuntime: this.options.agentRuntime,
          error,
          itemId: item.id,
          retryAttempts: 0,
        });
      }
      if (!itemSettled) {
        await this.queue.fail(item.id);
        await this.queue.requeueAppendedTo(item.id);
        if (context) await this.notifyItemFailed(context, error, recordedFailure);
      }
      if (abortReason && continuesAfterStart(abortReason)) {
        this.logger.log(JSON.stringify({
          agentRuntime: this.options.agentRuntime.kind,
          event: abortReason === 'shutdown' ? 'runtime.requeued_at_shutdown' : 'runtime.drained_for_restart',
          itemId: item.id,
          workerId: this.workerId,
        }, null, 2));
      } else {
        if (context?.item.kind === 'memory_coherence') {
          await this.recordMemoryCoherenceFailed(context, error, isoFromMs(handle.startedAt));
        }
        this.logger.error(`Runtime worker failed for item ${item.id}: ${errorMessage(error)}`);
      }
      return 'ran';
    } finally {
      if (context) {
        await clearActiveRuntimeItem({
          agentId: this.options.agentId,
          itemId: context.item.id,
          workerId: this.workerId,
        }, this.queue);
      }
      this.releaseActiveItem();
      if (context) {
        await this.notifySettledItems([context]);
        for (const ended of endedWithRun) await this.notifyItemSettled(ended);
      }
    }
  }

  private registerActiveItem(itemId: string, abortController: AbortController): ActiveRunHandle {
    const handle = startActiveRunControl({
      abortController,
      agentRuntime: this.options.agentRuntime,
      idleTimeoutMs: this.idleTimeoutMs,
      itemId,
      logger: this.logger,
      queue: this.queue,
      stallTimeoutMs: this.stallTimeoutMs,
    });
    this.activeItem = handle;
    return handle;
  }

  private async recordRestartResumeActivity(context: RuntimeItemContext): Promise<void> {
    await recordRuntimeEvent(
      { agentId: this.options.agentId },
      this.options.agentRuntime.kind,
      this.options.agentRuntime.env,
      {
        eventType: 'runtime.restart_resumed',
        itemId: context.item.id,
        message: 'Resumed after restart',
      },
    );
  }

  /**
   * Gives this item a new provider session when the current one's context has
   * reached the limit Anima keeps it under (only `agy` has one; its ACP server
   * doesn't compact at a configured point). The agent carries on from its memory
   * files and inbox, without a summary. A provider still working in the background
   * keeps its session until a later item, and so does an item that already started
   * a turn: a restart marks the one it drained, but a stop or a process that died
   * may only have claimed its item. Whether the provider is idle is asked again
   * under the session file's lock, and the runtime itself lets work that starts
   * after that finish before it leaves the session. Best effort: a failure keeps
   * the session.
   */
  private async startNewProviderSessionAtContextLimit(context: RuntimeItemContext): Promise<void> {
    const runtime = this.options.agentRuntime;
    const providerIdle = () => runtime.isProviderQuiescent?.() !== false;
    if (!providerIdle()) return;
    try {
      const sessions = runtimeSessionServiceForAgent(this.options.agentId);
      if (!(await sessions.providerSessionAtContextLimit(runtime.kind, runtime.env))) return;
      const earlier = await activitiesTaggedToItem(this.options.agentId, context.item);
      if (earlier.some((activity) => activity.type === 'runtime.started')) return;
      const rotated = await sessions.archiveProviderSessionAtContextLimit(runtime.kind, runtime.env, providerIdle);
      if (!rotated) return;
      context.session = rotated.session;
      await recordSessionRotationActivity({
        agentId: this.options.agentId,
        itemId: context.item.id,
      }, {
        archivedAt: rotated.archived.archivedAt,
        archivedCount: 1,
        archivedProviderSessions: [rotated.archived],
        automatic: true,
        contextLimit: rotated.contextLimit,
        currentContextTokens: rotated.currentContextTokens,
        note: rotated.archived.note,
        reason: 'context_limit',
      });
    } catch (error) {
      this.logger.error(
        `Runtime worker could not start a new provider session for item ${context.item.id}: ${errorMessage(error)}`,
      );
    }
  }

  /**
   * Whether this item started a provider turn before the run now handling it. A
   * restart, a stall and a deferral mark the item they requeue. A stop or a process
   * that died marks an item it may only have claimed, so the turns recorded for the
   * item decide.
   */
  private async itemRanBefore(context: RuntimeItemContext, handle: ActiveRunHandle): Promise<boolean> {
    const { resumeReason } = context.item.handling;
    if (resumeReason && (resumeReason !== 'runtime_restart' || restartedDuringTurn(context.item))) return true;
    const earlier = await activitiesTaggedToItem(this.options.agentId, context.item);
    return earlier.some((activity) =>
      activity.type === 'runtime.started' && Date.parse(activity.createdAt) < handle.startedAt);
  }

  private async recoverCorruptProviderSession(
    context: RuntimeItemContext,
    itemId: string,
    error: ProviderSessionCorruptionError,
  ): Promise<boolean> {
    const note = `Automatic recovery after ${error.reason.replaceAll('_', ' ')}`;
    const recovered = await runtimeSessionServiceForAgent(this.options.agentId)
      .archiveCorruptProviderSession(
        this.options.agentRuntime.kind,
        error.providerSessionId,
        note,
      );
    if (!recovered) return false;

    context.session = recovered.session;
    await this.queue.requeueAppendedTo(itemId, { sessionLost: true });
    await recordSessionRotationActivity({
      agentId: this.options.agentId,
      itemId,
    }, {
      archivedAt: recovered.archived.archivedAt,
      archivedCount: 1,
      archivedProviderSessions: [recovered.archived],
      automatic: true,
      note,
      reason: error.reason,
    });
    return true;
  }

  private async recordMemoryCoherenceCompleted(
    context: RuntimeItemContext,
    resultText: string | undefined,
    startedAt: string,
    beforeDigest: string | undefined,
  ): Promise<void> {
    if (context.item.kind !== 'memory_coherence') return;
    const afterDigest = await memoryCoherenceDigest(context.homePath);
    await recordMemoryCoherenceCompleted({
      agentId: this.options.agentId,
      item: context.item,
      memoryChanged: beforeDigest !== afterDigest,
      resultText,
      startedAt,
    });
  }

  private async memoryCoherenceDigest(context: RuntimeItemContext): Promise<string | undefined> {
    if (context.item.kind !== 'memory_coherence') return undefined;
    return memoryCoherenceDigest(context.homePath);
  }

  private async recordMemoryCoherenceFailed(
    context: RuntimeItemContext,
    error: unknown,
    startedAt: string,
  ): Promise<void> {
    if (context.item.kind !== 'memory_coherence') return;
    await recordMemoryCoherenceFailed({
      agentId: this.options.agentId,
      error,
      item: context.item,
      startedAt,
    });
  }

  private releaseActiveItem(): void {
    const handle = this.activeItem;
    if (!handle) return;
    handle.release();
    this.activeItem = undefined;
  }

  private async notifyItemStarted(context: RuntimeItemContext): Promise<void> {
    try {
      await this.options.onItemStarted?.(context);
    } catch (error) {
      this.logger.error(
        `Runtime worker item-started hook failed for item ${context.item.id}: ${errorMessage(error)}`,
      );
    }
  }

  private async notifyItemFollowupAppended(activeContext: RuntimeItemContext, context: RuntimeItemContext): Promise<void> {
    try {
      await this.options.onItemFollowupAppended?.(activeContext, context);
    } catch (error) {
      this.logger.error(
        `Runtime worker follow-up appended hook failed for item ${context.item.id}: ${errorMessage(error)}`,
      );
    }
  }

  private async notifyItemFailed(
    context: RuntimeItemContext,
    error: unknown,
    recorded: RuntimeItemFailure | undefined,
  ): Promise<void> {
    if (!this.options.onItemFailed) return;
    const failure: RuntimeItemFailure = isProviderRateLimitedError(error)
      ? {
          error: error.cause,
          retryAttempts: context.item.handling.deferrals ?? 0,
          retryClass: 'rate_limit_deferrals_exhausted',
        }
      : recorded ?? {
          error,
          retryAttempts: 0,
          retryClass: classifyProviderRetry(error),
        };
    try {
      await this.options.onItemFailed(context, failure);
    } catch (hookError) {
      this.logger.error(
        `Runtime worker item-failed hook failed for item ${context.item.id}: ${errorMessage(hookError)}`,
      );
    }
  }

  private async notifySettledItems(contexts: RuntimeItemContext[]): Promise<void> {
    for (const context of contexts) {
      try {
        await this.options.onItemSettled?.(context);
      } catch (error) {
        this.logger.error(
          `Runtime worker item-settled hook failed for item ${context.item.id}: ${errorMessage(error)}`,
        );
      }
    }
  }

  /** @returns the messages that joined the run and ended with it. */
  private async settleAbortedItem(
    context: RuntimeItemContext,
    abortReason: ItemStopReason,
    handle: ActiveRunHandle,
  ): Promise<InboxItem[]> {
    if (continuesAfterStart(abortReason)) {
      await recordRuntimeAborted({ agentId: this.options.agentId, itemId: context.item.id }, abortReason);
      await this.queue.requeue(context.item.id, {
        interrupted: abortReason === 'shutdown',
        resumeReason: 'runtime_restart',
      });
      await this.queue.requeueAppendedTo(context.item.id);
      return [];
    }
    // Follow-ups appended after the provider's last activity never reached it:
    // requeue them instead of failing them with the run. A user stop is the
    // requester's call, so it still ends everything appended to the run.
    const requeued = abortReason === 'user_stop'
      ? []
      : await this.queue.requeueAppendedSince(
        context.item.id,
        handle.providerSilentSince(),
        abortReason === 'stalled' || abortReason === 'idle_timeout' ? { resumeReason: 'stalled_run' } : {},
      );
    const timeoutMs = abortReason === 'idle_timeout'
      ? this.idleTimeoutMs
      : abortReason === 'stalled' ? this.stallTimeoutMs : undefined;
    await recordRuntimeAborted(
      { agentId: this.options.agentId, itemId: context.item.id },
      abortReason,
      {
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(requeued.length > 0 ? { requeuedFollowups: requeued.length } : {}),
      },
    );
    await this.queue.fail(context.item.id);
    const failed = await this.queue.failAppendedTo(context.item.id);
    await this.options.onItemAborted?.(context, abortReason, requeued).catch(() => this.logger.error('Runtime worker abort hook failed.'));
    return failed;
  }
}

/**
 * The agent's Linear app user, read from its installation. If the installation cannot be
 * read, the id in the agent config stands in and the name is left out.
 */
async function linearRuntimeIdentity(agentId: string, configuredAppUserId: string): Promise<{ appUserId: string; name?: string } | undefined> {
  const installation = (await new LinearStore(agentId).read().catch(() => undefined))?.installation;
  if (!installation) return configuredAppUserId ? { appUserId: configuredAppUserId } : undefined;
  return { appUserId: installation.appUserId, ...(installation.appName ? { name: installation.appName } : {}) };
}

function isoFromMs(value: number): string {
  return new Date(value).toISOString();
}

function abortReasonOf(signal: AbortSignal): ItemStopReason | undefined {
  const reason = signal.reason;
  return reason === 'idle_timeout' ||
    reason === 'operator_restart' ||
    reason === 'restart_drain' ||
    reason === 'shutdown' ||
    reason === 'stalled' ||
    reason === 'user_stop'
    ? reason
    : undefined;
}

/** Anima itself is stopping, so nobody ended this run: it goes on when Anima is back. */
function continuesAfterStart(reason: ItemStopReason): boolean {
  return reason === 'restart_drain' || reason === 'shutdown';
}

/** A restart requeued the item from its run. A stop or a process that died may only have claimed it. */
function restartedDuringTurn(item: InboxItem): boolean {
  return item.handling.resumeReason === 'runtime_restart' && !item.handling.interruptions;
}

/** An item put back before its run began still has to say that an earlier run was cut short. */
function restartNoteOf(item: InboxItem): { resumeReason?: 'runtime_restart' } {
  return item.handling.resumeReason === 'runtime_restart' ? { resumeReason: 'runtime_restart' } : {};
}
