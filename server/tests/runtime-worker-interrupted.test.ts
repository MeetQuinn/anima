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
import { FOLLOWUP_BATCH_MAX_ITEMS } from '../runtime/followup-appender.js';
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
  // One clock for all, or a message read exactly ten minutes before the last can be a millisecond too old.
  const now = Date.now();
  for (const { item, readMinutesAgo } of items) {
    const at = new Date(now - (readMinutesAgo ?? 0) * 60_000).toISOString();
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

/** Says when it has read its first prompt, like Claude Code, or leaves it to its first answer, like Codex. */
class FirstPromptRuntime extends StoppableRuntime {
  constructor(private readonly reports: boolean) {
    super();
  }

  reportsItemsRead(): boolean {
    return this.reports;
  }

  async start(call: number): Promise<void> {
    await waitFor(() => this.calls.length === call + 1);
    await this.calls[call]!.effects.recordRuntime('runtime.started');
  }

  async readFirstPrompt(call: number): Promise<void> {
    const { effects, itemId } = this.calls[call]!;
    if (this.reports) await effects.recordItemsRead?.([itemId!]);
    await effects.recordAgentText('on it');
  }

  /** How often it was given `text`, from `call` on. */
  timesGiven(text: string, call = 0): number {
    const prompts = [...this.calls.slice(call), ...this.followups].map((input) => input.prompt).join('\n');
    return prompts.split(text).length - 1;
  }
}

interface FirstPromptFixture {
  /** Start a worker for the queue as it is. */
  begin(runtime: FirstPromptRuntime, options?: { stallTimeoutMs: number }): void;
  /** Stop it, or put the queue back to what a process that died would leave. */
  end(how: 'a stop' | 'a crash' | 'Restart agent'): Promise<void>;
  /** The messages that have 👀 on them. */
  eyes: Set<string>;
  finish(runtime: FirstPromptRuntime): Promise<void>;
  say(ts: string, text: string, options?: { channelId?: string; wakes?: boolean }): Promise<InboxItem | undefined>;
}

/** One conversation, delivered with its context as in production. */
async function withConversation(run: (fixture: FirstPromptFixture) => Promise<void>): Promise<void> {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-worker-first-prompt-'));
  const queuePath = join(stateDir, 'agents', 'scout', 'wake-queue.json');
  let worker: AgentRuntimeWorker | undefined;
  let drain: Promise<number> | undefined;
  setCursorDeliveryEnabledForTests(true);
  try {
    await withAnimaHome(stateDir, async () => {
      const store = new ObservedConversationStore('scout');
      const eyes = new Set<string>();
      let workers = 0;
      await run({
        eyes,
        begin(runtime, options = { stallTimeoutMs: 60_000 }) {
          workers += 1;
          worker = new AgentRuntimeWorker({
            agentId: 'scout', agentRuntime: runtime, pollIntervalMs: 10_000, queue: queueFor('scout'), stateDir,
            workerId: `worker-${workers}`, workerIsAlive: () => false, ...options,
            onItemStarted: async ({ item }) => { eyes.add(item.id); },
            onItemFollowupAppended: async (_active, { item }) => { eyes.add(item.id); },
            onItemSettled: async ({ item }) => { eyes.delete(item.id); },
          }, silentLogger);
          drain = worker.drainOnce();
        },
        async end(how) {
          const atCrash = { eyes: [...eyes], queue: await readFile(queuePath, 'utf8') };
          await worker?.close(how === 'Restart agent' ? { abortReason: 'operator_restart' } : {});
          await drain;
          worker = undefined;
          if (how !== 'a crash') return;
          await writeFile(queuePath, atCrash.queue, 'utf8');
          for (const id of atCrash.eyes) eyes.add(id);
        },
        async finish(runtime) {
          runtime.finishNext();
          await drain;
          assert.deepEqual(await queueFor('scout').list(), []);
          await waitFor(() => eyes.size === 0);
        },
        async say(ts, text, { channelId = 'D-user', wakes = true } = {}) {
          const message = { channelId, teamId: 'T-demo', text, userId: 'U1' };
          await store.observe({ ...message, messageTs: ts });
          if (!wakes) return undefined;
          return (await enqueueInbox(makeSlackEvent({ ...message, eventId: `evt-${ts}`, ts }), { agentId: 'scout', stateDir })).ctx.item;
        },
      });
    });
  } finally {
    setCursorDeliveryEnabledForTests(undefined);
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
}

for (const provider of ['a provider that reports reading', 'a provider that does not']) {
  const reports = provider === 'a provider that reports reading';
  for (const end of ['a stop', 'a crash'] as const) {
    test(`${provider}: after ${end}, all the first prompt showed is given again until it was read`, async () => {
      await withConversation(async ({ begin, end: endRun, finish, say }) => {
        await say('100.000001', 'said between people', { wakes: false });
        await say('101.000001', 'the order');
        const second = (await say('102.000001', 'the question'))!;

        // Cut short twice before the agent read anything.
        for (let round = 0; round < 2; round += 1) {
          const runtime = new FirstPromptRuntime(reports);
          begin(runtime);
          await runtime.start(0);
          for (const text of ['said between people', 'the order', 'the question']) assert.ok(runtime.timesGiven(text) > 0, `${text}, round ${round}`);
          await waitFor(async () => Boolean((await queueFor('scout').find(second.id))?.handling.appendedToItemId));
          await endRun(end);
          assert.ok(await queueFor('scout').find(second.id));
        }

        const reading = new FirstPromptRuntime(reports);
        begin(reading);
        await reading.start(0);
        assert.equal(reading.timesGiven('the question'), 1);
        await reading.readFirstPrompt(0);
        await waitForInboxItemRemoved('scout', second.id);
        await endRun(end);

        // Now it is all in the session, so only the order it was working on goes on.
        const next = new FirstPromptRuntime(reports);
        begin(next);
        await next.start(0);
        for (const text of ['said between people', 'the question']) assert.equal(next.timesGiven(text), 0, text);
        await finish(next);
      });
    });
  }

  test(`${provider}: an unread follow-up shown in the next first prompt survives a second crash`, async () => {
    await withConversation(async ({ begin, end, finish, say }) => {
      await say('100.000001', 'the long job');
      const first = new FirstPromptRuntime(reports);
      begin(first);
      await first.start(0);
      await first.readFirstPrompt(0);
      await say('101.000001', 'said between people', { wakes: false });
      const question = (await say('102.000001', 'the question'))!;
      await waitFor(async () => Boolean((await queueFor('scout').find(question.id))?.handling.appendedToItemId));
      await end('a crash');

      const second = new FirstPromptRuntime(reports);
      begin(second);
      await second.start(0);
      assert.equal(second.calls[0]!.prompt.split('the question').length - 1, 1);
      await waitFor(async () => Boolean((await queueFor('scout').find(question.id))?.handling.appendedToItemId));
      await end('a crash');

      const third = new FirstPromptRuntime(reports);
      begin(third);
      await third.start(0);
      for (const text of ['said between people', 'the question']) assert.equal(third.timesGiven(text), 1, text);
      await finish(third);
    });
  });
}

for (const end of ['the agent reads it', 'the run ends without reading it', 'Restart agent'] as const) {
  test(`👀 from an earlier run go off a message the first prompt shows: ${end}`, async () => {
    await withConversation(async ({ begin, end: endRun, eyes, finish, say }) => {
      await say('100.000001', 'the long job');
      const first = new FirstPromptRuntime(true);
      begin(first);
      await first.start(0);
      await first.readFirstPrompt(0);
      await say('101.000001', 'said between people', { wakes: false });
      const question = (await say('102.000001', 'the question'))!;
      await waitFor(() => eyes.has(question.id));
      await endRun('a stop');
      assert.ok(eyes.has(question.id), 'it is still waiting');

      const second = new FirstPromptRuntime(true);
      begin(second);
      await second.start(0);
      assert.equal(second.timesGiven('the question'), 1);
      await waitFor(async () => Boolean((await queueFor('scout').find(question.id))?.handling.appendedToItemId));
      assert.ok(eyes.has(question.id), 'the agent has not read it');
      if (end === 'the agent reads it') {
        await second.readFirstPrompt(0);
        // At once: the run may go on for days.
        await waitFor(() => !eyes.has(question.id));
      }
      if (end === 'Restart agent') {
        await endRun(end);
        assert.deepEqual([...eyes], []);
      } else {
        await finish(second);
      }
    });
  });
}

test('👀 from an earlier run go off messages a follow-up shows beyond its own', async () => {
  await withConversation(async ({ begin, end, eyes, finish, say }) => {
    await say('100.000001', 'the long job', { channelId: 'C-team' });
    const first = new FirstPromptRuntime(true);
    begin(first);
    await first.start(0);
    await first.readFirstPrompt(0);
    await say('101.000001', 'said between people', { wakes: false });
    // More than one follow-up takes, and few enough to be shown together.
    for (let index = 0; index < FOLLOWUP_BATCH_MAX_ITEMS + 2; index += 1) {
      const { id } = (await say(`${102 + index}.000001`, `question ${index}`))!;
      await waitFor(() => eyes.has(id));
    }
    await end('a stop');

    const second = new FirstPromptRuntime(true);
    begin(second);
    await second.start(0);
    await waitFor(() => second.followups.length === 1);
    assert.equal(second.followups[0]!.itemIds.length, FOLLOWUP_BATCH_MAX_ITEMS);
    await waitFor(() => eyes.size === FOLLOWUP_BATCH_MAX_ITEMS + 1);
    await finish(second);
  });
});

test('background output does not count as reading where the provider reports reading', async () => {
  await withConversation(async ({ begin, finish, say }) => {
    await say('101.000001', 'the order');
    const second = (await say('102.000001', 'the question'))!;
    const runtime = new FirstPromptRuntime(true);
    begin(runtime);
    await runtime.start(0);
    await runtime.calls[0]!.effects.recordAgentText('a background task is done');
    await sleep(50);
    assert.ok(await queueFor('scout').find(second.id));
    await runtime.readFirstPrompt(0);
    await waitForInboxItemRemoved('scout', second.id);
    await finish(runtime);
  });
});

test('a quiet start is not taken for a stall because its first prompt shows a second message', async () => {
  await withConversation(async ({ begin, finish, say }) => {
    await say('101.000001', 'the order');
    const second = (await say('102.000001', 'the question'))!;
    const runtime = new FirstPromptRuntime(true);
    begin(runtime, { stallTimeoutMs: 200 });
    await runtime.start(0);
    await waitFor(async () => Boolean((await queueFor('scout').find(second.id))?.handling.appendedToItemId));
    await sleep(600);
    assert.equal(runtime.calls[0]!.signal?.aborted, false);
    await finish(runtime);
  });
});

test('a message shown in a first prompt that fails unread gets its own run', async () => {
  await withConversation(async ({ begin, finish, say }) => {
    await say('101.000001', 'the order');
    const second = (await say('102.000001', 'the question'))!;
    const runtime = new class extends FirstPromptRuntime {
      override async run(input: AgentRuntimeInput): Promise<AgentRuntimeResult> {
        if (this.calls.length > 0) return super.run(input);
        this.calls.push(input);
        await input.effects.recordRuntime('runtime.started');
        throw new Error('the model does not exist');
      }
    }(true);
    begin(runtime);
    await runtime.start(1);
    assert.equal(runtime.calls[1]!.itemId, second.id);
    await finish(runtime);
  });
});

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
