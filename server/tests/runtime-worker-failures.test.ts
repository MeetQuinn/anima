import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { withAnimaHome } from './anima-home.js';
import { makeReminderInboxItem } from './helpers/inbox.js';
import { makeSlackEvent } from './helpers/slack.js';
import { sleep, waitFor } from './helpers/harness.js';
import { allActivities, loadState } from './helpers/state.js';
import { AgentRuntimeWorker, MAX_RATE_LIMIT_DEFERRALS } from '../runtime/runtime-worker.js';
import type { RuntimeItemFailure } from '../runtime/failure-notice.js';
import { postRuntimeFailureNotice } from '../runtime/failure-notice.js';
import { createAgentRuntime } from '../providers/factory.js';
import { runtimeTestEnv } from './helpers/agent-runtime.js';
import { writeTerminalCodex } from './helpers/codex-terminal.js';
import { AgentHealthService } from '../runtime/agent-health.service.js';
import { AgentHealthStore } from '../runtime/agent-health.store.js';
import { activitiesForInboxItemWindow } from '../runtime/item-activities.js';
import { runtimeSessionServiceForAgent } from '../runtime/runtime-session.service.js';
import { SessionStore } from '../storage/schema/session.store.js';
import {
  ProviderSessionCorruptionError,
  type ProviderSessionCorruptionReason,
} from '../providers/session-corruption.js';
import { ProviderTurnFailedError } from '../providers/provider-failure.js';
import { recordAgentText, recordRuntimeActivity } from '../runtime/activity.js';
import { runProviderWithCrashRetries } from '../runtime/provider-runner.js';
import type {
  AgentRuntime,
  AgentRuntimeFollowupInput,
  AgentRuntimeInput,
  AgentRuntimeResult,
} from '../providers/contract.js';
import {
  AbortableRuntime,
  ActivityBeforeFinishRuntime,
  ControlledRuntime,
  CrashThenSuccessRuntime,
  FatalProviderRuntime,
  TransientThenSuccessRuntime,
  enqueueInbox,
  queueFor,
  seedReminder,
  silentLogger,
  waitForInboxItemAppendedTo,
  waitForInboxItemRemoved,
} from './helpers/runtime-worker.js';

test('runtime worker exposes a failed Codex turn to the requester without replaying it', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-codex-failed-'));
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const callsPath = join(stateDir, 'calls');
      const runtime = createAgentRuntime({
        kind: 'codex-cli',
        env: runtimeTestEnv(stateDir, {
          CODEX_HOME: join(stateDir, 'codex-home'), CALLS_PATH: callsPath,
          TERMINAL_STATUS: 'failed', TURN_ERROR: 'stream closed before response.completed',
        }),
      }, { command: await writeTerminalCodex(stateDir) });
      const posts: Array<{ channel: string; text: string }> = [];
      worker = new AgentRuntimeWorker({
        agentId: 'scout', agentRuntime: runtime, homePath: stateDir, stateDir,
        queue: queueFor('scout'), workerId: 'test-worker',
        providerRetry: { transientBackoffMs: [1, 1, 1] },
        onItemFailed: async (context, failure) => {
          await postRuntimeFailureNotice({
            agentId: 'scout', item: context.item, failure, runtimeKind: runtime.kind,
            slackClient: { chat: { postMessage: async (post: { channel: string; text: string }) => {
              posts.push(post);
              return { ok: true };
            } } } as never,
          });
        },
      }, silentLogger);
      const decision = await enqueueInbox(makeSlackEvent({
        channelId: 'D-user', eventId: 'evt-codex-failed', teamId: 'T-demo',
        text: 'perform a task', ts: '1770000010.000001', userId: 'U1',
      }), { agentId: 'scout', stateDir });
      assert.equal(await worker.drainOnce(), 1);
      assert.match(posts[0]?.text ?? '', /stream closed before response.completed/, JSON.stringify(posts));
      assert.equal(await readFile(callsPath, 'utf8'), 'turn/start\n', 'one turn, no automatic retry');
      assert.equal(await queueFor('scout').find(decision.ctx.item.id), undefined);
      const rows = allActivities(await loadState());
      const failures = rows.filter((row) => row.type === 'runtime.failed');
      assert.equal(failures.length, 1);
      assert.equal(failures[0]?.payload?.['retryAttempts'], 0);
      assert.equal(failures[0]?.payload?.['retryClass'], 'terminal');
      assert.equal(rows.some((row) => row.type === 'runtime.completed'), false);
      assert.equal(rows.some((row) => row.payload?.['eventType'] === 'provider.transient.retry'), false);
      const health = await new AgentHealthStore({ animaHome: stateDir }).get('scout');
      assert.equal(health?.state, 'unhealthy');
      assert.equal(health?.reason, 'provider_error');
      assert.equal(posts.length, 1);
      assert.equal(posts[0]?.channel, 'D-user');
      assert.match(posts[0]?.text ?? '', /stream closed before response.completed/);
      assert.match(posts[0]?.text ?? '', /may already have run/);
      assert.doesNotMatch(posts[0]?.text ?? '', /Please send it again/);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});

class ProgressThenWaitRuntime implements AgentRuntime {
  readonly kind = 'progress-then-wait';
  readonly calls: AgentRuntimeInput[] = [];
  completed = 0;
  private readonly resolvers: Array<() => void> = [];

  async run(input: AgentRuntimeInput): Promise<AgentRuntimeResult> {
    this.calls.push(input);
    // Register the finish before recording progress. Progress clears the
    // provider failure as soon as it starts, so the test can call finishNext()
    // (or close()) while the tool-start record is still being written.
    const finished = new Promise<void>((resolve) => {
      this.resolvers.push(resolve);
    });
    await input.effects.recordToolStarted({
      providerToolId: 'tool-progress',
      providerToolName: 'Bash',
      tool: 'claude.Bash',
    });
    await finished;
    this.completed += 1;
    return { text: `completed ${input.itemId}` };
  }

  async appendToActiveRun(_input: AgentRuntimeFollowupInput): Promise<{ accepted: boolean }> {
    return { accepted: false };
  }

  async close(): Promise<void> {
    while (this.resolvers.length > 0) this.resolvers.shift()?.();
  }

  finishNext(): void {
    const resolve = this.resolvers.shift();
    assert.ok(resolve, 'Expected an active runtime call');
    resolve();
  }
}

class CorruptSessionThenSuccessRuntime implements AgentRuntime {
  readonly kind = 'codex-cli';
  readonly calls: AgentRuntimeInput[] = [];
  closeCalls = 0;

  constructor(
    private readonly corruptionsBeforeSuccess: number,
    private readonly reason: ProviderSessionCorruptionReason = 'missing_tool_output',
  ) {}

  async run(input: AgentRuntimeInput): Promise<AgentRuntimeResult> {
    this.calls.push(input);
    if (this.calls.length <= this.corruptionsBeforeSuccess) {
      throw new ProviderSessionCorruptionError(
        'codex-thread-corrupt',
        this.reason,
        new Error('Custom tool call output is missing for call id: call_corrupt'),
      );
    }
    await input.effects.persistProviderSession({
      id: input.providerSession?.id ?? 'codex-thread-fresh',
      updatedAt: '2026-07-11T19:30:00.000Z',
    });
    return { text: 'recovered on a fresh session' };
  }

  async appendToActiveRun(_input: AgentRuntimeFollowupInput): Promise<{ accepted: boolean }> {
    return { accepted: false };
  }

  async close(): Promise<void> {
    this.closeCalls += 1;
  }
}

/** Fails each run with the next scripted error, then succeeds on whatever session it was given. */
class FailuresThenSuccessRuntime extends CorruptSessionThenSuccessRuntime {
  constructor(private readonly failures: unknown[]) {
    super(0);
  }

  override async run(input: AgentRuntimeInput): Promise<AgentRuntimeResult> {
    const failure = this.failures[this.calls.length];
    if (failure === undefined) return super.run(input);
    this.calls.push(input);
    throw failure;
  }
}

const tooLargeRefusal = () => new ProviderSessionCorruptionError(
  'codex-thread-corrupt',
  'request_too_large',
  new ProviderTurnFailedError('unexpected status 413 Payload Too Large: Request body too large'),
);

class CorruptAfterFollowupRuntime implements AgentRuntime {
  readonly kind = 'codex-cli';
  readonly calls: AgentRuntimeInput[] = [];
  readonly followups: AgentRuntimeFollowupInput[] = [];
  private active = false;
  private firstReject?: (error: unknown) => void;
  private freshResolve?: (result: AgentRuntimeResult) => void;

  async run(input: AgentRuntimeInput): Promise<AgentRuntimeResult> {
    this.calls.push(input);
    this.active = true;
    if (this.calls.length === 1) {
      return new Promise((_, reject) => {
        this.firstReject = reject;
      });
    }
    await input.effects.persistProviderSession({
      id: 'codex-thread-fresh',
      updatedAt: '2026-07-11T19:30:00.000Z',
    });
    return new Promise((resolve) => {
      this.freshResolve = resolve;
    });
  }

  async appendToActiveRun(
    input: AgentRuntimeFollowupInput,
  ): Promise<{ accepted: boolean; retryable?: boolean; text?: string }> {
    if (!this.active) return { accepted: false, retryable: true };
    this.followups.push(input);
    return { accepted: true, text: `appended ${input.itemIds.join(',')}` };
  }

  async close(): Promise<void> {
    this.active = false;
    this.firstReject?.(new Error('closed'));
    this.firstReject = undefined;
    this.freshResolve?.({ text: 'closed' });
    this.freshResolve = undefined;
  }

  corruptFirstRun(): void {
    const reject = this.firstReject;
    assert.ok(reject, 'Expected the resumed run to be active');
    this.active = false;
    this.firstReject = undefined;
    reject(new ProviderSessionCorruptionError(
      'codex-thread-corrupt',
      'turn_desync',
      new Error('expected active turn id turn-old but found turn-new'),
    ));
  }

  finishFreshRun(): void {
    const resolve = this.freshResolve;
    assert.ok(resolve, 'Expected the fresh run to be active');
    this.active = false;
    this.freshResolve = undefined;
    resolve({ text: 'recovered with follow-up replayed' });
  }
}

test('runtime worker passes cached Slack identity into the standing prompt', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-slack-identity-test-'));
  const runtime = new ControlledRuntime();
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: runtime,
        queue: queueFor('scout'),
        stateDir,
        workerId: 'test-worker',
      }, silentLogger);
      await enqueueInbox(
        makeSlackEvent({
          channelId: 'D-user',
          eventId: 'evt-slack-identity',
          teamId: 'T-demo',
          text: 'who am I',
          ts: '1770000010.000001',
          userId: 'U1',
        }),
        coordinator,
      );
      await writeFile(join(stateDir, 'agents', 'scout', 'config.json'), `${JSON.stringify({
        id: 'scout',
        profile: { displayName: 'Scout' },
        slack: {
          appToken: 'xapp-test',
          botHandle: 'scout-bot',
          botName: 'scout-bot',
          botToken: 'xoxb-test',
          botUserId: 'U-SCOUT',
        },
      }, null, 2)}\n`, 'utf8');

      const drain = worker.drainOnce();
      await waitFor(() => runtime.calls.length === 1);
      assert.match(
        runtime.calls[0]?.systemPrompt ?? '',
        /You are the Slack app \*\*@scout-bot\*\* \(bot user `U-SCOUT`\)/,
      );
      runtime.finishNext();
      assert.equal(await drain, 1);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker injects provider env while preserving Anima-managed env', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-env-test-'));
  const runtime = new ControlledRuntime({
    ANIMA_AGENT_ID: 'bad-agent',
    ANIMA_HOME: '/bad/home',
    CUSTOM_LAUNCH_FLAG: 'enabled',
    PATH: '/custom/bin',
  });
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    worker = new AgentRuntimeWorker({
      agentId: 'scout',
      agentRuntime: runtime,
      queue: queueFor('scout'),
      stateDir,
      workerId: 'test-worker',
    }, silentLogger);
    await enqueueInbox(
      makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-env',
        teamId: 'T-demo',
        text: 'env',
        ts: '1770000010.000001',
        userId: 'U1',
      }),
      coordinator,
    );
    const drain = worker.drainOnce();
    await waitFor(() => runtime.calls.length === 1);
    runtime.finishNext();
    await drain;

    const env = runtime.calls[0]?.env;
    assert.equal(env?.CUSTOM_LAUNCH_FLAG, 'enabled');
    assert.equal(env?.ANIMA_AGENT_ID, 'scout');
    assert.equal(env?.ANIMA_HOME, stateDir);
    assert.match(env?.PATH ?? '', /^.*bin:\/custom\/bin$/);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker records generic provider errors as unhealthy', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-provider-generic-test-'));
  const runtime = new FatalProviderRuntime('opaque provider failure');
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    worker = new AgentRuntimeWorker({
      agentId: 'scout',
      agentRuntime: runtime,
      queue: queueFor('scout'),
      pollIntervalMs: 10_000,
      stateDir,
      workerId: 'test-worker',
    }, silentLogger);
    const decision = await enqueueInbox(
      makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-provider-generic',
        teamId: 'T-demo',
        text: 'provider failed',
        ts: '1770000011.000001',
        userId: 'U1',
      }),
      coordinator,
    );

    assert.equal(await worker.drainOnce(), 1);
    assert.equal(await queueFor('scout').find(decision.ctx.item.id), undefined);
    assert.equal(runtime.calls.length, 1);

    const failed = allActivities(await loadState()).find((activity) => activity.type === 'runtime.failed');
    assert.equal(failed?.payload?.['failureSource'], 'provider');
    assert.equal(failed?.payload?.['providerReason'], 'provider_error');
    assert.equal(failed?.payload?.['retryable'], false);
    const health = await new AgentHealthStore({ animaHome: stateDir }).get('scout');
    assert.equal(health?.state, 'unhealthy');
    assert.equal(health?.reason, 'provider_error');
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker clears provider failure after real provider progress before completion', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-provider-progress-health-test-'));
  const runtime = new ProgressThenWaitRuntime();
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const healthStore = new AgentHealthStore({ animaHome: stateDir });
      const healthService = new AgentHealthService(healthStore);
      await healthService.writeProviderFailure({
        agentId: 'scout',
        reason: 'provider_auth_failed',
        updatedAt: '2026-07-06T15:54:00.000Z',
      });
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: runtime,
        queue: queueFor('scout'),
        pollIntervalMs: 10_000,
        stateDir,
        workerId: 'test-worker',
      }, silentLogger);
      const decision = await enqueueInbox(
        makeSlackEvent({
          channelId: 'D-user',
          eventId: 'evt-provider-progress',
          teamId: 'T-demo',
          text: 'recover after login',
          ts: '1770000012.000001',
          userId: 'U1',
        }),
        coordinator,
      );

      const drain = worker.drainOnce();
      await waitFor(() => runtime.calls.length === 1);
      await waitFor(async () => {
        const health = await healthStore.get('scout');
        return health?.state === 'healthy' && health.reason === undefined;
      });
      assert.equal((await queueFor('scout').find(decision.ctx.item.id))?.handling.status, 'running');

      runtime.finishNext();
      assert.equal(await drain, 1);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker idle watchdog aborts a item that produces no activity', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-idle-test-'));
  const runtime = new AbortableRuntime();
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    worker = new AgentRuntimeWorker({
      agentId: 'scout',
      agentRuntime: runtime,
      queue: queueFor('scout'),
      idleTimeoutMs: 200,
      pollIntervalMs: 10_000,
      stateDir,
      workerId: 'test-worker',
    }, silentLogger);
    const decision = await enqueueInbox(
      makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-idle',
        teamId: 'T-demo',
        text: 'idle stuck',
        ts: '1770000010.000001',
        userId: 'U1',
      }),
      coordinator,
    );
    const drain = worker.drainOnce();
    await waitForInboxItemRemoved('scout', decision.ctx.item.id, 5_000);
    await drain;

    assert.equal(runtime.calls.length, 1);
    const activities = allActivities(await loadState());
    const aborted = activities.find((activity) => activity.type === 'runtime.aborted');
    assert.equal(aborted?.payload?.['reason'], 'idle_timeout');
    assert.equal(aborted?.payload?.['timeoutMs'], 200);
    assert.equal(
      activities.some((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'provider.crash.retry'),
      false,
    );
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker records operator restart aborts without requeueing the active item', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-operator-restart-test-'));
  const runtime = new AbortableRuntime();
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    worker = new AgentRuntimeWorker({
      agentId: 'scout',
      agentRuntime: runtime,
      queue: queueFor('scout'),
      idleTimeoutMs: 60_000,
      pollIntervalMs: 10_000,
      stateDir,
      workerId: 'test-worker',
    }, silentLogger);
    const decision = await enqueueInbox(
      makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-operator-restart',
        teamId: 'T-demo',
        text: 'restart me',
        ts: '1770000010.000001',
        userId: 'U1',
      }),
      coordinator,
    );
    const drain = worker.drainOnce();
    await waitFor(() => runtime.calls.length === 1);
    const queued = await enqueueInbox(
      makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-after-operator-restart',
        teamId: 'T-demo',
        text: 'preserve me',
        ts: '1770000010.000002',
        userId: 'U1',
      }),
      coordinator,
    );

    await worker.close({ abortReason: 'operator_restart' });
    await drain;

    const item = await queueFor('scout').find(decision.ctx.item.id);
    assert.equal(item, undefined);
    const queuedItem = await queueFor('scout').find(queued.ctx.item.id);
    assert.equal(queuedItem?.handling.status, 'queued');
    const activities = allActivities(await loadState());
    const aborted = activities.find((activity) => activity.type === 'runtime.aborted');
    assert.equal(aborted?.payload?.['reason'], 'operator_restart');
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker idle watchdog resets on provider activity effects', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-idle-activity-test-'));
  const runtime = new ActivityBeforeFinishRuntime();
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    worker = new AgentRuntimeWorker({
      agentId: 'scout',
      agentRuntime: runtime,
      queue: queueFor('scout'),
      idleTimeoutMs: 600,
      pollIntervalMs: 10_000,
      stateDir,
      workerId: 'test-worker',
    }, silentLogger);
    const decision = await enqueueInbox(
      makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-idle-activity',
        teamId: 'T-demo',
        text: 'long running but active',
        ts: '1770000010.000001',
        userId: 'U1',
      }),
      coordinator,
    );
    const drain = worker.drainOnce();
    assert.equal(await drain, 1);

    assert.equal(await queueFor('scout').find(decision.ctx.item.id), undefined);
    const activities = allActivities(await loadState());
    assert.ok(activities.some((activity) => activity.type === 'runtime.output'));
    assert.equal(activities.some((activity) => activity.type === 'runtime.aborted'), false);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker retries provider process crashes and continues same item', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-provider-retry-test-'));
  const runtime = new CrashThenSuccessRuntime(1);
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    worker = new AgentRuntimeWorker({
      agentId: 'scout',
      agentRuntime: runtime,
      queue: queueFor('scout'),
      pollIntervalMs: 10_000,
      stateDir,
      workerId: 'test-worker',
    }, silentLogger);
    const decision = await enqueueInbox(
      makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-provider-retry',
        teamId: 'T-demo',
        text: 'recover this',
        ts: '1770000010.000001',
        userId: 'U1',
      }),
      coordinator,
    );
    await runtimeSessionServiceForAgent('scout').persistProviderSession('codex-cli', {
      id: 'codex-thread-healthy',
      updatedAt: '2026-07-11T19:20:00.000Z',
    });
    const drain = worker.drainOnce();
    assert.equal(await drain, 1);

    assert.equal(await queueFor('scout').find(decision.ctx.item.id), undefined);
    assert.equal(runtime.calls.length, 2);
    assert.equal(runtime.calls[0]?.providerSession?.id, 'codex-thread-healthy');
    assert.equal(runtime.calls[1]?.providerSession?.id, 'codex-thread-healthy');
    assert.match(runtime.calls[1]?.prompt ?? '', /previous provider process crashed/);
    assert.match(runtime.calls[1]?.prompt ?? '', /Do not repeat completed external side effects/);
    const activities = allActivities(await loadState());
    assert.ok(activities.some((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'provider.crash.retry'));
    assert.equal(activities.some((activity) => activity.type === 'runtime.failed'), false);
    const session = await runtimeSessionServiceForAgent('scout').upsertPrimarySession();
    assert.equal(session.current?.id, 'codex-thread-healthy');
    assert.equal(session.archived, undefined);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker retries transient provider errors on the same session with backoff', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-transient-retry-test-'));
  const runtime = new TransientThenSuccessRuntime(2);
  const coordinator = { agentId: 'scout', stateDir };
  const failures: RuntimeItemFailure[] = [];
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    worker = new AgentRuntimeWorker({
      agentId: 'scout',
      agentRuntime: runtime,
      onItemFailed: async (_context, failure) => {
        failures.push(failure);
      },
      pollIntervalMs: 10_000,
      providerRetry: { transientBackoffMs: [1, 1, 1] },
      queue: queueFor('scout'),
      stateDir,
      workerId: 'test-worker',
    }, silentLogger);
    const decision = await enqueueInbox(
      makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-transient-retry',
        teamId: 'T-demo',
        text: 'ride out the overload',
        ts: '1770000010.000001',
        userId: 'U1',
      }),
      coordinator,
    );
    await runtimeSessionServiceForAgent('scout').persistProviderSession('claude-code', {
      id: 'claude-session-healthy',
      updatedAt: '2026-07-11T19:20:00.000Z',
    });
    assert.equal(await worker.drainOnce(), 1);

    assert.equal(await queueFor('scout').find(decision.ctx.item.id), undefined);
    assert.equal(runtime.calls.length, 3);
    assert.equal(runtime.closeCalls, 2, 'provider closed before each retry');
    for (const call of runtime.calls) assert.equal(call.providerSession?.id, 'claude-session-healthy');
    assert.match(runtime.calls[1]?.prompt ?? '', /Provider error retry/);
    assert.match(runtime.calls[1]?.prompt ?? '', /retry=1\/3/);
    assert.match(runtime.calls[1]?.prompt ?? '', /529 Overloaded/);
    assert.match(runtime.calls[2]?.prompt ?? '', /retry=2\/3/);
    assert.match(runtime.calls[2]?.prompt ?? '', /Do not repeat completed external side effects/);
    const activities = await activitiesForInboxItemWindow('scout', decision.ctx.item.id);
    const retries = activities.filter((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'provider.transient.retry');
    assert.equal(retries.length, 2);
    assert.equal(retries[0]?.payload?.['attempt'], 1);
    assert.equal(retries[0]?.payload?.['maxRetries'], 3);
    assert.equal(activities.some((activity) => activity.type === 'runtime.failed'), false);
    assert.equal(failures.length, 0);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker fails an item after transient retries are exhausted and tells the requester', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-transient-exhausted-test-'));
  const runtime = new TransientThenSuccessRuntime(
    10,
    "API Error: Fable 5's safeguards flagged this message (https://www.anthropic.com/legal/aup). This sometimes happens with safe, normal conversations.",
  );
  const coordinator = { agentId: 'scout', stateDir };
  const failures: Array<{ itemId: string; failure: RuntimeItemFailure }> = [];
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    worker = new AgentRuntimeWorker({
      agentId: 'scout',
      agentRuntime: runtime,
      onItemFailed: async (context, failure) => {
        failures.push({ failure, itemId: context.item.id });
      },
      pollIntervalMs: 10_000,
      providerRetry: { transientBackoffMs: [1, 1, 1] },
      queue: queueFor('scout'),
      stateDir,
      workerId: 'test-worker',
    }, silentLogger);
    const decision = await enqueueInbox(
      makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-transient-exhausted',
        teamId: 'T-demo',
        text: 'keeps getting refused',
        ts: '1770000010.000001',
        userId: 'U1',
      }),
      coordinator,
    );
    assert.equal(await worker.drainOnce(), 1);

    assert.equal(await queueFor('scout').find(decision.ctx.item.id), undefined);
    assert.equal(runtime.calls.length, 4);
    const activities = await activitiesForInboxItemWindow('scout', decision.ctx.item.id);
    assert.equal(
      activities.filter((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'provider.transient.retry').length,
      3,
    );
    const failed = activities.find((activity) => activity.type === 'runtime.failed');
    assert.equal(failed?.payload?.['failureSource'], 'provider');
    assert.equal(failed?.payload?.['retryClass'], 'transient');
    assert.equal(failed?.payload?.['retryAttempts'], 3);
    assert.equal(failed?.payload?.['maxRetries'], 3);
    assert.equal(failed?.payload?.['retryable'], false);
    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.itemId, decision.ctx.item.id);
    assert.equal(failures[0]?.failure.retryClass, 'transient');
    assert.equal(failures[0]?.failure.retryAttempts, 3);
    assert.match(String((failures[0]?.failure.error as Error).message), /safeguards flagged/);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker defers a rate-limited item until the provider reset instead of failing it', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-rate-limit-defer-test-'));
  const runtime = new FatalProviderRuntime("You've hit your session limit · resets in 45 minutes (api status 429)");
  const coordinator = { agentId: 'scout', stateDir };
  const failures: RuntimeItemFailure[] = [];
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    worker = new AgentRuntimeWorker({
      agentId: 'scout',
      agentRuntime: runtime,
      onItemFailed: async (_context, failure) => {
        failures.push(failure);
      },
      pollIntervalMs: 10_000,
      queue: queueFor('scout'),
      stateDir,
      workerId: 'test-worker',
    }, silentLogger);
    const decision = await enqueueInbox(
      makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-rate-limit-defer',
        teamId: 'T-demo',
        text: 'wait for quota',
        ts: '1770000010.000001',
        userId: 'U1',
      }),
      coordinator,
    );
    const before = Date.now();
    // 'deferred' outcome stops the drain cycle: one claim, no hot reclaim.
    assert.equal(await worker.drainOnce(), 0);
    assert.equal(runtime.calls.length, 1);

    const deferred = await queueFor('scout').find(decision.ctx.item.id);
    assert.equal(deferred?.handling.status, 'queued');
    assert.equal(deferred?.handling.deferrals, 1);
    const notBefore = Date.parse(deferred?.handling.notBefore ?? '');
    assert.ok(notBefore >= before + 44 * 60_000 && notBefore <= before + 46 * 60_000, `unexpected notBefore ${deferred?.handling.notBefore}`);

    // Still parked on the next drain.
    assert.equal(await worker.drainOnce(), 0);
    assert.equal(runtime.calls.length, 1);

    const activities = await activitiesForInboxItemWindow('scout', decision.ctx.item.id);
    const defer = activities.find((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'provider.rate_limit.defer');
    assert.equal(typeof defer?.payload?.['resumeAt'], 'string');
    assert.equal(activities.some((activity) => activity.type === 'runtime.failed'), false);
    assert.equal(failures.length, 0);
    const health = await new AgentHealthStore({ animaHome: stateDir }).get('scout');
    assert.equal(health?.reason, 'provider_rate_limited');
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker fails a rate-limited item once the deferral budget is spent', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-rate-limit-exhausted-test-'));
  const runtime = new FatalProviderRuntime('Too many requests (api status 429)');
  const coordinator = { agentId: 'scout', stateDir };
  const failures: RuntimeItemFailure[] = [];
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    worker = new AgentRuntimeWorker({
      agentId: 'scout',
      agentRuntime: runtime,
      onItemFailed: async (_context, failure) => {
        failures.push(failure);
      },
      pollIntervalMs: 10_000,
      queue: queueFor('scout'),
      stateDir,
      workerId: 'test-worker',
    }, silentLogger);
    const decision = await enqueueInbox(
      makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-rate-limit-exhausted',
        teamId: 'T-demo',
        text: 'never gets quota',
        ts: '1770000010.000001',
        userId: 'U1',
      }),
      coordinator,
    );
    // Simulate the budget already spent on earlier deferrals.
    await queueFor('scout').takeNextRunnable({ isWorkerAlive: () => true, workerId: 'test-worker' });
    await queueFor('scout').requeueDeferred(decision.ctx.item.id, {
      deferrals: MAX_RATE_LIMIT_DEFERRALS,
      notBefore: new Date(Date.now() - 1_000).toISOString(),
    });

    assert.equal(await worker.drainOnce(), 1);
    assert.equal(runtime.calls.length, 1);
    assert.equal(await queueFor('scout').find(decision.ctx.item.id), undefined);
    const activities = await activitiesForInboxItemWindow('scout', decision.ctx.item.id);
    const failed = activities.find((activity) => activity.type === 'runtime.failed');
    assert.equal(failed?.payload?.['providerReason'], 'provider_rate_limited');
    assert.equal(failed?.payload?.['retryClass'], 'rate_limited');
    assert.equal(failed?.payload?.['retryAttempts'], MAX_RATE_LIMIT_DEFERRALS);
    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.retryClass, 'rate_limit_deferrals_exhausted');
    assert.equal(failures[0]?.retryAttempts, MAX_RATE_LIMIT_DEFERRALS);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker archives a confirmed corrupt session and retries the same item fresh once', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-session-recovery-test-'));
  const runtime = new CorruptSessionThenSuccessRuntime(1);
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: runtime,
        queue: queueFor('scout'),
        pollIntervalMs: 10_000,
        stateDir,
        workerId: 'test-worker',
      }, silentLogger);
      const decision = await enqueueInbox(
        makeSlackEvent({
          channelId: 'D-user',
          eventId: 'evt-session-recovery',
          teamId: 'T-demo',
          text: 'recover this item',
          ts: '1770000010.000001',
          userId: 'U1',
        }),
        coordinator,
      );
      await runtimeSessionServiceForAgent('scout').persistProviderSession('codex-cli', {
        id: 'codex-thread-corrupt',
        updatedAt: '2026-07-11T19:20:00.000Z',
      });

      assert.equal(await worker.drainOnce(), 1);
      assert.equal(await queueFor('scout').find(decision.ctx.item.id), undefined);
      assert.equal(runtime.calls.length, 2);
      assert.equal(runtime.closeCalls, 1);
      assert.equal(runtime.calls[0]?.providerSession?.id, 'codex-thread-corrupt');
      assert.equal(runtime.calls[1]?.providerSession, undefined);
      assert.match(runtime.calls[1]?.prompt ?? '', /Provider session recovery:/);
      assert.match(runtime.calls[1]?.prompt ?? '', /previous provider session was corrupted/);
      assert.match(runtime.calls[1]?.prompt ?? '', /Do not repeat completed external side effects/);

      const session = await runtimeSessionServiceForAgent('scout').upsertPrimarySession();
      assert.equal(session.current?.id, 'codex-thread-fresh');
      assert.equal(session.archived?.length, 1);
      assert.equal(session.archived?.[0]?.id, 'codex-thread-corrupt');
      assert.equal(session.archived?.[0]?.archivedBy, 'recovery');
      const activities = allActivities(await loadState());
      const rotation = activities.find((activity) => activity.type === 'anima.session.rotate');
      assert.equal(rotation?.payload?.['automatic'], true);
      assert.equal(rotation?.payload?.['reason'], 'missing_tool_output');
      assert.equal(rotation?.payload?.['itemId'], decision.ctx.item.id);
      assert.equal(activities.some((activity) => activity.type === 'runtime.failed'), false);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

/** One item on a stored session, through a worker whose runtime fails with `failures` before it succeeds. */
async function deliverAfterFailures(
  failures: unknown[],
  items = 1,
  /** Runs once the first item is queued, before a worker takes it. */
  beforeFirstRun?: (itemId: string) => Promise<void>,
): Promise<{
  activities: Awaited<ReturnType<typeof allActivities>>;
  archived: Array<string | undefined>;
  calls: AgentRuntimeInput[];
  current: string | undefined;
}> {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-session-too-large-test-'));
  const runtime = new FailuresThenSuccessRuntime(failures);
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    return await withAnimaHome(stateDir, async () => {
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: runtime,
        queue: queueFor('scout'),
        pollIntervalMs: 10_000,
        providerRetry: { transientBackoffMs: [1, 1, 1] },
        stateDir,
        workerId: 'test-worker',
      }, silentLogger);
      for (let index = 1; index <= items; index += 1) {
        const decision = await enqueueInbox(
          makeSlackEvent({
            channelId: 'D-user',
            eventId: `evt-session-too-large-${index}`,
            teamId: 'T-demo',
            text: 'recover this item',
            ts: `1770000011.00000${index}`,
            userId: 'U1',
          }),
          coordinator,
        );
        if (index === 1) {
          await runtimeSessionServiceForAgent('scout').persistProviderSession('codex-cli', {
            id: 'codex-thread-corrupt',
            updatedAt: '2026-07-11T19:20:00.000Z',
          });
          await beforeFirstRun?.(decision.ctx.item.id);
        }
        assert.equal(await worker.drainOnce(), 1);
        assert.equal(await queueFor('scout').find(decision.ctx.item.id), undefined);
      }
      const session = await runtimeSessionServiceForAgent('scout').upsertPrimarySession();
      return {
        activities: allActivities(await loadState()),
        archived: (session.archived ?? []).map((entry) => entry.id),
        calls: runtime.calls,
        current: session.current?.id,
      };
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
}

test('runtime worker asks again on the same session before it gives up one refused as too large', async () => {
  const { activities, archived, calls, current } = await deliverAfterFailures([tooLargeRefusal(), tooLargeRefusal()]);
  assert.equal(calls.length, 3);
  // The second ask is on the stored session, as a provider error retry.
  assert.equal(calls[1]?.providerSession?.id, 'codex-thread-corrupt');
  assert.match(calls[1]?.prompt ?? '', /Provider error retry:/);
  assert.match(calls[1]?.prompt ?? '', /retry=1\/1/);
  assert.match(calls[1]?.prompt ?? '', /Previous error: unexpected status 413 Payload Too Large/);
  const retries = activities.filter((activity) => activity.payload?.['eventType'] === 'provider.transient.retry');
  assert.deepEqual(retries.map((activity) => [activity.payload?.['attempt'], activity.payload?.['maxRetries']]), [[1, 1]]);

  // Refused again: the item moves to a fresh session and is told why.
  assert.equal(calls[2]?.providerSession, undefined);
  const prompt = calls[2]?.prompt ?? '';
  assert.match(prompt, /grew past the size the provider accepts in one request/);
  assert.doesNotMatch(prompt, /was corrupted/);
  assert.match(prompt, /Do not repeat completed external side effects/);
  assert.equal(current, 'codex-thread-fresh');
  assert.deepEqual(archived, ['codex-thread-corrupt']);
  const rotations = activities.filter((activity) => activity.type === 'anima.session.rotate');
  assert.equal(rotations.length, 1);
  assert.equal(rotations[0]?.payload?.['automatic'], true);
  assert.equal(rotations[0]?.payload?.['reason'], 'request_too_large');
  assert.equal(rotations[0]?.payload?.['note'], 'Automatic recovery after request too large');
});

test('runtime worker keeps a session whose request is refused as too large once and then accepted', async () => {
  const { activities, archived, calls, current } = await deliverAfterFailures([tooLargeRefusal()], 2);
  assert.equal(calls.length, 3);
  assert.equal(calls[1]?.providerSession?.id, 'codex-thread-corrupt');
  // The next item still resumes the same session.
  assert.equal(calls[2]?.providerSession?.id, 'codex-thread-corrupt');
  assert.equal(current, 'codex-thread-corrupt');
  assert.deepEqual(archived, []);
  assert.equal(activities.some((activity) => activity.type === 'anima.session.rotate'), false);
  assert.equal(activities.some((activity) => activity.type === 'runtime.failed'), false);
});

test('runtime worker does not move an item to a fresh session when an earlier attempt failed another way', async () => {
  // The first attempt may have run tools before it broke; a fresh session would run them again.
  for (const earlier of [
    new Error('stream disconnected before completion'),
    new Error('Codex app-server runtime exited before completing the turn'),
  ]) {
    const { activities, archived, calls, current } = await deliverAfterFailures([earlier, tooLargeRefusal()]);
    assert.equal(calls.length, 2, earlier.message);
    assert.equal(current, 'codex-thread-corrupt', earlier.message);
    assert.deepEqual(archived, [], earlier.message);
    assert.equal(activities.some((activity) => activity.type === 'anima.session.rotate'), false, earlier.message);
    const failed = activities.filter((activity) => activity.type === 'runtime.failed');
    assert.equal(failed.length, 1, earlier.message);
    assert.match(String(failed[0]?.payload?.['error']), /^unexpected status 413 Payload Too Large/, earlier.message);
  }
});

const missingToolOutput = () => new ProviderSessionCorruptionError(
  'codex-thread-corrupt',
  'missing_tool_output',
  new Error('Custom tool call output is missing for call id: call_corrupt'),
);

/** Leaves the item as a restart leaves one its provider session was working on. */
async function interruptByRestart(itemId: string): Promise<void> {
  await recordAgentText({ agentId: 'scout', itemId }, 'codex-cli', 'working on it');
  await queueFor('scout').requeue(itemId, { resumeReason: 'runtime_restart' });
}

test('an item a restart interrupted reaches the fresh session that replaces its corrupt one with its own text', async () => {
  const { archived, calls, current } = await deliverAfterFailures([missingToolOutput()], 1, interruptByRestart);
  assert.equal(calls.length, 2);

  // The stored session worked on the item before the restart, so it gets only the note.
  assert.equal(calls[0]?.providerSession?.id, 'codex-thread-corrupt');
  assert.match(calls[0]?.prompt ?? '', /^Runtime restart continuation:/);
  assert.match(calls[0]?.prompt ?? '', /Continue the same task from the current session/);
  assert.doesNotMatch(calls[0]?.prompt ?? '', /recover this item/);

  // The fresh session did not.
  assert.equal(calls[1]?.providerSession, undefined);
  const prompt = calls[1]?.prompt ?? '';
  assert.match(prompt, /^Runtime restart continuation:/);
  assert.match(prompt, /Anima is sending the task again below\./);
  assert.match(prompt, /New Slack message:/);
  assert.match(prompt, /recover this item/);
  assert.doesNotMatch(prompt, /Continue the same task from the current session/);
  assert.match(prompt, /Provider session recovery:/);
  assert.ok(prompt.indexOf('recover this item') < prompt.indexOf('Provider session recovery:'));
  assert.equal(current, 'codex-thread-fresh');
  assert.deepEqual(archived, ['codex-thread-corrupt']);
});

/**
 * As an adapter does when the session it was to resume is gone: it opens a new
 * one and stores the new id, and nothing archives the old one.
 */
class ReopensMissingSessionRuntime extends CorruptSessionThenSuccessRuntime {
  constructor() {
    super(0);
  }

  override async run(input: AgentRuntimeInput): Promise<AgentRuntimeResult> {
    this.calls.push(input);
    const resumed = input.providerSession?.id;
    await input.effects.persistProviderSession({
      id: !resumed || resumed === 'codex-thread-corrupt' ? 'codex-thread-reopened' : resumed,
      updatedAt: '2026-07-11T19:30:00.000Z',
    });
    return { text: 'done on the session the adapter opened' };
  }
}

/**
 * The provider works on one item in the stored session, a restart interrupts it,
 * and another item runs before it resumes. Returns each run as item and resumed
 * session id, the prompt the interrupted item resumed with, and the session record.
 */
async function resumeAfterAnotherItemRan(runtime: CorruptSessionThenSuccessRuntime) {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-restart-session-replaced-test-'));
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    return await withAnimaHome(stateDir, async () => {
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: runtime,
        queue: queueFor('scout'),
        pollIntervalMs: 10_000,
        stateDir,
        workerId: 'test-worker',
      }, silentLogger);
      const slackEvent = (eventId: string, text: string, ts: string) =>
        makeSlackEvent({ channelId: 'D-user', eventId, teamId: 'T-demo', text, ts, userId: 'U1' });
      // Before the restart: the provider works on the item in the stored session.
      const interrupted = await enqueueInbox(slackEvent('evt-interrupted', 'the interrupted item', '1770000013.000001'), coordinator);
      const before = await runtimeSessionServiceForAgent('scout').persistProviderSession('codex-cli', {
        id: 'codex-thread-corrupt',
        updatedAt: '2026-07-11T19:20:00.000Z',
      });
      await recordAgentText({ agentId: 'scout', itemId: interrupted.ctx.item.id }, 'codex-cli', 'working on it');
      // Parked, so the other item's follow-up poll cannot claim it and the order below is fixed.
      await queueFor('scout').takeNextRunnable({ isWorkerAlive: () => true, workerId: 'test-worker' });
      await queueFor('scout').requeueDeferred(interrupted.ctx.item.id, {
        deferrals: 1,
        notBefore: new Date(Date.now() + 600_000).toISOString(),
      });
      await sleep(5);

      const other = await enqueueInbox(slackEvent('evt-runs-first', 'the other item', '1770000013.000002'), coordinator);
      assert.equal(await worker.drainOnce(), 1);
      assert.equal(await queueFor('scout').find(other.ctx.item.id), undefined);
      const otherRuns = runtime.calls.length;

      await queueFor('scout').requeue(interrupted.ctx.item.id, { resumeReason: 'runtime_restart' });
      assert.equal(await worker.drainOnce(), 1);
      assert.equal(runtime.calls.length, otherRuns + 1);
      const session = (await loadState()).sessions.scout;
      return {
        before,
        prompt: runtime.calls[otherRuns]?.prompt ?? '',
        runs: runtime.calls.map((call) => [
          call.itemId === interrupted.ctx.item.id ? 'interrupted' : 'other',
          call.providerSession?.id,
        ]),
        session,
      };
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
}

function assertSentAgain(prompt: string): void {
  assert.match(prompt, /^Runtime restart continuation:/);
  assert.match(prompt, /Anima is sending the task again below\./);
  assert.match(prompt, /New Slack message:/);
  assert.match(prompt, /the interrupted item/);
  assert.doesNotMatch(prompt, /Continue the same task from the current session/);
}

test('an item a restart interrupted carries its text when another item replaced the session first', async () => {
  // The first item to run meets the corrupt session and moves to a fresh one.
  const { prompt, runs, session } = await resumeAfterAnotherItemRan(new CorruptSessionThenSuccessRuntime(1));
  assert.deepEqual(runs, [
    ['other', 'codex-thread-corrupt'],
    ['other', undefined],
    // The interrupted item resumes a session, but not the one that worked on it.
    ['interrupted', 'codex-thread-fresh'],
  ]);
  assertSentAgain(prompt);
  assert.deepEqual(session?.archived?.map((archived) => archived.id), ['codex-thread-corrupt']);
});

test('an item a restart interrupted carries its text when an adapter opened a new session id without archiving', async () => {
  const { before, prompt, runs, session } = await resumeAfterAnotherItemRan(new ReopensMissingSessionRuntime());
  assert.deepEqual(runs, [
    ['other', 'codex-thread-corrupt'],
    ['interrupted', 'codex-thread-reopened'],
  ]);
  assertSentAgain(prompt);
  // Nothing was archived and the record's own start did not move: only the id's did.
  assert.equal(session?.archived, undefined);
  assert.equal(session?.currentStartedAt, before?.currentStartedAt);
  assert.equal(session?.current?.id, 'codex-thread-reopened');
  assert.ok((session?.current?.startedAt ?? '') > (before?.current?.startedAt ?? 'missing'));
});

test('an item a restart interrupted continues from the note when another item ran in the same session', async () => {
  const { before, prompt, runs, session } = await resumeAfterAnotherItemRan(new CorruptSessionThenSuccessRuntime(0));
  assert.deepEqual(runs, [
    ['other', 'codex-thread-corrupt'],
    ['interrupted', 'codex-thread-corrupt'],
  ]);
  assert.match(prompt, /^Runtime restart continuation:/);
  assert.match(prompt, /Continue the same task from the current session/);
  assert.doesNotMatch(prompt, /the interrupted item/);
  // Saving the same id again keeps the time it became current.
  assert.ok(before?.current?.startedAt);
  assert.equal(session?.current?.startedAt, before.current.startedAt);
});

test('a provider session keeps the time its id became current until another id or provider takes its place', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-session-id-started-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      const service = runtimeSessionServiceForAgent('scout');
      const store = new SessionStore('scout');
      const save = async (kind: string, id: string) => {
        await sleep(3);
        const saved = await service.persistProviderSession(kind, { id, updatedAt: '2026-07-11T19:20:00.000Z' });
        return saved?.current;
      };
      // A record written before the field existed has no time for its id, and saving that id again adds none.
      await store.write({
        createdAt: '2026-07-11T19:00:00.000Z',
        current: { id: 'thread-a', kind: 'codex-cli', updatedAt: '2026-07-11T19:00:00.000Z' },
        currentStartedAt: '2026-07-11T19:00:00.000Z',
        updatedAt: '2026-07-11T19:00:00.000Z',
      });
      assert.equal((await save('codex-cli', 'thread-a'))?.startedAt, undefined);

      const second = await save('codex-cli', 'thread-b');
      assert.equal(second?.startedAt, second?.updatedAt);
      const again = await save('codex-cli', 'thread-b');
      assert.equal(again?.startedAt, second?.startedAt);
      assert.ok((again?.updatedAt ?? '') > (second?.updatedAt ?? 'missing'));

      const otherProvider = await save('claude-code', 'thread-b');
      assert.equal(otherProvider?.startedAt, otherProvider?.updatedAt);
      assert.ok((otherProvider?.startedAt ?? '') > (second?.startedAt ?? 'missing'));
      // None of this is an archive, so the record's own start stays where it was.
      const stored = await store.read();
      assert.equal(stored?.currentStartedAt, '2026-07-11T19:00:00.000Z');
      assert.equal(stored?.archived, undefined);
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

/**
 * The stored session is corrupt, and the fresh session's first attempt fails once the
 * session exists: before the provider did anything, or after it answered.
 */
class FreshSessionFailsOnceRuntime extends CorruptSessionThenSuccessRuntime {
  constructor(private readonly answersBeforeFailing: boolean) {
    super(1);
  }

  override async run(input: AgentRuntimeInput): Promise<AgentRuntimeResult> {
    if (this.calls.length !== 1) return super.run(input);
    this.calls.push(input);
    await input.effects.persistProviderSession({ id: 'codex-thread-fresh', updatedAt: '2026-07-11T19:25:00.000Z' });
    if (this.answersBeforeFailing) await input.effects.recordAgentText('picking the task up');
    throw new Error('API Error: 529 Overloaded. This is a server-side issue, usually temporary (api status 529)');
  }
}

test('a retry inside the fresh session carries the interrupted item\'s text until the session has worked on it', async () => {
  for (const answersBeforeFailing of [false, true]) {
    const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-restart-fresh-session-retry-test-'));
    const runtime = new FreshSessionFailsOnceRuntime(answersBeforeFailing);
    const coordinator = { agentId: 'scout', stateDir };
    let worker: AgentRuntimeWorker | undefined;
    try {
      await withAnimaHome(stateDir, async () => {
        worker = new AgentRuntimeWorker({
          agentId: 'scout',
          agentRuntime: runtime,
          queue: queueFor('scout'),
          pollIntervalMs: 10_000,
          providerRetry: { transientBackoffMs: [1, 1, 1] },
          stateDir,
          workerId: 'test-worker',
        }, silentLogger);
        const decision = await enqueueInbox(
          makeSlackEvent({
            channelId: 'D-user',
            eventId: 'evt-restart-fresh-session-retry',
            teamId: 'T-demo',
            text: 'recover this item',
            ts: '1770000012.000001',
            userId: 'U1',
          }),
          coordinator,
        );
        await runtimeSessionServiceForAgent('scout').persistProviderSession('codex-cli', {
          id: 'codex-thread-corrupt',
          updatedAt: '2026-07-11T19:20:00.000Z',
        });
        await interruptByRestart(decision.ctx.item.id);

        assert.equal(await worker.drainOnce(), 1);
        assert.equal(runtime.calls.length, 3);
        assert.equal(runtime.calls[1]?.providerSession, undefined);
        assert.match(runtime.calls[1]?.prompt ?? '', /recover this item/);
        assert.equal(runtime.calls[2]?.providerSession?.id, 'codex-thread-fresh');
        const prompt = runtime.calls[2]?.prompt ?? '';
        assert.match(prompt, /Provider error retry:/);
        if (answersBeforeFailing) {
          // The fresh session answered, so it has the task.
          assert.match(prompt, /Continue the same task from the current session/);
          assert.doesNotMatch(prompt, /recover this item/);
        } else {
          // The session exists, but nothing shows the prompt reached it.
          assert.match(prompt, /Anima is sending the task again below\./);
          assert.match(prompt, /recover this item/);
        }
      });
    } finally {
      await worker?.close();
      await rm(stateDir, { force: true, recursive: true });
    }
  }
});

test('a reminder a restart interrupted is delivered in full when no session is left to resume', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-restart-new-session-test-'));
  const runtime = new CorruptSessionThenSuccessRuntime(0);
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: runtime,
        homePath: stateDir,
        queue: queueFor('scout'),
        pollIntervalMs: 10_000,
        stateDir,
        workerId: 'test-worker',
      }, silentLogger);
      await seedReminder('scout', 'reminder-restart-new-session', '2026-05-18T17:00:00.000Z');
      const decision = await enqueueInbox(
        makeReminderInboxItem({
          eventId: 'evt-reminder-restart-new-session',
          reminderId: 'reminder-restart-new-session',
          timestamp: '2026-05-18T17:00:00.000Z',
        }),
        { agentId: 'scout', homePath: stateDir, stateDir },
      );
      await interruptByRestart(decision.ctx.item.id);

      assert.equal(await worker.drainOnce(), 1);
      assert.equal(runtime.calls.length, 1);
      assert.equal(runtime.calls[0]?.providerSession, undefined);
      const prompt = runtime.calls[0]?.prompt ?? '';
      assert.match(prompt, /^Runtime restart continuation:/);
      assert.match(prompt, /Anima is sending the task again below\./);
      assert.match(prompt, /Scheduled reminder:/);
      assert.match(prompt, /Reminder test instructions/);
      assert.doesNotMatch(prompt, /Continue the same task from the current session/);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker does not move an item to a fresh session when an earlier run of it was cut short', async () => {
  const earlierRuns: Array<[string, (itemId: string) => Promise<void>]> = [
    // A worker that died mid-turn leaves only the turn it had recorded.
    ['worker died', async (itemId) => {
      await recordRuntimeActivity({ agentId: 'scout', itemId }, 'codex-cli', 'runtime.started');
      await sleep(5);
    }],
    // A restart marks the item it requeues.
    ['worker restarted', (itemId) => queueFor('scout').requeue(itemId, { resumeReason: 'runtime_restart' })],
  ];
  for (const [name, earlierRun] of earlierRuns) {
    const { activities, archived, calls, current } = await deliverAfterFailures([tooLargeRefusal()], 1, earlierRun);
    assert.equal(calls.length, 1, name);
    assert.equal(current, 'codex-thread-corrupt', name);
    assert.deepEqual(archived, [], name);
    assert.equal(activities.some((activity) => activity.type === 'anima.session.rotate'), false, name);
    assert.equal(activities.filter((activity) => activity.type === 'runtime.failed').length, 1, name);
  }
});

test('a too-large refusal is a plain failure when the item\'s earlier runs cannot be read', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runner-too-large-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      const runtime = new FailuresThenSuccessRuntime([tooLargeRefusal()]);
      let recoveries = 0;
      await assert.rejects(
        runProviderWithCrashRetries({
          agentId: 'scout',
          agentRuntime: runtime,
          buildInput: async () => ({}) as AgentRuntimeInput,
          itemRanBefore: async () => {
            throw new Error('activity log unreadable');
          },
          recoverCorruptSession: async () => {
            recoveries += 1;
            return true;
          },
          retry: { transientBackoffMs: [1, 1, 1] },
          signal: new AbortController().signal,
        }),
        /^ProviderTurnFailedError: unexpected status 413 Payload Too Large/,
      );
      assert.equal(runtime.calls.length, 1);
      assert.equal(recoveries, 0);
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker never rotates twice for the same corrupt-session item', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-session-recovery-once-test-'));
  const runtime = new CorruptSessionThenSuccessRuntime(2);
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: runtime,
        queue: queueFor('scout'),
        pollIntervalMs: 10_000,
        stateDir,
        workerId: 'test-worker',
      }, silentLogger);
      const decision = await enqueueInbox(
        makeSlackEvent({
          channelId: 'D-user',
          eventId: 'evt-session-recovery-once',
          teamId: 'T-demo',
          text: 'do not loop',
          ts: '1770000010.000002',
          userId: 'U1',
        }),
        coordinator,
      );
      await runtimeSessionServiceForAgent('scout').persistProviderSession('codex-cli', {
        id: 'codex-thread-corrupt',
        updatedAt: '2026-07-11T19:20:00.000Z',
      });

      assert.equal(await worker.drainOnce(), 1);
      assert.equal(runtime.calls.length, 2);
      assert.equal(runtime.closeCalls, 1);
      assert.equal(await queueFor('scout').find(decision.ctx.item.id), undefined);
      const session = await runtimeSessionServiceForAgent('scout').upsertPrimarySession();
      assert.equal(session.current, undefined);
      assert.equal(session.archived?.length, 1);
      const activities = allActivities(await loadState());
      assert.equal(
        activities.filter((activity) => activity.type === 'anima.session.rotate').length,
        1,
      );
      assert.ok(activities.some((activity) => activity.type === 'runtime.failed'));
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker requeues follow-ups accepted by the corrupt turn and appends them to the fresh turn', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-session-recovery-followup-test-'));
  const runtime = new CorruptAfterFollowupRuntime();
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: runtime,
        queue: queueFor('scout'),
        pollIntervalMs: 10_000,
        stateDir,
        workerId: 'test-worker',
      }, silentLogger);
      const primary = await enqueueInbox(
        makeSlackEvent({
          channelId: 'D-user',
          eventId: 'evt-session-recovery-primary',
          teamId: 'T-demo',
          text: 'primary item',
          ts: '1770000010.000001',
          userId: 'U1',
        }),
        coordinator,
      );
      await runtimeSessionServiceForAgent('scout').persistProviderSession('codex-cli', {
        id: 'codex-thread-corrupt',
        updatedAt: '2026-07-11T19:20:00.000Z',
      });

      const drain = worker.drainOnce();
      await waitFor(() => runtime.calls.length === 1);
      const followup = await enqueueInbox(
        makeSlackEvent({
          channelId: 'D-user',
          eventId: 'evt-session-recovery-followup',
          teamId: 'T-demo',
          text: 'follow-up that must survive',
          ts: '1770000010.000002',
          userId: 'U1',
        }),
        coordinator,
      );
      await waitForInboxItemAppendedTo('scout', followup.ctx.item.id, primary.ctx.item.id);
      assert.equal(runtime.followups.length, 1);
      await queueFor('scout').markRead([followup.ctx.item.id]);

      runtime.corruptFirstRun();
      await waitFor(() => runtime.calls.length === 2);
      await waitFor(() => runtime.followups.length === 2);
      assert.match(runtime.followups[0]?.prompt ?? '', /follow-up that must survive/);
      assert.match(runtime.followups[1]?.prompt ?? '', /follow-up that must survive/);
      // The old session had read it. The fresh one gets it as something new.
      assert.doesNotMatch(runtime.followups[1]?.prompt ?? '', /repeats a message you already got/);
      runtime.finishFreshRun();

      assert.equal(await drain, 1);
      assert.equal(await queueFor('scout').find(primary.ctx.item.id), undefined);
      assert.equal(await queueFor('scout').find(followup.ctx.item.id), undefined);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker records provider failure after retry exhaustion', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-provider-retry-exhausted-test-'));
  const runtime = new CrashThenSuccessRuntime(10);
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    worker = new AgentRuntimeWorker({
      agentId: 'scout',
      agentRuntime: runtime,
      queue: queueFor('scout'),
      pollIntervalMs: 10_000,
      stateDir,
      workerId: 'test-worker',
    }, silentLogger);
    const decision = await enqueueInbox(
      makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-provider-retry-exhausted',
        teamId: 'T-demo',
        text: 'fail this',
        ts: '1770000010.000001',
        userId: 'U1',
      }),
      coordinator,
    );
    const drain = worker.drainOnce();
    assert.equal(await drain, 1);

    assert.equal(await queueFor('scout').find(decision.ctx.item.id), undefined);
    assert.equal(runtime.calls.length, 4);
    const activities = await activitiesForInboxItemWindow('scout', decision.ctx.item.id);
    assert.equal(
      activities.filter((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'provider.crash.retry').length,
      3,
    );
    const failed = activities.find((activity) => activity.type === 'runtime.failed');
    assert.equal(failed?.payload?.['failureSource'], 'provider');
    assert.equal(failed?.payload?.['itemId'], decision.ctx.item.id);
    assert.equal(failed?.payload?.['providerReason'], 'process_crash');
    assert.equal(failed?.payload?.['retryAttempts'], 3);
    assert.equal(failed?.payload?.['maxRetries'], 3);
    assert.equal(failed?.payload?.['retryable'], false);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker records non-crash provider errors without retrying', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-provider-noncrash-test-'));
  const runtime = new FatalProviderRuntime();
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    worker = new AgentRuntimeWorker({
      agentId: 'scout',
      agentRuntime: runtime,
      queue: queueFor('scout'),
      pollIntervalMs: 10_000,
      stateDir,
      workerId: 'test-worker',
    }, silentLogger);
    const decision = await enqueueInbox(
      makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-provider-noncrash',
        teamId: 'T-demo',
        text: 'bad key',
        ts: '1770000010.000001',
        userId: 'U1',
      }),
      coordinator,
    );
    const drain = worker.drainOnce();
    assert.equal(await drain, 1);

    assert.equal(await queueFor('scout').find(decision.ctx.item.id), undefined);
    assert.equal(runtime.calls.length, 1);
    const activities = allActivities(await loadState());
    assert.equal(
      activities.some((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'provider.crash.retry'),
      false,
    );
    const failed = activities.find((activity) => activity.type === 'runtime.failed');
    assert.equal(failed?.payload?.['failureSource'], 'provider');
    assert.equal(failed?.payload?.['providerReason'], 'provider_auth_failed');
    assert.equal(failed?.payload?.['retryable'], false);
    const health = await new AgentHealthStore({ animaHome: stateDir }).get('scout');
    assert.equal(health?.state, 'unhealthy');
    assert.equal(health?.reason, 'provider_auth_failed');
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});
