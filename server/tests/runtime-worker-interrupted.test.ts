import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { withAnimaHome } from './anima-home.js';
import { sleep, waitFor } from './helpers/harness.js';
import {
  FollowupRuntime,
  enqueueInbox,
  queueFor,
  silentLogger,
  waitForInboxItemRemoved,
} from './helpers/runtime-worker.js';
import { makeSlackEvent } from './helpers/slack.js';
import { allActivities, loadState } from './helpers/state.js';
import type { InboxItem } from '../../shared/inbox.js';
import { setCursorDeliveryEnabledForTests } from '../runtime/cursor-delivery.js';
import { ObservedConversationStore } from '../storage/schema/observed-conversation.store.js';
import type { AgentRuntimeFollowupInput, AgentRuntimeInput, AgentRuntimeResult } from '../providers/contract.js';
import { READ_BEFORE_NOTE } from '../runtime/delivery-notes.js';
import { failureNoticeText, type RuntimeItemFailure } from '../runtime/failure-notice.js';
import { defaultRuntimeService } from '../runtime/runtime.service.js';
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

/** Reads every follow-up at once, and says so, like Claude Code between two tool calls. */
class ReadingRuntime extends StoppableRuntime {
  fail: ((error: Error) => void) | undefined;

  override run(input: AgentRuntimeInput): Promise<AgentRuntimeResult> {
    const failed = new Promise<never>((_, reject) => { this.fail = reject; });
    return Promise.race([super.run(input), failed]);
  }

  override async appendToActiveRun(input: AgentRuntimeFollowupInput): Promise<{ accepted: boolean; text: string }> {
    const result = await super.appendToActiveRun(input);
    await this.calls.at(-1)?.effects.recordItemsRead?.(input.itemIds);
    return result;
  }

  /** The item ids this runtime was given, in order. */
  given(): string[] {
    return [...this.calls.map((call) => call.itemId ?? ''), ...this.followups.flatMap((input) => input.itemIds)];
  }
}

/** Let `items` join the running item `parent`, as a run that has gone on for hours would hold them. */
async function joinRun(
  stateDir: string,
  parent: InboxItem,
  items: Array<{ item: InboxItem; readMinutesAgo?: number }>,
): Promise<void> {
  const path = join(stateDir, 'agents', 'scout', 'wake-queue.json');
  const file = JSON.parse(await readFile(path, 'utf8')) as { items: Record<string, InboxItem> };
  const running = file.items[parent.id];
  assert.equal(running?.handling.status, 'running');
  for (const { item, readMinutesAgo } of items) {
    const at = new Date(Date.now() - (readMinutesAgo ?? 0) * 60_000).toISOString();
    file.items[item.id] = {
      ...item,
      handling: {
        ...item.handling,
        appendedAt: at,
        appendedToItemId: parent.id,
        startedAt: at,
        status: 'running',
        workerId: running.handling.workerId,
        ...(readMinutesAgo === undefined ? {} : { readAt: at }),
      },
    };
  }
  await writeFile(path, JSON.stringify(file), 'utf8');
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

const longRunEnds: Array<{ name: string; end: (worker: AgentRuntimeWorker, runtime: ReadingRuntime) => Promise<void> }> = [
  { name: 'a stop', end: (worker) => worker.close() },
  { name: 'a failure', end: async (_worker, runtime) => runtime.fail?.(new Error('Autocompact is thrashing')) },
  {
    name: 'a usage limit',
    end: async (_worker, runtime) => runtime.fail?.(new Error("You've hit your session limit · resets in 45 minutes (api status 429)")),
  },
  { name: 'a crash', end: async () => undefined },
];

for (const { name, end } of longRunEnds) {
  test(`after ${name}, a run of 400 read messages gives the agent only the last ones and what it hadn't read`, async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-long-run-'));
    const coordinator = { agentId: 'scout', stateDir };
    const base = { agentId: 'scout', pollIntervalMs: 10_000, stateDir };
    const settled: string[] = [];
    let worker: AgentRuntimeWorker | undefined;
    try {
      await withAnimaHome(stateDir, async () => {
        const task = (await enqueueInbox(dm('1000', 'the first message'), coordinator)).ctx.item;
        const runtime = new ReadingRuntime();
        const crashes = name === 'a crash';
        if (crashes) {
          await queueFor('scout').takeNextRunnable({ isWorkerAlive: () => false, workerId: DEAD_WORKER });
        }
        worker = new AgentRuntimeWorker({ ...base, agentRuntime: runtime, queue: queueFor('scout'), workerId: 'first' }, silentLogger);
        const drain = crashes ? undefined : worker.drainOnce();
        if (!crashes) await waitFor(() => runtime.calls.length === 1);

        // One a minute, so eleven of them were read within ten minutes of the last.
        const read = Array.from({ length: 400 }, (_, index) => dm(String(1001 + index), `handled ${index}`));
        const unread = [dm('1401', 'not read yet'), dm('1402', 'not read either')];
        await joinRun(stateDir, task, [
          ...read.map((item, index) => ({ item, readMinutesAgo: 400 - index })),
          ...unread.map((item) => ({ item })),
        ]);
        // Nothing starts again before the check below.
        worker.setIntakePaused(true);
        await end(worker, runtime);
        await waitFor(async () => crashes || (await queueFor('scout').find(read[0]!.id))?.handling.status !== 'running', { timeoutMs: 60_000 });
        const toGive = [...read.slice(-11), ...unread].map((item) => item.id);
        if (!crashes) {
          assert.equal((await defaultRuntimeService.getStatus('scout')).queueDepth, toGive.length + (name === 'a failure' ? 0 : 1));
        }
        await worker.close();
        await drain;
        worker = undefined;

        const next = new ReadingRuntime();
        worker = new AgentRuntimeWorker({
          ...base,
          agentRuntime: next,
          onItemSettled: async (context) => { settled.push(context.item.id); },
          queue: queueFor('scout'),
          workerId: 'second',
          workerIsAlive: () => false,
        }, silentLogger);
        const nextDrain = worker.drainOnce();
        const continues = name === 'a stop' || crashes ? [task.id] : [];
        await waitFor(() => next.given().length === continues.length + toGive.length, { timeoutMs: 60_000 });
        await waitFor(() => settled.length === read.length - 11, { timeoutMs: 60_000 });
        assert.deepEqual(next.given(), [...continues, ...toGive]);
        const prompts = [...next.calls, ...next.followups].map((input) => input.prompt).join('\n');
        assert.equal(prompts.split(READ_BEFORE_NOTE).length - 1, 11);
        assert.equal(await queueFor('scout').find(read[0]!.id), undefined);
        // Slack may send an event again; the agent has it already.
        assert.equal((await queueFor('scout').enqueue(read[0]!)).queued, false);
        next.finishNext();
        await nextDrain;
        assert.equal((await queueFor('scout').list()).filter((item) => item.id !== task.id).length, 0);
      });
    } finally {
      await worker?.close();
      await rm(stateDir, { force: true, recursive: true });
    }
  });
}

for (const end of ['a stop', 'a crash'] as const) {
  for (const read of [false, true]) {
    test(`after ${end}, messages shown with a follow-up are ${read ? 'not shown again once read' : 'shown again when it was not read'}`, async () => {
      const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-shown-with-'));
      const coordinator = { agentId: 'scout', stateDir };
      const base = { agentId: 'scout', pollIntervalMs: 10_000, stateDir };
      const queuePath = join(stateDir, 'agents', 'scout', 'wake-queue.json');
      let worker: AgentRuntimeWorker | undefined;
      setCursorDeliveryEnabledForTests(true);
      try {
        await withAnimaHome(stateDir, async () => {
          const store = new ObservedConversationStore('scout');
          const say = async (channelId: string, ts: string, text: string, wakes = true): Promise<InboxItem | undefined> => {
            await store.observe({ channelId, messageTs: ts, teamId: 'T-demo', text, userId: 'U1' });
            if (!wakes) return undefined;
            const event = makeSlackEvent({ channelId, eventId: `evt-${ts}`, teamId: 'T-demo', text, ts, userId: 'U1' });
            return (await enqueueInbox(event, coordinator)).ctx.item;
          };

          const runtime = read ? new ReadingRuntime() : new StoppableRuntime();
          worker = new AgentRuntimeWorker({ ...base, agentRuntime: runtime, queue: queueFor('scout'), workerId: 'first' }, silentLogger);
          await say('D-user', '100.000001', 'the long job');
          const drain = worker.drainOnce();
          await waitFor(() => runtime.calls.length === 1);
          await runtime.calls[0]!.effects.recordRuntime('runtime.started');

          await say('C-team', '101.000001', 'before the mention', false);
          const first = (await say('C-team', '102.000001', 'the first mention'))!;
          await waitFor(async () => Boolean((await queueFor('scout').find(first.id))?.handling.appendedToItemId));
          await say('C-team', '103.000001', 'between the mentions', false);
          const second = (await say('C-team', '104.000001', 'the second mention'))!;
          await waitFor(async () => Boolean((await queueFor('scout').find(second.id))?.handling.appendedToItemId));
          assert.match(runtime.followups[0]!.prompt, /before the mention/);
          assert.match(runtime.followups[1]!.prompt, /between the mentions/);
          assert.doesNotMatch(runtime.followups[1]!.prompt, /before the mention/);

          const atCrash = await readFile(queuePath, 'utf8');
          await worker.close();
          await drain;
          worker = undefined;
          if (end === 'a crash') await writeFile(queuePath, atCrash, 'utf8');

          const next = new StoppableRuntime();
          worker = new AgentRuntimeWorker({
            ...base, agentRuntime: next, queue: queueFor('scout'), workerId: 'second', workerIsAlive: () => false,
          }, silentLogger);
          const nextDrain = worker.drainOnce();
          await waitFor(() => next.calls.length === 1);
          await next.calls[0]!.effects.recordRuntime('runtime.started');
          await waitFor(async () => (await queueFor('scout').list()).every((item) => (
            item.id === next.calls[0]!.itemId || item.handling.appendedToItemId
          )));
          const prompts = [...next.calls, ...next.followups].map((input) => input.prompt).join('\n');
          for (const text of ['the first mention', 'the second mention']) assert.match(prompts, new RegExp(text));
          for (const text of ['before the mention', 'between the mentions']) {
            assert.equal(prompts.split(text).length - 1, read ? 0 : 1, text);
          }

          // All of it counts as shown now, whatever ends this run.
          next.finishNext();
          await nextDrain;
          assert.equal((await queueFor('scout').list()).length, 0);
          const cursor = await store.getCursor('slack:T-demo:C-team');
          assert.equal(cursor.status === 'present' && cursor.deliveredOrdinal, 4);
        });
      } finally {
        setCursorDeliveryEnabledForTests(undefined);
        await worker?.close();
        await rm(stateDir, { force: true, recursive: true });
      }
    });
  }
}

test('a run that fails every time has fewer messages each time, until none are left', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-fails-again-'));
  const coordinator = { agentId: 'scout', stateDir };
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const items = [];
      for (let index = 0; index < 20; index += 1) {
        items.push((await enqueueInbox(dm(String(2000 + index), `message ${index}`), coordinator)).ctx.item);
      }
      const runtime = new ReadingRuntime();
      worker = new AgentRuntimeWorker({
        agentId: 'scout', agentRuntime: runtime, pollIntervalMs: 10_000, queue: queueFor('scout'), stateDir,
      }, silentLogger);
      const drain = worker.drainOnce();
      const sizes: number[] = [];
      for (let left = items.length; left > 0;) {
        await waitFor(async () => (await queueFor('scout').list()).every((item) => (
          item.handling.status === 'running' && (item.handling.readAt || !item.handling.appendedToItemId)
        )), { timeoutMs: 60_000 });
        sizes.push((await queueFor('scout').list()).length);
        const before = runtime.calls.length;
        runtime.fail?.(new Error('Autocompact is thrashing'));
        await waitFor(async () => runtime.calls.length > before || (await queueFor('scout').list()).length === 0, { timeoutMs: 60_000 });
        left = (await queueFor('scout').list()).length;
      }
      await drain;
      // All 20 at first, the 19 that joined once more, and from then on only the last.
      assert.deepEqual(sizes, [20, 19, 1]);
      assert.deepEqual(items.filter((item) => !runtime.given().includes(item.id)), []);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('closing waits for the clean-up of one read message, not of all', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-clean-up-'));
  const coordinator = { agentId: 'scout', stateDir };
  let started = 0;
  let finished = 0;
  let worker: AgentRuntimeWorker | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const task = (await enqueueInbox(dm('3000', 'the first message'), coordinator)).ctx.item;
      await queueFor('scout').takeNextRunnable({ isWorkerAlive: () => false, workerId: DEAD_WORKER });
      await joinRun(stateDir, task, Array.from({ length: 50 }, (_, index) => (
        { item: dm(String(3001 + index), `handled ${index}`), readMinutesAgo: 1000 - index * 15 }
      )));
      worker = new AgentRuntimeWorker({
        agentId: 'scout',
        agentRuntime: new ReadingRuntime(),
        onItemSettled: async (context) => {
          if (context.item.id === task.id) return;
          started += 1;
          await sleep(50);
          finished += 1;
        },
        pollIntervalMs: 10_000,
        queue: queueFor('scout'),
        stateDir,
        workerIsAlive: () => false,
      }, silentLogger);
      const drain = worker.drainOnce();
      await waitFor(() => started === 2);
      await worker.close();
      await drain;
      assert.equal(finished, started);
      assert.ok(started < 10, `${started} of 49 were cleaned up`);
    });
  } finally {
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});
