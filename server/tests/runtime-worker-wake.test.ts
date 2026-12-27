import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { agentConfigSchema } from '../../shared/agent-config.js';
import type { InboxItem } from '../../shared/inbox.js';
import { withAnimaHome } from './anima-home.js';
import { makeSlackEvent } from './helpers/slack.js';
import { sleep, waitFor, withTempAnimaHome } from './helpers/harness.js';
import { WakeQueueService } from '../inbox/wake-queue.service.js';
import { onWake, WAKE_FILE_PREFIX } from '../inbox/wake-signal.js';
import { RuntimeHost } from '../runtime/host.js';
import { allActivities, loadState } from './helpers/state.js';
import { AgentRuntimeWorker } from '../runtime/runtime-worker.js';
import { clearRestartDrain, requestRestartDrain } from '../services/restart-drain.js';
import { findActiveRuntimeItem } from '../runtime/active-item.js';
import { runtimeSessionServiceForAgent } from '../runtime/runtime-session.service.js';
import { removeProcessingReactions } from '../runtime/processing-reactions.js';
import {
  AbortableRuntime,
  CloseOptionsRuntime,
  ControlledRuntime,
  DrainableRuntime,
  NullReadEnqueueQueue,
  enqueueInbox,
  ensureTestAgentConfig,
  queueFor,
  silentLogger,
  waitForInboxItemRemoved,
  waitForInboxItemStatus,
} from './helpers/runtime-worker.js';

test('runtime worker wakes on enqueue without waiting for poll interval', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-wake-signal-test-'));
  const runtime = new ControlledRuntime();
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      await ensureTestAgentConfig(coordinator);
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: runtime,
        pollIntervalMs: 60_000,
        queue: queueFor('scout'),
        stateDir,
        workerId: 'test-worker',
      }, silentLogger);
      worker.start();

      const decision = await enqueueInbox(
        makeSlackEvent({
          channelId: 'D-user',
          eventId: 'evt-wake-signal',
          teamId: 'T-demo',
          text: 'wake now',
          ts: '1770000010.000001',
          userId: 'U1',
        }),
        coordinator,
      );

      await waitFor(() => runtime.calls.length === 1);
      assert.equal((await queueFor('scout').find(decision.ctx.item.id))?.handling.status, 'running');
      runtime.finishNext();
      await waitForInboxItemRemoved('scout', decision.ctx.item.id);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

function meetingQuestion(n: number): InboxItem {
  const now = new Date().toISOString();
  const requestId = 'req_' + n.toString(16).padStart(32, '0');
  return {
    id: 'zoom:' + requestId, kind: 'zoom_consult', requestId, truncated: false,
    meeting: { id: 'mtg_' + 'a'.repeat(32), title: 'Test call', startedAt: now },
    segments: [{ speaker: 'room', text: 'Private question ' + n, startMs: 0, endMs: 1 }],
    receivedAt: now, handling: { status: 'queued', createdAt: now, updatedAt: now },
  };
}

// A child process cannot reach the host's EventEmitter. Use the real queue writer
// so this also fails if the host wakes before the item is committed.
async function enqueueFromWeb(item: InboxItem) {
  const module = new URL('../inbox/wake-queue.service.js', import.meta.url).href;
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import { WakeQueueService } from ${JSON.stringify(module)};
    await new WakeQueueService('scout').enqueue(JSON.parse(process.argv[1]));
  `, JSON.stringify(item)]);
}

async function retryFromWeb(itemId: string) {
  const module = new URL('../inbox/deferred-wake-retry.service.js', import.meta.url).href;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import { retryDeferredWakeNow } from ${JSON.stringify(module)};
    const result = await retryDeferredWakeNow('scout', process.argv[1]);
    if (result.kind !== 'retried') throw new Error(result.reason);
    console.log(result.retryItemId);
  `, itemId]);
  return stdout.trim();
}

test('web onboarding and Retry now wake the intended idle worker without Zoom or polling', () =>
  withTempAnimaHome(async stateDir => {
    const scout = agentConfigSchema('scout').parse({
      homePath: stateDir, slack: { appToken: 'xapp-test', botToken: 'xoxb-test', teamId: 'T-demo' },
    });
    assert.ok(!scout.zoom?.enabled);
    const other = agentConfigSchema('other').parse({ enabled: false });
    // Keep the host runnable without exposing Slack credentials to directory lookups.
    await ensureTestAgentConfig({ stateDir, agentId: scout.id });
    const runtime = new ControlledRuntime();
    let idle = false;
    let otherWakes = 0;
    const unsubscribe = onWake('other', () => { otherWakes++; });
    const host = new RuntimeHost({ pollIntervalMs: 60_000 }, {
      animaHome: stateDir, loadAgents: async () => [scout, other],
      ensureDefaultSkills: async () => {}, validateAgent: () => {}, logger: silentLogger,
      // Once the agent has a message, any host pass would queue a Dreaming run, which nothing here finishes.
      memoryCoherenceScheduler: { async reconcile() {} },
      startAgent: async agent => {
        const worker = new AgentRuntimeWorker({
          agentId: agent.id, stateDir, queue: queueFor(agent.id), agentRuntime: runtime,
          pollIntervalMs: 60_000, onIdle: async () => { idle = true; },
        }, silentLogger);
        worker.start();
        return { stop: () => worker.close(), hasPendingItems: () => worker.hasPendingItems() };
      },
    });
    try {
      await host.start();
      await waitFor(() => idle);
      await writeFile(join(stateDir, 'run', WAKE_FILE_PREFIX + 'other'), '1');
      const now = new Date().toISOString();
      const onboarding: InboxItem = {
        id: 'agent-onboarding:scout:U1', kind: 'onboarding', channelId: 'D-user', teamId: 'T-demo',
        operator: { displayName: 'User', slackUserId: 'U1' }, text: 'Introduce yourself',
        receivedAt: now, handling: { status: 'queued', createdAt: now, updatedAt: now },
      };
      idle = false;
      await enqueueFromWeb(onboarding);
      await waitFor(() => runtime.calls.length === 1);
      assert.equal(runtime.calls[0]?.itemId, onboarding.id);
      runtime.finishNext();
      await waitForInboxItemRemoved(scout.id, onboarding.id);
      await waitFor(() => idle);

      const deferred = makeSlackEvent({
        channelId: 'D-user', eventId: 'deferred', teamId: 'T-demo', text: 'retry me', userId: 'U1',
      });
      deferred.handling.notBefore = new Date(Date.now() + 3_600_000).toISOString();
      await enqueueFromWeb(deferred);
      const retryId = await retryFromWeb(deferred.id);
      await waitFor(() => runtime.calls.length === 2);
      assert.equal(runtime.calls[1]?.itemId, retryId);
      runtime.finishNext();
      await waitForInboxItemRemoved(scout.id, retryId);
      assert.equal(await queueFor(scout.id).find(deferred.id), undefined);
      assert.equal(otherWakes, 0);
      assert.equal(runtime.calls.length, 2);
      assert.equal(await readFile(join(stateDir, 'run', WAKE_FILE_PREFIX + scout.id), 'utf8'), '1');
    } finally {
      unsubscribe();
      await host.stop();
    }
  }));

test('only runnable work without a local worker emits a cross-process hint', () =>
  withTempAnimaHome(async stateDir => {
    const run = join(stateDir, 'run');
    await mkdir(run);
    const queue = queueFor('error'); // valid agent ID, also a reserved EventEmitter name
    const off = onWake('error', () => {});
    try {
      await queue.enqueue(meetingQuestion(1));
    } finally {
      off();
    }
    assert.ok((await queue.enqueue(meetingQuestion(1))).duplicate);
    const held = meetingQuestion(2);
    const staged = meetingQuestion(3);
    const deferred = meetingQuestion(4);
    deferred.handling.notBefore = new Date(Date.now() + 3_600_000).toISOString();
    assert.ok((await queue.enqueue(held, { holdUntilRun: true })).held);
    assert.ok((await queue.enqueueStaged(staged)).staged);
    await queue.enqueue(deferred);
    await queue.requeueQuiet(meetingQuestion(1).id);
    await queue.requeueDeferred(deferred.id, { deferrals: 1, notBefore: deferred.handling.notBefore });
    assert.deepEqual(await readdir(run), []);

    const marker = join(run, WAKE_FILE_PREFIX + 'error');
    assert.ok(await queue.releaseHeld(held.id));
    assert.equal(await readFile(marker, 'utf8'), '1');
    await rm(marker);
    assert.ok(await queue.publishQueued(staged.id));
    assert.equal(await readFile(marker, 'utf8'), '1');
    await rm(marker);
    await queue.requeue(deferred.id);
    assert.equal(await readFile(marker, 'utf8'), '1');
  }));

test('a worker with the same agent ID in another home does not receive or suppress a wake', () =>
  withTempAnimaHome(async stateDir => {
    let wakes = 0;
    const off = onWake('scout', () => { wakes++; });
    try {
      const other = join(stateDir, 'other');
      await mkdir(join(other, 'run'), { recursive: true });
      await withAnimaHome(other, () => queueFor('scout').enqueue(meetingQuestion(1)));
      assert.equal(wakes, 0);
      assert.deepEqual(await readdir(join(other, 'run')), [WAKE_FILE_PREFIX + 'scout']);
    } finally {
      off();
    }
  }));

test('a failed cross-process hint leaves the question available to the fallback poll', () =>
  withTempAnimaHome(async stateDir => {
    const agentId = 'scout';
    await ensureTestAgentConfig({ stateDir, agentId });
    // A directory at the marker path makes the write fail even when running as root.
    await mkdir(join(stateDir, 'run', WAKE_FILE_PREFIX + agentId), { recursive: true });
    const runtime = new ControlledRuntime();
    let idle = false;
    const worker = new AgentRuntimeWorker({
      agentId, stateDir, agentRuntime: runtime, pollIntervalMs: 150,
      queue: queueFor(agentId), onIdle: async () => { idle = true; },
    }, silentLogger);
    try {
      worker.start();
      await waitFor(() => idle);
      const question = meetingQuestion(1);
      await enqueueFromWeb(question);
      await waitFor(() => runtime.calls.length === 1);
      assert.equal(runtime.calls[0]?.itemId, question.id);
      runtime.finishNext();
      await waitForInboxItemRemoved(agentId, question.id);
    } finally {
      await worker.close();
    }
  }));

test('runtime worker re-drains when a wake arrives before active drain clears', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-pending-redrain-test-'));
  const runtime = new ControlledRuntime();
  const coordinator = { agentId: 'scout', stateDir };
  const second = makeSlackEvent({
    channelId: 'D-user',
    eventId: 'evt-pending-redrain-second',
    teamId: 'T-demo',
    text: 'second prompt',
    ts: '1770000011.000001',
    userId: 'U1',
  });
  const queue = new NullReadEnqueueQueue('scout', () => runtime.completed === 1, second);
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      await ensureTestAgentConfig(coordinator);
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: runtime,
        pollIntervalMs: 60_000,
        queue,
        stateDir,
        workerId: 'test-worker',
      }, silentLogger);
      worker.start();

      await enqueueInbox(
        makeSlackEvent({
          channelId: 'D-user',
          eventId: 'evt-pending-redrain-first',
          teamId: 'T-demo',
          text: 'first prompt',
          ts: '1770000010.000001',
          userId: 'U1',
        }),
        coordinator,
      );

      await waitFor(() => runtime.calls.length === 1);
      runtime.finishNext();
      await waitFor(() => runtime.calls.length === 2);
      assert.match(runtime.calls[1]?.prompt ?? '', /second prompt/);
      runtime.finishNext();
      await waitFor(() => runtime.completed === 2);
      await waitForInboxItemRemoved('scout', second.id);
      // settle window: asserting absence of an extra redrain runtime call.
      await sleep(50);
      assert.equal(runtime.calls.length, 2);
      assert.equal(queue.redrainEmptyChecks, 1);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker duplicate enqueue does not emit a wake signal', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-duplicate-wake-test-'));
  const coordinator = { agentId: 'scout', stateDir };
  let wakes = 0;
  let unsubscribe: (() => void) | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      await ensureTestAgentConfig(coordinator);
      unsubscribe = onWake('scout', () => {
        wakes += 1;
      });
      const event = makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-duplicate-wake',
        teamId: 'T-demo',
        text: 'dedupe me',
        ts: '1770000010.000001',
        userId: 'U1',
      });

      assert.equal((await new WakeQueueService('scout').enqueue(event)).queued, true);
      assert.equal(wakes, 1);
      assert.equal((await new WakeQueueService('scout').enqueue(event)).duplicate, true);
      assert.equal(wakes, 1);
    });
  } finally {
    unsubscribe?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker close unsubscribes from wake signals', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-wake-close-test-'));
  const runtime = new ControlledRuntime();
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      await ensureTestAgentConfig(coordinator);
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: runtime,
        pollIntervalMs: 60_000,
        queue: queueFor('scout'),
        stateDir,
        workerId: 'test-worker',
      }, silentLogger);
      worker.start();
      await worker.close();
      worker = undefined;

      await enqueueInbox(
        makeSlackEvent({
          channelId: 'D-user',
          eventId: 'evt-after-close',
          teamId: 'T-demo',
          text: 'after close',
          ts: '1770000010.000001',
          userId: 'U1',
        }),
        coordinator,
      );
      // settle window: asserting absence of runtime calls after the worker unsubscribes.
      await sleep(50);
      assert.equal(runtime.calls.length, 0);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker wake signals are isolated by agent id', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-wake-isolation-test-'));
  const alphaRuntime = new ControlledRuntime();
  const bravoRuntime = new ControlledRuntime();
  let alphaWorker: AgentRuntimeWorker | undefined;
  let bravoWorker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const alpha = { agentId: 'alpha', stateDir };
      const bravo = { agentId: 'bravo', stateDir };
      await ensureTestAgentConfig(alpha);
      await ensureTestAgentConfig(bravo);
      alphaWorker = new AgentRuntimeWorker({
        agentId: 'alpha',
        agentRuntime: alphaRuntime,
        pollIntervalMs: 60_000,
        queue: queueFor('alpha'),
        stateDir,
        workerId: 'alpha-worker',
      }, silentLogger);
      bravoWorker = new AgentRuntimeWorker({
        agentId: 'bravo',
        agentRuntime: bravoRuntime,
        pollIntervalMs: 60_000,
        queue: queueFor('bravo'),
        stateDir,
        workerId: 'bravo-worker',
      }, silentLogger);
      alphaWorker.start();
      bravoWorker.start();

      await enqueueInbox(
        makeSlackEvent({
          channelId: 'D-alpha',
          eventId: 'evt-alpha-wake',
          teamId: 'T-demo',
          text: 'alpha only',
          ts: '1770000010.000001',
          userId: 'U1',
        }),
        alpha,
      );

      await waitFor(() => alphaRuntime.calls.length === 1);
      // settle window: asserting absence of wake handling by the other agent.
      await sleep(50);
      assert.equal(bravoRuntime.calls.length, 0);
      alphaRuntime.finishNext();
      await waitFor(() => alphaRuntime.completed === 1);
    });
  } finally {
    await alphaWorker?.close();
    await bravoWorker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('queued Slack listener persists work for a separate runtime worker', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-slack-queued-worker-test-'));
  const runtime = new ControlledRuntime();
  const reactionCalls: string[] = [];
  const reactionClient = {
    add: async (reaction: { channel: string; name: string; timestamp: string }) => {
      reactionCalls.push(`add:${reaction.channel}:${reaction.timestamp}:${reaction.name}`);
    },
    remove: async (reaction: { channel: string; name: string; timestamp: string }) => {
      reactionCalls.push(`remove:${reaction.channel}:${reaction.timestamp}:${reaction.name}`);
    },
  };
  const coordinator = ({ agentId: 'scout', stateDir });
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    worker = new AgentRuntimeWorker({
      agentId: 'scout',
      agentRuntime: runtime,
      queue: queueFor('scout'),
      onItemSettled: (context) => removeProcessingReactions({ context, reactionClient }),
      stateDir,
      workerId: 'test-worker',
    }, silentLogger);
    const decision = await enqueueInbox(
      makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-queued',
        teamId: 'T-demo',
        text: 'queued',
        ts: '1770000010.000001',
        userId: 'U1',
      }),
      coordinator,
    );

    assert.equal(decision.queued, true);
    assert.equal((await queueFor('scout').list())[0]?.handling.status, 'queued');

    const drain = worker.drainOnce();
    await waitFor(() => runtime.calls.length === 1);
    assert.match(runtime.calls[0]?.prompt ?? '', /queued/);
    assert.equal((await queueFor('scout').list())[0]?.handling.status, 'running');
    runtime.finishNext();
    assert.equal(await drain, 1);

    assert.equal(await queueFor('scout').find(decision.ctx.item.id), undefined);
    assert.equal(
      allActivities(await loadState()).some((activity) =>
        activity.type === 'runtime.event'
        && activity.payload?.['eventType'] === 'runtime.restart_resumed'
      ),
      false,
    );
    assert.deepEqual(reactionCalls, ['remove:D-user:1770000010.000001:eyes']);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker drain close lets active item finish before clearing audit pointer', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-drain-close-test-'));
  const runtime = new ControlledRuntime();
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
          eventId: 'evt-drain-close',
          teamId: 'T-demo',
          text: 'finish before recycle',
          ts: '1770000010.000001',
          userId: 'U1',
        }),
        coordinator,
      );
      const drain = worker.drainOnce();
      await waitFor(() => runtime.calls.length === 1);
      assert.equal((await findActiveRuntimeItem('scout'))?.itemId, decision.ctx.item.id);

      const close = worker.close({ drainActive: true });
      // settle window: asserting absence of active-item cleanup while drainActive close is waiting.
      await sleep(30);
      assert.equal((await findActiveRuntimeItem('scout'))?.itemId, decision.ctx.item.id);
      assert.equal((await queueFor('scout').find(decision.ctx.item.id))?.handling.status, 'running');

      runtime.finishNext();
      await close;
      await drain;
      assert.equal(await queueFor('scout').find(decision.ctx.item.id), undefined);
      assert.equal(await findActiveRuntimeItem('scout'), undefined);
      worker = undefined;
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker forwards force timeout when closing after drain', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-drain-close-force-test-'));
  const runtime = new CloseOptionsRuntime();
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

      await worker.close({ drainActive: true, forceAfterMs: 123 });
      assert.deepEqual(runtime.closeOptions, [{ forceAfterMs: 123 }]);
      worker = undefined;
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker leaves queued work untouched while a restart drain marker is active', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-restart-drain-marker-test-'));
  const runtime = new ControlledRuntime();
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      await requestRestartDrain(60_000);
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: runtime,
        queue: queueFor('scout'),
        stateDir,
        workerId: 'test-worker',
      }, silentLogger);
      const decision = await enqueueInbox(
        makeSlackEvent({
          channelId: 'D-user',
          eventId: 'evt-restart-drain-marker',
          teamId: 'T-demo',
          text: 'stay queued',
          ts: '1770000010.000001',
          userId: 'U1',
        }),
        coordinator,
      );

      assert.equal(await worker.drainOnce(), 0);
      assert.equal(runtime.calls.length, 0);
      assert.equal((await queueFor('scout').find(decision.ctx.item.id))?.handling.status, 'queued');
    });
  } finally {
    await withAnimaHome(stateDir, async () => clearRestartDrain().catch(() => undefined));
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker drains a running item for restart without marking it failed', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-restart-drain-test-'));
  const runtime = new DrainableRuntime();
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: runtime,
        idleTimeoutMs: 1_000,
        queue: queueFor('scout'),
        pollIntervalMs: 10_000,
        stateDir,
        workerId: 'test-worker',
      }, silentLogger);
      const decision = await enqueueInbox(
        makeSlackEvent({
          channelId: 'D-user',
          eventId: 'evt-restart-drain',
          teamId: 'T-demo',
          text: 'drain me',
          ts: '1770000010.000001',
          userId: 'U1',
        }),
        coordinator,
      );
      const drain = worker.drainOnce();
      await waitFor(() => runtime.calls.length === 1);
      // The session the item will resume in is open, and the provider works on the item.
      await runtimeSessionServiceForAgent('scout').persistProviderSession('controlled', {
        id: 'controlled-session-interrupted',
        updatedAt: new Date().toISOString(),
      });
      await runtime.calls[0]?.effects.recordAgentText('working on it');

      await requestRestartDrain(60_000);
      await queueFor('scout').requestDrain({ itemId: decision.ctx.item.id, timeoutMs: 1_000 });
      await waitForInboxItemStatus('scout', decision.ctx.item.id, 'queued', 3_000);
      assert.equal(await drain, 1);

      const item = await queueFor('scout').find(decision.ctx.item.id);
      assert.equal(item?.handling.status, 'queued');
      assert.equal(item?.handling.drainRequestedAt, undefined);
      assert.equal(item?.handling.drainTimeoutMs, undefined);
      assert.equal(item?.handling.resumeReason, 'runtime_restart');
      assert.equal(runtime.drainCalls.length, 1);
      assert.equal(runtime.drainCalls[0]?.activeItemId, decision.ctx.item.id);
      let activities = allActivities(await loadState());
      assert.equal(activities.some((activity) => activity.type === 'runtime.failed'), false);
      const aborted = activities.find((activity) => activity.type === 'runtime.aborted');
      assert.equal(aborted?.payload?.['reason'], 'restart_drain');

      await worker?.close();
      worker = undefined;
      await clearRestartDrain();

      // The interrupted run worked on the item in its session, and the item continues there.
      const resumedRuntime = new ControlledRuntime();
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: resumedRuntime,
        queue: queueFor('scout'),
        pollIntervalMs: 10_000,
        stateDir,
        workerId: 'resumed-worker',
      }, silentLogger);
      const resumeDrain = worker.drainOnce();
      await waitFor(() => resumedRuntime.calls.length === 1);
      assert.equal(resumedRuntime.calls[0]?.itemId, decision.ctx.item.id);
      assert.equal(resumedRuntime.calls[0]?.providerSession?.id, 'controlled-session-interrupted');
      const resumedPrompt = resumedRuntime.calls[0]?.prompt ?? '';
      assert.match(resumedPrompt, new RegExp(`^Runtime restart continuation:\\n\\n\\[item=${decision.ctx.item.id} time=[^\\]]+\\]\\n\\nAnima note: the runtime restarted while this task was in progress\\.`));
      assert.match(resumedPrompt, /Check `anima outbox` for what you already sent and `anima inbox` for what arrived before re-sending anything\./);
      assert.doesNotMatch(resumedPrompt, /Anima system/);
      assert.doesNotMatch(resumedRuntime.calls[0]?.prompt ?? '', /drain me/);
      resumedRuntime.finishNext();
      assert.equal(await resumeDrain, 1);

      activities = allActivities(await loadState());
      assert.equal(activities.some((activity) => activity.type === 'runtime.failed'), false);
      const resumeEvents = activities.filter((activity) =>
        activity.type === 'runtime.event'
        && activity.payload?.['eventType'] === 'runtime.restart_resumed'
      );
      assert.equal(resumeEvents.length, 1);
      assert.equal(resumeEvents[0]?.payload?.['message'], 'Resumed after restart');
      assert.equal(resumeEvents[0]?.payload?.['itemId'], decision.ctx.item.id);
    });
  } finally {
    await withAnimaHome(stateDir, async () => clearRestartDrain().catch(() => undefined));
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker requeues an active item when an account switch closes its runtime', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-account-switch-requeue-test-'));
  const runtime = new AbortableRuntime();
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
        workerId: 'old-account-worker',
      }, silentLogger);
      const decision = await enqueueInbox(
        makeSlackEvent({
          channelId: 'D-user',
          eventId: 'evt-account-switch-requeue',
          teamId: 'T-demo',
          text: 'continue on the selected account',
          ts: '1770000010.000001',
          userId: 'U1',
        }),
        coordinator,
      );
      const drain = worker.drainOnce();
      await waitFor(() => runtime.calls.length === 1);

      await worker.close({ abortReason: 'restart_drain', forceAfterMs: 123 });
      await drain;

      const item = await queueFor('scout').find(decision.ctx.item.id);
      assert.equal(item?.handling.status, 'queued');
      assert.equal(item?.handling.resumeReason, 'runtime_restart');
      const activities = allActivities(await loadState());
      assert.equal(activities.some((activity) => activity.type === 'runtime.failed'), false);
      assert.equal(
        activities.find((activity) => activity.type === 'runtime.aborted')?.payload?.['reason'],
        'restart_drain',
      );
      worker = undefined;
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('runtime worker stops a item when queue requestStop sets stopRequestedAt', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-stop-test-'));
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
        eventId: 'evt-stop',
        teamId: 'T-demo',
        text: 'stop me',
        ts: '1770000010.000001',
        userId: 'U1',
      }),
      coordinator,
    );
    const drain = worker.drainOnce();
    await waitFor(() => runtime.calls.length === 1);

    const stopping = await queueFor('scout').requestStop(decision.ctx.item.id);
    assert.ok(stopping.handling.stopRequestedAt, 'expected stopRequestedAt to be set');
    await waitForInboxItemRemoved('scout', decision.ctx.item.id, 5_000);
    await drain;

    const activities = allActivities(await loadState());
    const aborted = activities.find((activity) => activity.type === 'runtime.aborted');
    assert.equal(aborted?.payload?.['reason'], 'user_stop');
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});
