import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { InboxItem, MemoryCoherenceInboxItem } from '../../shared/inbox.js';
import { runIngestPipeline } from '../inbox/ingest-pipeline.js';
import { WakeQueueService } from '../inbox/wake-queue.service.js';
import { messageServiceForAgent } from '../messages/message.service.js';
import { agentsDir } from '../storage/schema/agent.store.js';
import {
  WakeQueueStore,
  type WakeQueueFile,
  type WakeQueueSeenMarker,
} from '../storage/schema/wake-queue.store.js';
import { makeSlackEvent } from './helpers/slack.js';
import { withAnimaHome } from './anima-home.js';
import { loadState } from './helpers/state.js';

function memoryWakeQueueStore(
  initialItems: Record<string, InboxItem> = {},
  initialSeen: Record<string, WakeQueueSeenMarker> = {},
) {
  let state: WakeQueueFile = { items: { ...initialItems }, seen: { ...initialSeen } };
  let previousUpdate = Promise.resolve();
  return {
    async read() {
      return state;
    },
    async update(op: (current: WakeQueueFile) => WakeQueueFile | Promise<WakeQueueFile>) {
      const currentUpdate = previousUpdate.then(async () => {
        state = await op(state);
        return state;
      });
      previousUpdate = currentUpdate.then(() => undefined, () => undefined);
      return currentUpdate;
    },
  };
}

function makeMemoryCoherenceItem(input: {
  agentId: string;
  localDate: string;
  receivedAt: string;
  scheduledSlotAt: string;
  scheduledSlotLabel?: string;
}): MemoryCoherenceInboxItem {
  return {
    handling: {
      createdAt: input.receivedAt,
      queuedAt: input.receivedAt,
      status: 'queued',
      updatedAt: input.receivedAt,
    },
    id: `memory-coherence:${input.agentId}:${input.localDate}`,
    kind: 'memory_coherence',
    receivedAt: input.receivedAt,
    scheduledSlotAt: input.scheduledSlotAt,
    scheduledSlotLabel: input.scheduledSlotLabel ?? '05:02 agent-local',
  };
}

test('wake queue store ignores duplicate Slack message deliveries', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-slack-queued-dedupe-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      const queue = new WakeQueueService('scout');
      const first = await queue.enqueue(
        makeSlackEvent({
          channelId: 'C-product',
          eventId: 'slack:T-demo:C-product:1770000010.000001',
          teamId: 'T-demo',
          text: '<@U999> remember bagels',
          ts: '1770000010.000001',
          userId: 'U1',
        }),
      );

      const second = await queue.enqueue(
        makeSlackEvent({
          channelId: 'C-product',
          eventId: 'slack:T-demo:C-product:1770000010.000001',
          teamId: 'T-demo',
          text: '<@U999> remember bagels',
          ts: '1770000010.000001',
          userId: 'U1',
        }),
      );

      assert.equal(first.queued, true);
      assert.equal(second.duplicate, true);
      assert.equal(second.item.id, first.item.id);
      assert.deepEqual((await queue.list()).map((item) => item.id), [first.item.id]);

      const state = await loadState();
      assert.equal(Object.keys(state.events).length, 1);
      assert.equal(Object.keys(state.items).length, 1);
      assert.equal(state.items[first.item.id]?.id, 'slack:T-demo:C-product:1770000010.000001');
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('wake queue store can use an injected file persistence', async () => {
  const queue = new WakeQueueService(
    'scout',
    new WakeQueueStore('scout', memoryWakeQueueStore()),
    { recordInboxItem: async () => undefined },
  );
  const event = makeSlackEvent({
    channelId: 'D-user',
    eventId: 'evt-injected-store',
    teamId: 'T-demo',
    text: 'queued without filesystem store',
    ts: '1770000010.000001',
    userId: 'U1',
  });

  const decision = await queue.enqueue(event);
  assert.equal(decision.queued, true);

  const claimed = await queue.takeNextRunnable({ isWorkerAlive: () => true, workerId: 'worker-1' });
  assert.equal(claimed?.id, event.id);
  assert.equal(claimed?.handling.status, 'running');

  await queue.complete(event.id);

  const completed = await queue.find(event.id);
  assert.equal(completed, undefined);
  assert.deepEqual((await queue.list()).map((item) => item.id), []);
});

test('wake queue keeps a deferred item unclaimable until notBefore elapses', async () => {
  const queue = new WakeQueueService(
    'scout',
    new WakeQueueStore('scout', memoryWakeQueueStore()),
    { recordInboxItem: async () => undefined },
  );
  const event = makeSlackEvent({
    channelId: 'D-user',
    eventId: 'evt-deferred',
    teamId: 'T-demo',
    text: 'rate limited once',
    ts: '1770000010.000001',
    userId: 'U1',
  });
  assert.equal((await queue.enqueue(event)).queued, true);
  const claimed = await queue.takeNextRunnable({ isWorkerAlive: () => true, workerId: 'worker-1' });
  assert.equal(claimed?.id, event.id);

  const resumeAt = new Date('2026-08-25T06:10:00.000Z');
  await queue.requeueDeferred(event.id, { deferrals: 1, notBefore: resumeAt.toISOString() });
  const deferred = await queue.find(event.id);
  assert.equal(deferred?.handling.status, 'queued');
  assert.equal(deferred?.handling.notBefore, resumeAt.toISOString());
  assert.equal(deferred?.handling.deferrals, 1);
  assert.equal(deferred?.handling.workerId, undefined);

  const early = await queue.takeNextRunnable({
    isWorkerAlive: () => true,
    now: new Date(resumeAt.getTime() - 1_000),
    workerId: 'worker-1',
  });
  assert.equal(early, undefined);

  const due = await queue.takeNextRunnable({
    isWorkerAlive: () => true,
    now: resumeAt,
    workerId: 'worker-1',
  });
  assert.equal(due?.id, event.id);
  assert.equal(due?.handling.status, 'running');
  assert.equal(due?.handling.deferrals, 1, 'deferral count survives the next claim');

  // A plain requeue (e.g. restart drain) clears the deferral gate.
  await queue.requeue(event.id, { resumeReason: 'runtime_restart' });
  assert.equal((await queue.find(event.id))?.handling.notBefore, undefined);
});

test('wake queue does not hand a deferred item to an active run as a follow-up before notBefore', async () => {
  const queue = new WakeQueueService(
    'scout',
    new WakeQueueStore('scout', memoryWakeQueueStore()),
    { recordInboxItem: async () => undefined },
  );
  const active = makeSlackEvent({
    channelId: 'D-user',
    eventId: 'evt-active',
    teamId: 'T-demo',
    text: 'running now',
    ts: '1770000010.000001',
    userId: 'U1',
  });
  const parked = makeSlackEvent({
    channelId: 'D-user',
    eventId: 'evt-parked',
    teamId: 'T-demo',
    text: 'rate limited earlier',
    ts: '1770000011.000001',
    userId: 'U1',
  });
  await queue.enqueue(active);
  await queue.enqueue(parked);
  const claimed = await queue.takeNextRunnable({ isWorkerAlive: () => true, workerId: 'worker-1' });
  assert.equal(claimed?.id, active.id);
  await queue.requeueDeferred(parked.id, {
    deferrals: 1,
    notBefore: new Date(Date.now() + 60 * 60_000).toISOString(),
  });

  const early = await queue.takeFollowupBatch({ activeItemId: active.id, limit: 5, workerId: 'worker-1' });
  assert.deepEqual(early.map((item) => item.id), []);

  await queue.requeueDeferred(parked.id, {
    deferrals: 1,
    notBefore: new Date(Date.now() - 1_000).toISOString(),
  });
  const due = await queue.takeFollowupBatch({ activeItemId: active.id, limit: 5, workerId: 'worker-1' });
  assert.deepEqual(due.map((item) => item.id), [parked.id]);
});

test('wake queue retains completed memory coherence ids for per-day dedupe', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-memory-wake-dedupe-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      const queue = new WakeQueueService('iris');
      const first = makeMemoryCoherenceItem({
        agentId: 'iris',
        localDate: '2026-07-04',
        receivedAt: '2026-07-05T03:51:43.000Z',
        scheduledSlotAt: '2026-07-04T22:05:00.000Z',
        scheduledSlotLabel: '06:05 agent-local',
      });

      const firstDecision = await queue.enqueue(first);
      assert.equal(firstDecision.queued, true);

      const claimed = await queue.takeNextRunnable({ isWorkerAlive: () => true, workerId: 'iris:worker-1' });
      assert.equal(claimed?.id, first.id);
      await queue.complete(first.id);

      assert.equal(await queue.find(first.id), undefined);
      assert.deepEqual((await queue.list()).map((item) => item.id), []);
      assert.equal(await messageServiceForAgent('iris').hasInboxItem(first.id), false);
      assert.equal(await queue.hasSeen(first.id), true);

      const second = makeMemoryCoherenceItem({
        agentId: 'iris',
        localDate: '2026-07-04',
        receivedAt: '2026-07-05T04:06:13.000Z',
        scheduledSlotAt: '2026-07-04T22:05:00.000Z',
        scheduledSlotLabel: '06:05 agent-local',
      });

      const secondDecision = await queue.enqueue(second);
      assert.equal(secondDecision.duplicate, true);
      assert.equal(secondDecision.queued, false);
      assert.equal(secondDecision.item.id, first.id);
      assert.deepEqual((await queue.list()).map((item) => item.id), []);
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('wake queue settled ids dedupe re-delivery for every kind without the message ledger', async () => {
  const queue = new WakeQueueService(
    'scout',
    new WakeQueueStore('scout', memoryWakeQueueStore()),
    { recordInboxItem: async () => undefined },
  );
  const event = makeSlackEvent({
    channelId: 'C-product',
    eventId: 'slack:T-demo:C-product:1770000020.000001',
    teamId: 'T-demo',
    text: 'settle then redeliver',
    ts: '1770000020.000001',
    userId: 'U1',
  });

  assert.equal((await queue.enqueue(event)).queued, true);
  const claimed = await queue.takeNextRunnable({ isWorkerAlive: () => true, workerId: 'w1' });
  assert.equal(claimed?.id, event.id);
  await queue.complete(event.id);

  assert.equal(await queue.find(event.id), undefined);
  assert.equal(await queue.hasSeen(event.id), true);

  const redelivered = await queue.enqueue(event);
  assert.equal(redelivered.duplicate, true);
  assert.equal(redelivered.queued, false);
  assert.deepEqual((await queue.list()).map((item) => item.id), []);
});

test('wake queue claims one item for only one racing worker', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-wake-racing-claim-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      const queue = new WakeQueueService('scout');
      const event = makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-racing-claim',
        teamId: 'T-demo',
        text: 'claim me once',
        ts: '1770000025.000001',
        userId: 'U1',
      });

      assert.equal((await queue.enqueue(event)).queued, true);

      const claimed = await Promise.all([
        queue.takeNextRunnable({ isWorkerAlive: () => true, workerId: 'worker-1' }),
        queue.takeNextRunnable({ isWorkerAlive: () => true, workerId: 'worker-2' }),
      ]);

      assert.equal(claimed.filter((item) => item?.id === event.id).length, 1);
      const stored = await queue.find(event.id);
      assert.equal(stored?.handling.status, 'running');
      assert.ok(['worker-1', 'worker-2'].includes(stored?.handling.workerId ?? ''));
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('wake queue claims and marks a follow-up snapshot as one batch', async () => {
  const active = makeSlackEvent({
    channelId: 'D-user',
    eventId: 'evt-batch-active',
    handling: {
      createdAt: '2026-07-28T00:00:00.000Z',
      queuedAt: '2026-07-28T00:00:00.000Z',
      startedAt: '2026-07-28T00:00:01.000Z',
      status: 'running',
      updatedAt: '2026-07-28T00:00:01.000Z',
      workerId: 'worker-1',
    },
    teamId: 'T-demo',
    text: 'active',
    ts: '1770000010.000001',
    userId: 'U1',
  });
  const first = makeSlackEvent({
    channelId: 'C-one',
    eventId: 'evt-batch-one',
    teamId: 'T-demo',
    text: 'one',
    timestamp: '2026-07-28T00:00:02.000Z',
    ts: '1770000011.000001',
    userId: 'U2',
  });
  const second = makeSlackEvent({
    channelId: 'C-two',
    eventId: 'evt-batch-two',
    teamId: 'T-demo',
    text: 'two',
    timestamp: '2026-07-28T00:00:03.000Z',
    ts: '1770000012.000001',
    userId: 'U3',
  });
  const queue = new WakeQueueService(
    'scout',
    new WakeQueueStore('scout', memoryWakeQueueStore({
      [active.id]: active,
      [first.id]: first,
      [second.id]: second,
    })),
    { recordInboxItem: async () => undefined },
  );

  const batches = await Promise.all([
    queue.takeFollowupBatch({ activeItemId: active.id, limit: 16, workerId: 'worker-1' }),
    queue.takeFollowupBatch({ activeItemId: active.id, limit: 16, workerId: 'worker-1' }),
  ]);
  assert.deepEqual(batches.map((batch) => batch.map((item) => item.id)).sort((a, b) => a.length - b.length), [
    [],
    [first.id, second.id],
  ]);

  const secondClaimed = await queue.find(second.id);
  assert.ok(secondClaimed);
  await queue.replaceItem({
    ...secondClaimed,
    handling: { ...secondClaimed.handling, workerId: 'worker-2' },
  });
  await assert.rejects(
    queue.markAppendedBatch({
      itemIds: [first.id, second.id],
      parentItemId: active.id,
      workerId: 'worker-1',
    }),
    /batch changed before append commit/,
  );
  assert.equal((await queue.find(first.id))?.handling.appendedToItemId, undefined);
  assert.equal((await queue.find(second.id))?.handling.appendedToItemId, undefined);
  await queue.replaceItem(secondClaimed);

  const marked = await queue.markAppendedBatch({
    itemIds: [first.id, second.id],
    parentItemId: active.id,
    workerId: 'worker-1',
  });
  assert.deepEqual(marked.map((item) => item.id), [first.id, second.id]);
  assert.equal((await queue.find(first.id))?.handling.appendedToItemId, active.id);
  assert.equal((await queue.find(second.id))?.handling.appendedToItemId, active.id);
});

test('wake queue idle poll leaves the queue file mtime unchanged', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-wake-idle-poll-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      const queue = new WakeQueueService('scout');
      const event = makeSlackEvent({
        channelId: 'D-user',
        eventId: 'evt-idle-poll-settled',
        teamId: 'T-demo',
        text: 'settle before idle poll',
        ts: '1770000026.000001',
        userId: 'U1',
      });

      assert.equal((await queue.enqueue(event)).queued, true);
      const claimed = await queue.takeNextRunnable({ isWorkerAlive: () => true, workerId: 'worker-1' });
      assert.equal(claimed?.id, event.id);
      await queue.complete(event.id);

      const queueFile = join(stateDir, 'agents', 'scout', 'wake-queue.json');
      const before = await stat(queueFile);

      const idle = await queue.takeNextRunnable({ isWorkerAlive: () => true, workerId: 'worker-2' });

      const after = await stat(queueFile);
      assert.equal(idle, undefined);
      assert.equal(after.mtimeMs, before.mtimeMs);
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('wake queue migrates v1 files including retained memory coherence markers', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-wake-v1-migration-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      const active = makeSlackEvent({
        channelId: 'C-product',
        eventId: 'slack:T-demo:C-product:1770000030.000001',
        teamId: 'T-demo',
        text: 'still queued',
        ts: '1770000030.000001',
        userId: 'U1',
      });
      const retained = makeMemoryCoherenceItem({
        agentId: 'iris',
        localDate: '2026-07-04',
        receivedAt: '2026-07-05T03:51:43.000Z',
        scheduledSlotAt: '2026-07-04T22:05:00.000Z',
      });
      const v1File = {
        [active.id]: active,
        [retained.id]: {
          ...retained,
          handling: {
            ...retained.handling,
            completedAt: '2026-07-05T03:55:00.000Z',
            status: 'completed',
            updatedAt: '2026-07-05T03:55:00.000Z',
          },
        },
      };
      const queueFile = join(stateDir, 'agents', 'iris', 'wake-queue.json');
      await mkdir(join(stateDir, 'agents', 'iris'), { recursive: true });
      await writeFile(queueFile, JSON.stringify(v1File), 'utf8');

      const queue = new WakeQueueService('iris');
      assert.deepEqual((await queue.list()).map((item) => item.id), [active.id]);
      assert.equal(await queue.hasSeen(retained.id), true);

      const again = await queue.enqueue(makeMemoryCoherenceItem({
        agentId: 'iris',
        localDate: '2026-07-04',
        receivedAt: '2026-07-05T04:06:13.000Z',
        scheduledSlotAt: '2026-07-04T22:05:00.000Z',
      }));
      assert.equal(again.duplicate, true);
      assert.equal(again.queued, false);
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('a queue item this version cannot read waits aside while the rest of the queue runs', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-wake-unreadable-'));
  try {
    await withAnimaHome(stateDir, async () => {
      const message = (id: string, text: string) => makeSlackEvent({
        channelId: 'D-user', eventId: id, teamId: 'T-demo', text, ts: '1770000040.000001', userId: 'U1',
      });
      const known = message('evt-known', 'a message this version can read');
      const newer = { ...message('evt-newer', 'from a newer Anima'), kind: 'kind_from_a_newer_version' };
      const queueFile = join(stateDir, 'agents', 'iris', 'wake-queue.json');
      await mkdir(join(stateDir, 'agents', 'iris'), { recursive: true });
      await writeFile(queueFile, JSON.stringify({ items: { [newer.id]: newer, [known.id]: known }, seen: {} }), 'utf8');

      const queue = new WakeQueueService('iris');
      assert.deepEqual((await queue.list()).map((item) => item.id), [known.id]);
      assert.equal(await queue.hasSeen(newer.id), true);
      assert.equal((await queue.enqueue(message(newer.id, 'a second copy'))).queued, false);

      assert.equal(warn.mock.callCount(), 0, 'an anima command that reads the queue says nothing');

      const claimed = await queue.takeNextRunnable({ isWorkerAlive: () => true, workerId: 'worker-1' });
      assert.equal(claimed?.id, known.id);
      await assert.rejects(queue.requeueDeferred(known.id, { deferrals: 1, notBefore: 5 as unknown as string }), /notBefore/);
      assert.equal((await queue.list())[0]?.handling.status, 'running', 'a bad row of our own is refused, not set aside');
      await queue.complete(known.id);
      assert.equal(await queue.takeNextRunnable({ isWorkerAlive: () => true, workerId: 'worker-1' }), undefined);
      assert.equal(warn.mock.callCount(), 1);
      assert.match(String(warn.mock.calls[0]?.arguments[0]), /can't read queue item evt-newer \(kind kind_from_a_newer_version\)/);

      const saved = JSON.parse(await readFile(queueFile, 'utf8')) as Record<string, Record<string, unknown>>;
      assert.deepEqual(saved['items'], {});
      assert.deepEqual(saved['unreadable'], { [newer.id]: newer });

      // The same row once the kind is known, as after an upgrade.
      const readable = message(newer.id, 'from a newer Anima');
      await writeFile(queueFile, JSON.stringify({ ...saved, unreadable: { [newer.id]: readable } }), 'utf8');
      const upgraded = await queue.takeNextRunnable({ isWorkerAlive: () => true, workerId: 'worker-2' });
      assert.equal(upgraded?.id, newer.id);
      assert.equal(JSON.parse(await readFile(queueFile, 'utf8')).unreadable, undefined);
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('wake queue withdraws items whose id is only known to the legacy message ledger', async () => {
  const queue = new WakeQueueService(
    'scout',
    new WakeQueueStore('scout', memoryWakeQueueStore()),
    { recordInboxItem: async () => ({ inserted: false }) },
  );
  const event = makeSlackEvent({
    channelId: 'C-product',
    eventId: 'slack:T-demo:C-product:1770000040.000001',
    teamId: 'T-demo',
    text: 'settled before seen markers existed',
    ts: '1770000040.000001',
    userId: 'U1',
  });

  const decision = await queue.enqueue(event);
  assert.equal(decision.duplicate, true);
  assert.equal(decision.queued, false);
  assert.deepEqual((await queue.list()).map((item) => item.id), []);
  assert.equal(await queue.hasSeen(event.id), true);
});

test('ingest dedupe reads only the ledger window that enqueue dedupes against', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-ingest-dedupe-window-'));
  try {
    await withAnimaHome(stateDir, async () => {
      const event = (ts: string) => makeSlackEvent({
        channelId: 'C-product', eventId: `slack:T-demo:C-product:${ts}`, teamId: 'T-demo', text: 'hello', ts, userId: 'U1',
      });
      const ancient = event('900000000.000001');
      const old = event('1000000000.000001');
      const recent = event('1770000000.000001');
      // The newest 10,000 rows are the live segment, oldest of them the recent
      // item's row. The old and ancient items' rows are past them, in an archive.
      const root = join(agentsDir(), 'scout');
      await mkdir(join(root, 'messages.archive'), { recursive: true });
      await writeFile(join(root, 'messages.archive', '0000000000001-messages-000.jsonl'), [ancient, old].map((item) => `${JSON.stringify({ messageId: `msg_inbox:${item.id}` })}\n`).join(''));
      const filler = Array.from({ length: 9_999 }, (_, index) => JSON.stringify({ messageId: `filler-${index}` }));
      await writeFile(join(root, 'messages.jsonl'), `${[JSON.stringify({ messageId: `msg_inbox:${recent.id}` }), ...filler].join('\n')}\n`);

      const queue = new WakeQueueService('scout');
      const flags: boolean[] = [];
      const queued: boolean[] = [];
      // The recent item first: it records no row, so the window stays put.
      for (const item of [recent, old]) {
        await runIngestPipeline({
          agentId: 'scout',
          decide: async ({ duplicate }) => {
            flags.push(duplicate);
            return { reason: 'channel_follow', shouldStartRuntime: true };
          },
          enrich: async () => item,
          itemId: item.id,
          onAfterEnqueue: ({ result }) => queued.push(result.queued),
          queue,
          surfaceLog: () => ({}),
        });
      }
      // The flag matches what enqueue then decides.
      assert.deepEqual(flags, [true, false]);
      assert.deepEqual(queued, [false, true]);
      // The exact lookup still reads the whole ledger.
      assert.equal(await queue.hasSeen(ancient.id), true);
      assert.equal(await queue.hasSeenRecently(ancient.id), false);
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('wake queue prunes seen markers past the retention window', async () => {
  const queue = new WakeQueueService(
    'scout',
    new WakeQueueStore('scout', memoryWakeQueueStore({}, {
      'slack:T-demo:C-old:1000000000.000001': { kind: 'slack', settledAt: '2000-01-01T00:00:00.000Z' },
    })),
    { recordInboxItem: async () => undefined },
  );

  assert.equal(await queue.hasSeen('slack:T-demo:C-old:1000000000.000001'), true);

  const fresh = makeSlackEvent({
    channelId: 'C-product',
    eventId: 'slack:T-demo:C-product:1770000050.000001',
    teamId: 'T-demo',
    text: 'a write triggers pruning',
    ts: '1770000050.000001',
    userId: 'U1',
  });
  assert.equal((await queue.enqueue(fresh)).queued, true);

  assert.equal(await queue.hasSeen('slack:T-demo:C-old:1000000000.000001'), false);
});

test('wake queue enqueue does not fail when message ledger write fails', async () => {
  const warnings: string[] = [];
  const queue = new WakeQueueService(
    'scout',
    new WakeQueueStore('scout', memoryWakeQueueStore()),
    { recordInboxItem: async () => { throw new Error('ledger down'); } },
    { warn: (message) => warnings.push(message) },
  );
  const event = makeSlackEvent({
    channelId: 'D-user',
    eventId: 'evt-ledger-failure',
    teamId: 'T-demo',
    text: 'queued even when ledger is down',
    ts: '1770000011.000001',
    userId: 'U1',
  });

  const decision = await queue.enqueue(event);

  assert.equal(decision.queued, true);
  assert.deepEqual((await queue.list()).map((item) => item.id), [event.id]);
  assert.match(warnings[0] ?? '', /ledger down/);
});

test('wake queue recovery leaves fresh live-worker running items alone', async () => {
  const event = makeSlackEvent({
    channelId: 'D-user',
    eventId: 'evt-fresh-live-worker',
    handling: {
      createdAt: '2026-06-05T12:00:00.000Z',
      queuedAt: '2026-06-05T12:00:00.000Z',
      startedAt: '2026-06-05T12:05:00.000Z',
      status: 'running',
      updatedAt: '2026-06-05T12:05:00.000Z',
      workerId: 'scout:current:12345',
    },
    teamId: 'T-demo',
    text: 'fresh running work',
    ts: '1780661100.000001',
    userId: 'U1',
  });
  const queue = new WakeQueueService(
    'scout',
    new WakeQueueStore('scout', memoryWakeQueueStore({ [event.id]: event })),
    { recordInboxItem: async () => undefined },
  );

  const claimed = await queue.takeNextRunnable({
    currentWorkerId: 'scout:current:12345',
    isWorkerAlive: () => true,
    now: new Date('2026-06-05T12:10:00.000Z'),
    staleRunningMs: 30 * 60 * 1000,
    workerId: 'scout:current:12345',
  });

  assert.equal(claimed, undefined);
  assert.equal((await queue.find(event.id))?.handling.status, 'running');
});

test('wake queue recovery requeues live items from a previous worker generation in the same process', async () => {
  const event = makeSlackEvent({
    channelId: 'D-user',
    eventId: 'evt-replaced-worker-generation',
    handling: {
      createdAt: '2026-06-05T12:00:00.000Z',
      queuedAt: '2026-06-05T12:00:00.000Z',
      startedAt: '2026-06-05T12:05:00.000Z',
      status: 'running',
      updatedAt: '2026-06-05T12:05:00.000Z',
      workerId: 'scout:old-worker:12345',
    },
    teamId: 'T-demo',
    text: 'fresh running work owned by a replaced worker',
    ts: '1780661101.000001',
    userId: 'U1',
  });
  const queue = new WakeQueueService(
    'scout',
    new WakeQueueStore('scout', memoryWakeQueueStore({ [event.id]: event })),
    { recordInboxItem: async () => undefined },
  );

  const claimed = await queue.takeNextRunnable({
    currentWorkerId: 'scout:new-worker:12345',
    isWorkerAlive: () => true,
    now: new Date('2026-06-05T12:10:00.000Z'),
    staleRunningMs: 30 * 60 * 1000,
    workerId: 'scout:new-worker:12345',
  });

  assert.equal(claimed?.id, event.id);
  assert.equal(claimed?.handling.status, 'running');
  assert.equal(claimed?.handling.workerId, 'scout:new-worker:12345');
  assert.equal(claimed?.handling.resumeReason, 'runtime_restart');
  assert.equal(claimed?.handling.interruptions, 1);
});

test('wake queue recovery leaves fresh live-worker items from another process alone', async () => {
  const event = makeSlackEvent({
    channelId: 'D-user',
    eventId: 'evt-other-live-worker-process',
    handling: {
      createdAt: '2026-06-05T12:00:00.000Z',
      queuedAt: '2026-06-05T12:00:00.000Z',
      startedAt: '2026-06-05T12:05:00.000Z',
      status: 'running',
      updatedAt: '2026-06-05T12:05:00.000Z',
      workerId: 'scout:other-worker:12345',
    },
    teamId: 'T-demo',
    text: 'fresh running work owned by another live process',
    ts: '1780661102.000001',
    userId: 'U1',
  });
  const queue = new WakeQueueService(
    'scout',
    new WakeQueueStore('scout', memoryWakeQueueStore({ [event.id]: event })),
    { recordInboxItem: async () => undefined },
  );

  const claimed = await queue.takeNextRunnable({
    currentWorkerId: 'scout:new-worker:67890',
    isWorkerAlive: () => true,
    now: new Date('2026-06-05T12:10:00.000Z'),
    staleRunningMs: 30 * 60 * 1000,
    workerId: 'scout:new-worker:67890',
  });

  assert.equal(claimed, undefined);
  assert.equal((await queue.find(event.id))?.handling.status, 'running');
});

test('wake queue recovery requeues stale live-worker running items', async () => {
  const event = makeSlackEvent({
    channelId: 'D-user',
    eventId: 'evt-stale-live-worker',
    handling: {
      createdAt: '2026-06-05T10:00:00.000Z',
      queuedAt: '2026-06-05T10:00:00.000Z',
      startedAt: '2026-06-05T10:05:00.000Z',
      status: 'running',
      updatedAt: '2026-06-05T10:05:00.000Z',
      workerId: 'scout:12345',
    },
    teamId: 'T-demo',
    text: 'stale running work',
    ts: '1780653900.000001',
    userId: 'U1',
  });
  const queue = new WakeQueueService(
    'scout',
    new WakeQueueStore('scout', memoryWakeQueueStore({ [event.id]: event })),
    { recordInboxItem: async () => undefined },
  );

  const claimed = await queue.takeNextRunnable({
    isWorkerAlive: () => true,
    now: new Date('2026-06-05T10:40:00.000Z'),
    staleRunningMs: 30 * 60 * 1000,
    workerId: 'scout:new-worker',
  });

  assert.equal(claimed?.id, event.id);
  assert.equal(claimed?.handling.status, 'running');
  assert.equal(claimed?.handling.workerId, 'scout:new-worker');
});

test('wake queue completion racing with enqueue does not resurrect running state', async () => {
  const first = makeSlackEvent({
    channelId: 'C-product',
    eventId: 'evt-active',
    handling: {
      createdAt: '2026-06-03T20:21:00.000Z',
      queuedAt: '2026-06-03T20:21:00.000Z',
      startedAt: '2026-06-03T20:21:23.913Z',
      status: 'running',
      updatedAt: '2026-06-03T20:21:23.913Z',
      workerId: 'pedro:62674',
    },
    teamId: 'T-demo',
    text: 'hot channel work',
    ts: '1780517479.126499',
    userId: 'U1',
  });
  const second = makeSlackEvent({
    channelId: 'C-product',
    eventId: 'evt-followup',
    teamId: 'T-demo',
    text: 'queued behind completed work',
    ts: '1780517480.126499',
    userId: 'U2',
  });
  const queue = new WakeQueueService(
    'pedro',
    new WakeQueueStore('pedro', memoryWakeQueueStore({ [first.id]: first })),
    { recordInboxItem: async () => undefined },
  );

  await Promise.all([
    queue.complete(first.id),
    queue.enqueue(second),
  ]);

  assert.equal(await queue.find(first.id), undefined);

  const queued = await queue.find(second.id);
  assert.equal(queued?.handling.status, 'queued');
  const next = await queue.takeNextRunnable({ isWorkerAlive: () => true, workerId: 'pedro:next' });
  assert.equal(next?.id, second.id);
  assert.equal(next?.handling.status, 'running');
});

test('wake queue only exposes active items from injected persistence', async () => {
  const oldSettled = makeSlackEvent({
    channelId: 'D-user',
    eventId: 'evt-old-settled',
    handling: {
      completedAt: '2000-01-01T00:00:00.000Z',
      createdAt: '2000-01-01T00:00:00.000Z',
      queuedAt: '2000-01-01T00:00:00.000Z',
      status: 'completed',
      updatedAt: '2000-01-01T00:00:00.000Z',
    },
    teamId: 'T-demo',
    text: 'old completed message',
    ts: '946684800.000001',
    userId: 'U1',
  });
  const oldQueued = makeSlackEvent({
    channelId: 'D-user',
    eventId: 'evt-old-queued',
    handling: {
      createdAt: '2000-01-01T00:00:00.000Z',
      queuedAt: '2000-01-01T00:00:00.000Z',
      status: 'queued',
      updatedAt: '2000-01-01T00:00:00.000Z',
    },
    teamId: 'T-demo',
    text: 'old queued message',
    ts: '946684801.000001',
    userId: 'U1',
  });
  const queue = new WakeQueueService(
    'scout',
    new WakeQueueStore('scout', memoryWakeQueueStore({
      [oldSettled.id]: oldSettled,
      [oldQueued.id]: oldQueued,
    })),
    { recordInboxItem: async () => undefined },
  );
  const event = makeSlackEvent({
    channelId: 'D-user',
    eventId: 'evt-new',
    teamId: 'T-demo',
    text: 'new message',
    ts: '1770000012.000001',
    userId: 'U1',
  });

  await queue.enqueue(event);
  assert.deepEqual((await queue.list()).map((item) => item.id), [oldQueued.id, event.id]);
});

test('a follow-up a run has read comes back once at most, unless it is the last or its session is gone', async () => {
  const running = (id: string, handling: Partial<InboxItem['handling']>, linear?: object): InboxItem => {
    const event = makeSlackEvent({
      channelId: 'D-user',
      eventId: `evt-${id}`,
      handling: {
        appendedAt: '2026-06-05T12:00:00.000Z',
        appendedToItemId: 'the-run',
        createdAt: '2026-06-05T12:00:00.000Z',
        startedAt: '2026-06-05T12:00:00.000Z',
        status: 'running',
        updatedAt: '2026-06-05T12:00:00.000Z',
        workerId: 'scout:gone:12345',
        ...handling,
      },
      teamId: 'T-demo',
      text: id,
      ts: '1780661100.000001',
      userId: 'U1',
    });
    return { ...event, id, ...linear } as InboxItem;
  };
  const followups = [
    running('unread', {}),
    running('long ago', { readAt: '2026-06-05T12:00:00.000Z' }),
    running('linear long ago', { readAt: '2026-06-05T12:00:00.000Z' }, {
      kind: 'linear', installationId: randomUUID(), organizationId: randomUUID(), sessionId: randomUUID(),
    }),
    running('recent', { readAt: '2026-06-05T12:50:00.000Z' }),
    running('recent, given again before', { readAt: '2026-06-05T12:50:00.000Z', readBefore: true }),
    running('last, given again before', { readAt: '2026-06-05T13:00:00.000Z', readBefore: true }),
  ];
  const lead = running('the-run', { appendedToItemId: undefined });
  const open = () => {
    const store = memoryWakeQueueStore(Object.fromEntries([lead, ...followups].map((item) => [item.id, item])));
    return new WakeQueueService('scout', new WakeQueueStore('scout', store), { recordInboxItem: async () => undefined });
  };
  const claim = async (queue: WakeQueueService) => {
    const settled: string[] = [];
    await queue.takeNextRunnable({
      isWorkerAlive: () => false,
      onReadSettled: (items) => settled.push(...items.map((item) => item.id)),
      workerId: 'scout:next:12345',
    });
    const left = (await queue.list()).filter((item) => item.id !== lead.id);
    return {
      again: left.filter((item) => item.handling.readBefore).map((item) => item.id).sort(),
      left: left.map((item) => item.id).sort(),
      readAt: left.filter((item) => item.handling.readAt).length,
      settled: settled.sort(),
    };
  };
  const expected = {
    again: ['last, given again before', 'recent'],
    left: ['last, given again before', 'linear long ago', 'recent', 'unread'],
    readAt: 0,
    settled: ['long ago', 'recent, given again before'],
  };

  const crashed = open();
  assert.deepEqual(await claim(crashed), expected);

  const failed = open();
  await failed.fail(lead.id);
  await failed.requeueAppendedTo(lead.id);
  assert.deepEqual(await claim(failed), expected);

  const sessionLost = open();
  await sessionLost.requeueAppendedTo(lead.id, { sessionLost: true });
  assert.equal((await claim(sessionLost)).left.length, followups.length);
});

test('a running item is marked as read once', async () => {
  const event = makeSlackEvent({
    channelId: 'D-user', eventId: 'evt-read', teamId: 'T-demo', text: 'hello', ts: '1780661100.000001', userId: 'U1',
  });
  const queue = new WakeQueueService(
    'scout',
    new WakeQueueStore('scout', memoryWakeQueueStore({ [event.id]: event })),
    { recordInboxItem: async () => undefined },
  );
  await queue.markRead([event.id, 'not in the queue']);
  assert.equal((await queue.find(event.id))?.handling.readAt, undefined);
  await queue.takeNextRunnable({ isWorkerAlive: () => true, workerId: 'scout:current:12345' });
  await queue.markRead([event.id]);
  const readAt = (await queue.find(event.id))?.handling.readAt;
  assert.ok(readAt);
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  await queue.markRead([event.id]);
  assert.equal((await queue.find(event.id))?.handling.readAt, readAt);
});
