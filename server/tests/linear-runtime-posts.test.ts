import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { withTempAnimaHome } from './helpers/harness.js';
import { created, install, prompted, seedLinear, sessionId } from './helpers/linear.js';
import { activityServiceForAgent } from '../activities/activity.service.js';
import { messageServiceForAgent } from '../messages/message.service.js';
import { WakeQueueService } from '../inbox/wake-queue.service.js';
import { composeChannelList, foldConversations } from '../web/agent-channels.js';
import type { LinearReceipt } from '../storage/schema/linear.store.js';
import type { AgentMessageRecord } from '../../shared/messages.js';
import type { LinearInboxItem } from '../../shared/inbox.js';

// What the Channels session view reads: the session's ledger rows, oldest first.
async function sessionRows(session = sessionId): Promise<AgentMessageRecord[]> {
  const page = await messageServiceForAgent('scout').list({ threadTs: session, limit: 100 });
  return [...page.entries].reverse();
}

function runtimeRows(rows: AgentMessageRecord[]) {
  return rows.filter((row) => row.postedBy === 'runtime').map((row) => `${row.linearKind}:${row.text}`);
}

async function firstItem() { return (await new WakeQueueService('scout').list())[0]! as LinearInboxItem; }

const ageAll = (store: Awaited<ReturnType<typeof seedLinear>>['store']) => store.update((f) => ({ ...f,
  receipts: Object.fromEntries(Object.entries(f.receipts).map(([id, r]) => [id, { ...r,
    lastActivityAt: new Date(Date.now() - 11 * 60_000).toISOString(), lastStatusAttemptAt: undefined }])) }));

test('the acknowledgement and status updates are recorded as runtime posts in the session', async () => withTempAnimaHome(async (home) => {
  const { service, store, fake } = await seedLinear(home);
  await service.receive(created(), install);
  await service.tick();
  const item = await firstItem();
  await ageAll(store); await service.tick();
  const queue = new WakeQueueService('scout');
  await queue.takeNextRunnable({ workerId: 'worker', isWorkerAlive: () => true });
  await service.markStarted(item, item.id);
  await ageAll(store); await service.tick();
  assert.deepEqual(fake.posts.map((p) => p.content.body), ['Received by Anima.', 'This request is queued.', 'Executing this request.']);

  const rows = await sessionRows();
  assert.deepEqual(runtimeRows(rows), ['thought:Received by Anima.', 'thought:This request is queued.', 'thought:Executing this request.']);
  const ack = rows.find((row) => row.text === 'Received by Anima.')!;
  assert.equal(ack.direction, 'out');
  assert.equal(ack.platform, 'linear');
  assert.equal(ack.threadTs, sessionId);
  // The ledger row comes from an audited effect, like the agent's own replies.
  const audit = (await activityServiceForAgent('scout').listActivityFeed({ limit: 50 })).events
    .filter((a) => a.payload?.postedBy === 'runtime');
  assert.equal(audit.length, 3);
  assert.ok(audit.every((a) => a.type === 'external.effect.completed' && a.payload?.effect === 'linear.activity.create'));
  assert.doesNotMatch(JSON.stringify(audit), /sentinel/, 'No credential reaches the record');
}));

test('a Stop notice and a run failure notice are recorded and drive the session state', async () => withTempAnimaHome(async (home) => {
  const { service } = await seedLinear(home);
  await service.receive(created(), install);
  await service.receive(prompted(sessionId, true), install);

  const failing = randomUUID();
  await service.receive(created(failing), install);
  const item = (await new WakeQueueService('scout').list()).find((i) => i.kind === 'linear' && i.sessionId === failing)!;
  await service.markStarted(item, item.id);
  await service.finishRun(item.id, 'The model run failed. Some actions may already have run; inspect progress before sending a new prompt.');

  assert.deepEqual(runtimeRows(await sessionRows()), ['error:Stopped the pending request. Check any earlier actions before continuing.']);
  const failed = await sessionRows(failing);
  assert.deepEqual(runtimeRows(failed), ['error:The model run failed. Some actions may already have run; inspect progress before sending a new prompt.']);

  const now = Date.now() + 60 * 60_000;
  const list = composeChannelList({ subscriptions: [], conversations: foldConversations(failed), now });
  assert.equal(list.channels[0]?.platform === 'linear' && list.channels[0].state, 'error');
}));

test('the agent\'s own reply is not recorded again as a runtime post', async () => withTempAnimaHome(async (home) => {
  const { service } = await seedLinear(home);
  await service.receive(created(), install);
  const item = await firstItem();
  await service.markStarted(item, item.id);
  await service.respond(sessionId, 'response', 'Done', item.id);
  assert.deepEqual(runtimeRows(await sessionRows()), []);
}));

function pendingReceipt(over: Partial<LinearReceipt> & Pick<LinearReceipt, 'kind' | 'state'>): LinearReceipt {
  return { sessionId, receivedAt: new Date().toISOString(), acknowledgement: 'pending', acknowledgementId: randomUUID(),
    issueId: 'issue-uuid', issueKey: 'SYN-7', issueTitle: 'Synthetic issue', issueUrl: 'https://linear.app/synthetic/issue/SYN-7', ...over };
}

test('the comment-thread and self-delegation acknowledgements are recorded with the issue', async () => withTempAnimaHome(async (home) => {
  const { service, store } = await seedLinear(home);
  const selfSession = randomUUID();
  await store.update((file) => ({ ...file, receipts: {
    comment: pendingReceipt({ kind: 'comment', state: 'linked' }),
    self: pendingReceipt({ kind: 'request', state: 'awaiting', sessionId: selfSession, selfDelegated: true, itemId: 'self-item', runItemId: 'self-item' }),
  } }));
  await service.tick();

  const comment = (await sessionRows()).filter((row) => row.postedBy === 'runtime');
  assert.equal(comment.length, 1);
  assert.match(comment[0]!.text, /^Received by Anima\. This request was already delivered through the original comment thread\./);
  assert.equal(comment[0]!.issueKey, 'SYN-7');
  assert.equal(comment[0]!.permalink, 'https://linear.app/synthetic/issue/SYN-7');
  assert.equal(comment[0]!.channelId, 'issue-uuid');

  const self = (await sessionRows(selfSession)).filter((row) => row.postedBy === 'runtime');
  assert.deepEqual(self.map((row) => row.linearKind), ['response']);
  assert.match(self[0]!.text, /This agent delegated the issue to itself, so this session ends here/);
}));

test('a history read for the agent leaves the runtime\'s posts out', async () => withTempAnimaHome(async (home) => {
  const { service, store } = await seedLinear(home);
  await service.receive(created(), install);
  await service.tick();
  const item = await firstItem();
  await ageAll(store); await service.tick();
  await service.markStarted(item, item.id);
  await ageAll(store); await service.tick();
  assert.equal(runtimeRows(await sessionRows()).length, 3, 'The session view still has them');

  const messages = messageServiceForAgent('scout');
  const all = await messages.list({ limit: 100 });
  const own = await messages.list({ limit: 100, excludeRuntimePosts: true });
  assert.equal(own.entries.length, all.entries.length - 3);
  assert.ok(own.entries.every((row) => row.postedBy !== 'runtime'));
  assert.deepEqual((await messages.list({ limit: 100, direction: 'out', excludeRuntimePosts: true })).entries, []);
  const queued = (await messages.search({ keywords: ['queued'], limit: 100 })).entries;
  assert.ok(queued.length > 0 && queued.every((row) => row.postedBy === 'runtime'));
  assert.deepEqual((await messages.search({ keywords: ['queued'], limit: 100, excludeRuntimePosts: true })).entries, []);

  // A page of one skips the runtime's rows instead of returning a short or empty page.
  const first = await messages.list({ limit: 1, excludeRuntimePosts: true });
  assert.equal(first.entries.length, 1);
  assert.equal(first.entries[0]!.direction, 'in');
  assert.equal(first.nextCursor, null);
}));
