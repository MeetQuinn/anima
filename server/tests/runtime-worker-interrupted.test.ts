import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { withAnimaHome } from './anima-home.js';
import { waitFor } from './helpers/harness.js';
import {
  FollowupRuntime,
  enqueueInbox,
  queueFor,
  silentLogger,
  waitForInboxItemRemoved,
} from './helpers/runtime-worker.js';
import { makeSlackEvent } from './helpers/slack.js';
import { allActivities, loadState } from './helpers/state.js';
import type { AgentRuntimeInput, AgentRuntimeResult } from '../providers/contract.js';
import { failureNoticeText, type RuntimeItemFailure } from '../runtime/failure-notice.js';
import { runtimeSessionServiceForAgent } from '../runtime/runtime-session.service.js';
import { AgentRuntimeWorker, MAX_INTERRUPTIONS } from '../runtime/runtime-worker.js';
import { isWorkerAlive, processStartedAtMs } from '../runtime/worker-liveness.js';

const DEAD_WORKER = 'scout:gone:12345';

/** Ends its run when the worker aborts it, like a provider process that is stopped. */
class StoppableRuntime extends FollowupRuntime {
  override run(input: AgentRuntimeInput): Promise<AgentRuntimeResult> {
    const stopped = new Promise<never>((_, reject) => {
      input.signal?.addEventListener('abort', () => reject(new Error('stopped')), { once: true });
    });
    return Promise.race([super.run(input), stopped]);
  }
}

function dm(id: string, text: string) {
  return makeSlackEvent({
    channelId: 'D-user',
    eventId: `evt-${id}`,
    teamId: 'T-demo',
    text,
    ts: `17700000${id}.000001`,
    userId: 'U1',
  });
}

function activityReasons(activities: ReturnType<typeof allActivities>, type: string): unknown[] {
  return activities.filter((activity) => activity.type === type).map((activity) => activity.payload?.['reason']);
}

test('work a stop interrupts continues at the next start, and so do the messages that joined it', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-shutdown-'));
  const coordinator = { agentId: 'scout', stateDir };
  const base = { agentId: 'scout', pollIntervalMs: 10_000, stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const runtime = new StoppableRuntime();
      worker = new AgentRuntimeWorker({
        ...base, agentRuntime: runtime, queue: queueFor('scout'), workerId: 'first-worker',
      }, silentLogger);
      const task = (await enqueueInbox(dm('10', 'the long job'), coordinator)).ctx.item;
      const drain = worker.drainOnce();
      await waitFor(() => runtime.calls.length === 1);
      await runtimeSessionServiceForAgent('scout').persistProviderSession('controlled', {
        id: 'session-before-stop',
        updatedAt: new Date().toISOString(),
      });
      await runtime.calls[0]?.effects.recordAgentText('working on it');
      const followup = (await enqueueInbox(dm('11', 'one more thing'), coordinator)).ctx.item;
      await waitFor(() => runtime.followups.length === 1);
      await waitFor(async () => Boolean((await queueFor('scout').find(followup.id))?.handling.appendedToItemId));

      await worker.close();
      await drain;
      worker = undefined;

      const stopped = await queueFor('scout').find(task.id);
      assert.equal(stopped?.handling.status, 'queued');
      assert.equal(stopped?.handling.resumeReason, 'runtime_restart');
      assert.equal(stopped?.handling.interruptions, 1);
      const joined = await queueFor('scout').find(followup.id);
      assert.equal(joined?.handling.status, 'queued');
      assert.equal(joined?.handling.interruptions, undefined);
      let activities = allActivities(await loadState());
      assert.deepEqual(activityReasons(activities, 'runtime.aborted'), ['shutdown']);
      assert.deepEqual(activityReasons(activities, 'runtime.failed'), []);

      const resumed = new StoppableRuntime();
      worker = new AgentRuntimeWorker({
        ...base, agentRuntime: resumed, queue: queueFor('scout'), workerId: 'second-worker',
      }, silentLogger);
      const resumedDrain = worker.drainOnce();
      await waitFor(() => resumed.followups.length === 1);
      resumed.finishNext();
      assert.equal(await resumedDrain, 1);

      assert.deepEqual(resumed.calls.map((call) => call.itemId), [task.id]);
      assert.equal(resumed.calls[0]?.providerSession?.id, 'session-before-stop');
      assert.match(resumed.calls[0]?.prompt ?? '', /the runtime restarted while this task was in progress/);
      assert.doesNotMatch(resumed.calls[0]?.prompt ?? '', /the long job/);
      assert.deepEqual(resumed.followups.flatMap((input) => input.itemIds), [followup.id]);
      assert.match(resumed.followups[0]?.prompt ?? '', /one more thing/);
      assert.deepEqual(await queueFor('scout').list(), []);
      activities = allActivities(await loadState());
      assert.deepEqual(activityReasons(activities, 'runtime.failed'), []);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('an item whose run died with its process continues, but not again and again', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-interrupted-'));
  const coordinator = { agentId: 'scout', stateDir };
  const failures: RuntimeItemFailure[] = [];
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const queue = queueFor('scout');
      const runtime = new FollowupRuntime();
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: runtime,
        onItemFailed: async (_context, failure) => { failures.push(failure); },
        pollIntervalMs: 10_000,
        queue,
        stateDir,
        workerIsAlive: () => false,
      }, silentLogger);
      const claimAndDie = () => queue.takeNextRunnable({ isWorkerAlive: () => false, workerId: DEAD_WORKER });

      const survivor = (await enqueueInbox(dm('20', 'dies three times'), coordinator)).ctx.item;
      for (let run = 0; run < MAX_INTERRUPTIONS; run += 1) await claimAndDie();
      const drain = worker.drainOnce();
      await waitFor(() => runtime.calls.length === 1);
      assert.equal(runtime.calls[0]?.itemId, survivor.id);
      assert.match(runtime.calls[0]?.prompt ?? '', /the runtime restarted while this task was in progress/);
      runtime.finishNext();
      await drain;
      assert.deepEqual(failures, []);

      const fatal = (await enqueueInbox(dm('21', 'dies every time'), coordinator)).ctx.item;
      for (let run = 0; run <= MAX_INTERRUPTIONS; run += 1) await claimAndDie();
      await worker.drainOnce();
      await waitForInboxItemRemoved('scout', fatal.id);
      assert.equal(runtime.calls.length, 1);
      assert.deepEqual(failures.map(failureNoticeText), [
        "⚠️ I've given up on this message (Anima stopped 4 times while I was working on it). Some actions may already have run; please check progress before asking me to continue.",
      ]);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('an interrupted item put back before its run began still says so', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-put-back-'));
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const queue = queueFor('scout');
      const runtime = new FollowupRuntime();
      const item = (await enqueueInbox(dm('30', 'the job'), { agentId: 'scout', stateDir })).ctx.item;
      await queue.takeNextRunnable({ isWorkerAlive: () => false, workerId: DEAD_WORKER });
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: runtime,
        // A restart begins right after the worker has claimed the item.
        isRestartDrainActive: async () => (await queue.find(item.id))?.handling.workerId === 'next-worker',
        pollIntervalMs: 10_000,
        queue,
        stateDir,
        workerId: 'next-worker',
        workerIsAlive: (workerId) => workerId === 'next-worker',
      }, silentLogger);
      assert.equal(await worker.drainOnce(), 0);
      const putBack = await queue.find(item.id);
      assert.equal(putBack?.handling.status, 'queued');
      assert.equal(putBack?.handling.resumeReason, 'runtime_restart');
      assert.equal(putBack?.handling.interruptions, 1);
      assert.equal(runtime.calls.length, 0);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('a process that started after the claim is not the worker, though it has its pid', () => {
  const startedAt = processStartedAtMs(process.ppid);
  assert.ok(startedAt && startedAt <= Date.now(), 'the parent process has a start time');
  const claimed = (offsetMs: number) => new Date(startedAt + offsetMs).toISOString();
  const workerId = `scout:worker:${process.ppid}`;
  assert.equal(isWorkerAlive(workerId), true);
  assert.equal(isWorkerAlive(workerId, claimed(5_000)), true);
  assert.equal(isWorkerAlive(workerId, claimed(-5_000)), false);
});
