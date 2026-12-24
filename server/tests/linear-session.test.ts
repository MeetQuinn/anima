import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { withTempAnimaHome } from './helpers/harness.js';
import { created, install, seedLinear, sessionId, prompted, FakeLinear } from './helpers/linear.js';
import { WakeQueueService } from '../inbox/wake-queue.service.js';
import { runtimeContextForItemId } from '../runtime/context.js';
import { buildCodeAgentDeliveryPrompt } from '../runtime/delivery-prompt.js';
import { LinearSessionService } from '../linear/session.service.js';
import { LinearIdentityService } from '../linear/identity.service.js';
import { LinearClient } from '../linear/client.js';
import type { LinearStore } from '../storage/schema/linear.store.js';
import type { LinearInboxItem } from '../../shared/inbox.js';
import { isOpenRequest } from '../linear/receipt-state.js';
import type { LinearReceipt } from '../storage/schema/linear.store.js';

async function firstItem() { return (await new WakeQueueService('scout').list())[0]! as LinearInboxItem; }

async function settledRequest(service: LinearSessionService, session = sessionId) {
  await service.receive(created(session), install);
  const queue = new WakeQueueService('scout');
  const item = (await queue.list()).find((i) => i.kind === 'linear' && i.sessionId === session)!;
  await service.markStarted(item, item.id);
  await queue.complete(item.id); await service.markSettled(item);
  return item;
}

for (const failure of ['401', '400', '500', 'network', 'invalid-json', 'partial'] as const) {
  test(`Linear response preserves explicit retry only after a confirmed rejection: ${failure}`, async () => withTempAnimaHome(async (home) => {
    const fake = new FakeLinear(), fetch = fake.fetch;
    let attempts = 0;
    const setup = await seedLinear(home, fake);
    // The client captured fake.fetch during construction; replace that instance
    // before constructing the service that sends the tested request.
    const { store } = setup;
    fake.fetch = async (url, init) => {
      const query = String(url).endsWith('/graphql') ? JSON.parse(String(init?.body)).query as string : '';
      if (query.includes('agentActivityCreate')) {
        attempts++;
        if (attempts === 1) {
          // A separate process has refreshed while the old request is in flight.
          assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${install.accessToken}`);
          await store.update((file) => ({ ...file, installation: { ...file.installation!, expiresAt: 0 } }));
          await setup.identity.credentials();
          if (failure === '401' || failure === '400' || failure === '500') return new Response('{}', { status: Number(failure) });
          if (failure === 'network') throw new Error('synthetic response lost');
          if (failure === 'invalid-json') return new Response('{');
          const accepted = await fetch(url, init);
          return new Response(JSON.stringify({ ...await accepted.json(), errors: [{ message: 'synthetic partial result' }] }));
        }
        assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer new-access-sentinel');
      }
      return fetch(url, init);
    };
    const identity = new LinearIdentityService('scout', new LinearClient(fake.fetch), store);
    const service = new LinearSessionService(identity);
    const item = await settledRequest(service);
    const send = (target: LinearSessionService) => target.respond(sessionId, 'response', 'Done after refresh', item.id);
    await assert.rejects(send(service));
    assert.equal(attempts, 1, 'The failing call must never retry the write automatically');
    assert.equal((await store.read()).installation!.revoked, false);
    const recovered = new LinearSessionService(identity);
    if (failure === '401') {
      assert.deepEqual((await store.read()).operations, {});
      await send(recovered);
      await send(recovered);
      assert.equal(attempts, 2, 'One explicit retry succeeds; an accepted duplicate is not resent');
    } else {
      assert.equal(Object.values((await store.read()).operations)[0]?.state, 'unknown');
      if (failure === 'partial') await send(recovered);
      else await assert.rejects(send(recovered), /unknown/);
      assert.equal(attempts, 1, 'An ambiguous write must be reconciled, never blindly retried');
    }
    const accepted = failure === '401' || failure === 'partial';
    assert.equal(fake.posts.length, accepted ? 1 : 0);
    assert.equal((await store.read()).receipts[item.id]!.state === 'answered', accepted);
  }));
}

for (const replacement of [false, true]) {
  test(`a rejected Linear write preserves identity isolation: replacement=${replacement}`, async () => withTempAnimaHome(async (home) => {
    const fake = new FakeLinear(), fetch = fake.fetch;
    const { store, agentStore } = await seedLinear(home, fake);
    let before: Awaited<ReturnType<typeof store.read>> | undefined;
    let writes = 0;
    fake.fetch = async (url, init) => {
      if (String(url).endsWith('/graphql') && String(init?.body).includes('agentActivityCreate')) {
        writes++;
        if (replacement) {
          await store.update((file) => ({ ...file, installation: { ...file.installation!, id: randomUUID() },
            operations: Object.fromEntries(Object.entries(file.operations).map(([key, op]) => [key, { ...op, id: randomUUID() }])) }));
          before = await store.read();
        }
        return new Response('{}', { status: 401 });
      }
      return fetch(url, init);
    };
    const identity = new LinearIdentityService('scout', new LinearClient(fake.fetch), store);
    const service = new LinearSessionService(identity);
    const item = await settledRequest(service);
    await assert.rejects(service.respond(sessionId, 'response', 'Done', item.id), /request was unauthorized/);
    assert.equal(writes, 1);
    if (replacement) assert.deepEqual(await store.read(), before, 'A late failure cannot erase the new installation or its intent');
    else {
      assert.equal((await store.read()).installation!.revoked, true);
      assert.equal((await agentStore.read()).linear!.connected, false);
      assert.deepEqual((await store.read()).operations, {});
      await assert.rejects(service.respond(sessionId, 'response', 'Done', item.id), /disabled or disconnected/);
      assert.equal(writes, 1);
    }
  }));
}

test('a failed rejection cleanup leaves the Linear send intent blocking unsafe replay', async (t) => withTempAnimaHome(async (home) => {
  const fake = new FakeLinear(), fetch = fake.fetch;
  const { store } = await seedLinear(home, fake);
  let writes = 0;
  fake.fetch = async (url, init) => {
    if (String(url).endsWith('/graphql') && String(init?.body).includes('agentActivityCreate')) {
      writes++;
      await store.update((file) => ({ ...file, installation: { ...file.installation!, accessToken: 'rotated-sentinel' } }));
      return new Response('{}', { status: 401 });
    }
    return fetch(url, init);
  };
  const identity = new LinearIdentityService('scout', new LinearClient(fake.fetch), store);
  const service = new LinearSessionService(identity);
  const item = await settledRequest(service);
  const update = store.update.bind(store);
  const mock = t.mock.method(store, 'update', (change: Parameters<typeof update>[0]) => update(async (file) => {
    const next = await change(file);
    if (Object.keys(file.operations).length && !Object.keys(next.operations).length) throw new Error('synthetic disk failed');
    return next;
  }));
  await assert.rejects(service.respond(sessionId, 'response', 'Done', item.id), /synthetic disk failed/);
  mock.mock.restore();
  assert.equal(Object.values((await store.read()).operations)[0]!.state, 'sending');
  await assert.rejects(new LinearSessionService(identity).respond(sessionId, 'response', 'Done', item.id), /unknown/);
  assert.equal(writes, 1);
}));


test('created and consecutive prompts share the primary session, carry only new text and do not expose credentials', async () => withTempAnimaHome(async (home) => {
  const { service, fake, store } = await seedLinear(home);
  await service.receive(created(), install); await service.tick();
  const first = await firstItem(); await service.markStarted(first, first.id);
  const a = await runtimeContextForItemId(first.id, { agentId: 'scout', stateDir: home });
  const followup = prompted(); await service.receive(followup, install);
  const items = await new WakeQueueService('scout').list(); const second = items[1]! as LinearInboxItem;
  await service.markStarted(second, first.id);
  const b = await runtimeContextForItemId(second.id, { agentId: 'scout', stateDir: home });
  assert.equal(a.session.createdAt, b.session.createdAt);
  const prompt = buildCodeAgentDeliveryPrompt(second); assert.match(prompt, /Only this new prompt/); assert.doesNotMatch(prompt, /Synthetic request body/);
  assert.doesNotMatch(JSON.stringify([a.session, prompt]), /access-sentinel|refresh-sentinel|signing-secret/);
  const result = await service.respond(sessionId, 'elicitation', 'Which version?', first.id);
  const repeat = await service.respond(sessionId, 'elicitation', 'Which version?', first.id); assert.equal(repeat.activityId, result.activityId);
  assert.equal(fake.posts.filter((p) => p.content.type === 'elicitation').length, 1);
  assert.ok(Object.values((await store.read()).receipts).filter((r) => r.itemId).every((r) => r.state === 'answered'));
  await assert.rejects(service.respond(randomUUID(), 'response', 'Wrong session', first.id));
}));

test('unknown accepted activity is reconciled before a newer prompt; an absent receipt never authorizes resend', async () => withTempAnimaHome(async (home) => {
  const { service, fake, identity } = await seedLinear(home);
  await service.receive(created(), install); const first = await firstItem(); await service.markStarted(first, first.id);
  fake.loseResponse = true; await assert.rejects(service.respond(sessionId, 'response', 'Done', first.id));
  assert.equal(fake.posts.length, 1);
  fake.loseResponse = false;
  const recovered = new LinearSessionService(identity);
  assert.equal((await recovered.respond(sessionId, 'response', 'Done', first.id)).activityId, fake.posts[0]!.id);
  assert.equal(fake.posts.length, 1);
  await recovered.receive(prompted(), install); const next = (await new WakeQueueService('scout').list())[1]!;
  await recovered.markStarted(next, 'new-run');
  fake.failMutation = true; await assert.rejects(recovered.respond(sessionId, 'response', 'Next', 'new-run'));
  fake.failMutation = false;
  await recovered.receive(prompted(), install);
  const before = fake.calls.length;
  await assert.rejects(recovered.respond(sessionId, 'response', 'Changed content', 'new-run'), /unknown/);
  assert.equal(fake.posts.length, 1);
  assert.ok(fake.calls.slice(before).every((c) => !c.query.startsWith('mutation')));
}));

test('accepted activity survives local bookkeeping failure without a second send', async (t) => withTempAnimaHome(async (home) => {
  const { service, fake, store } = await seedLinear(home); await service.receive(created(), install);
  const first = await firstItem(); await service.markStarted(first, first.id);
  const update = store.update.bind(store);
  const mock = t.mock.method(store, 'update', async (op: Parameters<LinearStore['update']>[0]) => {
    if (fake.posts.length) throw new Error('synthetic-bookkeeping-secret');
    return update(op);
  });
  const result = await service.respond(sessionId, 'response', 'Accepted', first.id);
  assert.equal(result.bookkeeping, 'degraded'); assert.equal(fake.posts.length, 1);
  mock.mock.restore();
  const next = await service.respond(sessionId, 'response', 'Accepted', first.id);
  assert.equal(next.activityId, result.activityId); assert.equal(fake.posts.length, 1);
}));

test('heartbeat is truthful and stops on reply; a deferred wake stays active', async () => withTempAnimaHome(async (home) => {
  const { service, store, fake } = await seedLinear(home); await service.receive(created(), install); await service.tick();
  const first = await firstItem();
  const stale = async () => store.update((f) => ({ ...f, receipts: Object.fromEntries(Object.entries(f.receipts).map(([id, r]) => [id, { ...r, lastActivityAt: new Date(Date.now() - 11 * 60_000).toISOString(), lastStatusAttemptAt: undefined }])) }));
  await stale(); await service.tick(); assert.equal(fake.posts.at(-1)!.content.body, 'This request is queued.');
  const queue = new WakeQueueService('scout'); await queue.takeNextRunnable({ workerId: 'worker', isWorkerAlive: () => true }); await service.markStarted(first, first.id);
  await stale(); await service.tick(); assert.equal(fake.posts.at(-1)!.content.body, 'Executing this request.');
  await queue.requeue(first.id); await service.markSettled(first); assert.equal((await store.read()).receipts[first.id]!.state, 'running');
  await service.respond(sessionId, 'response', 'Done', first.id); const count = fake.posts.length;
  await stale(); await service.tick(); assert.equal(fake.posts.length, count);
}));

test('a session created after its Stop gets one pending-request notice, not the background one', async () => withTempAnimaHome(async (home) => {
  const { service, fake, store } = await seedLinear(home);
  await service.receive(prompted(sessionId, true), install);
  assert.equal(fake.posts.length, 0, 'Nothing to confirm before the session request arrives');
  await service.receive(created(), install);
  assert.deepEqual(fake.posts.map((p) => p.content.body), ['Stopped the pending request. Check any earlier actions before continuing.']);
  assert.equal((await new WakeQueueService('scout').list()).length, 0);
  await service.tick(); assert.equal(fake.posts.length, 1);
  assert.deepEqual(Object.values((await store.read()).receipts).map((r) => `${r.kind}:${r.state}`).sort(), ['request:stopped', 'stop:confirmed']);
}));

test('stop settles only its queued session and blocks a stopped input before execution', async () => withTempAnimaHome(async (home) => {
  const { service, fake, store } = await seedLinear(home); await service.receive(created(), install); const first = await firstItem();
  const otherSession = randomUUID(); await service.receive(created(otherSession), install);
  const stop = prompted(sessionId, true);
  if (stop.type === 'AgentSessionEvent') stop.agentActivity!.content = undefined;
  await service.receive(stop, install);
  const queue = new WakeQueueService('scout'); assert.equal(await queue.find(first.id), undefined);
  assert.equal((await queue.list()).length, 1); assert.equal((await queue.list())[0]!.kind, 'linear');
  assert.equal(fake.posts.filter((p) => p.content.type === 'error').length, 1);
  assert.equal(fake.posts[0]!.agentSessionId, sessionId);
  await assert.rejects(service.assertRunnable(first));
  assert.ok(Object.values((await store.read()).receipts).filter((r) => r.sessionId === otherSession).every((r) => r.state === 'received'));
  await service.receive(prompted(), install); assert.equal((await queue.list()).length, 2);
}));

test('shared run stop targets the root and reports interruption after actual abort; unrelated queued work remains', async () => withTempAnimaHome(async (home) => {
  const { service, fake } = await seedLinear(home); await service.receive(created(), install); const root = await firstItem();
  const queue = new WakeQueueService('scout'); await queue.takeNextRunnable({ workerId: 'worker', isWorkerAlive: () => true }); await service.markStarted(root, root.id);
  const other = randomUUID(); await service.receive(created(other), install); const second = (await queue.list())[1]!;
  await service.markStarted(second, root.id);
  await service.receive(prompted(other, true), install);
  assert.ok((await queue.find(root.id))!.handling.stopRequestedAt); assert.equal(fake.posts.length, 0);
  await service.finishRun(root.id, 'This shared run was interrupted.');
  assert.equal(fake.posts.filter((p) => p.content.type === 'error').length, 2);
  assert.ok(fake.posts.every((p) => p.content.body === 'This shared run was interrupted.'));
}));

for (const human of [true, false]) for (const state of ['backlog', 'unstarted', 'triage', 'started', 'completed', 'canceled']) {
  test(`starting a run leaves issue status to the agent: human=${human}, state=${state}`, async () => withTempAnimaHome(async (home) => {
    const { service, fake, store } = await seedLinear(home), event = created();
    event.agentSession.issueId = randomUUID();
    if (!human) { event.agentSession.creatorId = null; delete event.agentSession.creator; }
    fake.issueState = state;
    await service.receive(event, install);
    const item = await firstItem(), before = fake.calls.length;
    await service.markStarted(item, item.id);
    assert.equal((await store.read()).receipts[item.id]!.state, 'running', 'Request lifecycle still tracks the run');
    assert.equal(fake.issueState, state);
    assert.deepEqual(fake.calls.slice(before), [], 'Starting a run must neither read nor mutate Linear issue status');
  }));
}


test('accepted append ownership and heartbeat survive a slow notification store', async () => withTempAnimaHome(async (home) => {
  const { service, fake, store } = await seedLinear(home);
  await service.receive(created(), install);
  const root = await firstItem(); const queue = new WakeQueueService('scout');
  await queue.takeNextRunnable({ workerId: 'worker', isWorkerAlive: () => true });
  await service.markStarted(root, root.id);
  await service.respond(sessionId, 'response', 'Root finished its request', root.id);
  await service.receive(prompted(), install);
  const child = (await queue.list())[1]!;
  await queue.takeFollowupBatch({ activeItemId: root.id, limit: 1, workerId: 'worker' });
  await queue.markAppendedBatch({ itemIds: [child.id], parentItemId: root.id, workerId: 'worker' });
  assert.equal((await store.read()).receipts[child.id]!.runItemId, undefined);
  await store.update((f) => ({ ...f, receipts: { ...f.receipts, [child.id]: { ...f.receipts[child.id]!, acknowledgement: 'accepted', receivedAt: new Date(Date.now() - 11 * 60_000).toISOString() } } }));
  await service.tick(); assert.equal(fake.posts.at(-1)!.content.body, 'Executing this request.');
  await service.respond(sessionId, 'response', 'Accepted followup', root.id);
  assert.equal((await store.read()).receipts[child.id]!.state, 'answered');
}));

test('Stop reaches the run a waiting follow-up was claimed for', async () => withTempAnimaHome(async (home) => {
  const { service, fake, store } = await seedLinear(home);
  await service.receive(created(), install);
  const root = await firstItem(); const queue = new WakeQueueService('scout');
  await queue.takeNextRunnable({ workerId: 'worker', isWorkerAlive: () => true });
  await service.markStarted(root, root.id);
  const other = randomUUID(); await service.receive(created(other), install);
  const waiting = (await queue.list())[1]!;
  await queue.takeFollowupBatch({ activeItemId: root.id, limit: 1, workerId: 'worker' });
  const state = async () => (await store.read()).receipts[waiting.id]!.state;
  await assert.rejects(service.respond(other, 'response', 'About the first request', root.id));
  assert.equal(await state(), 'received', 'a run cannot answer a message it has not taken');

  await service.receive(prompted(other, true), install);
  assert.ok((await queue.find(root.id))!.handling.stopRequestedAt, 'the run is asked to stop');
  assert.equal((await queue.find(waiting.id))!.handling.stopRequestedAt, undefined, 'the waiting follow-up is not a run');
  // The run never took it, so its end does not close this session: Stop does.
  const closed = () => fake.posts.filter((p) => p.agentSessionId === other && p.content.type === 'error').length;
  assert.equal(closed(), 1);
  assert.equal(await state(), 'stopped');
  await queue.requeueBatch([waiting.id]);
  await service.finishRun(root.id, 'This run was interrupted.');
  assert.equal(closed(), 1, 'the end of the run adds no second notice');
  await assert.rejects(service.assertRunnable(waiting as never));
}));

test('failed final notice cannot republish settled run inputs; a newer prompt stays independent', async () => withTempAnimaHome(async (home) => {
  const { service, fake, store } = await seedLinear(home); await service.receive(created(), install);
  const root = await firstItem(); await service.markStarted(root, root.id);
  await new WakeQueueService('scout').fail(root.id);
  fake.failMutation = true; await assert.rejects(service.finishRun(root.id, 'Failed'));
  assert.equal((await store.read()).receipts[root.id]!.state, 'awaiting', 'An unsent failure notice leaves the request answerable');
  assert.equal((await store.read()).receipts[root.id]!.item, undefined);
  await service.tick(); assert.equal((await new WakeQueueService('scout').list()).length, 0);
  await assert.rejects(service.assertRunnable(root));
  await service.receive(prompted(), install);
  assert.equal((await new WakeQueueService('scout').list()).length, 1);
  assert.ok(Object.values((await store.read()).receipts).some((r) => r.state === 'received' && r.item));
}));


test('the status tick locks only sessions with pending work', async (t) => withTempAnimaHome(async (home) => {
  const { service } = await seedLinear(home);
  await service.receive(created(), install); const first = await firstItem(); await service.markStarted(first, first.id);
  await service.respond(sessionId, 'response', 'Done', first.id);
  const pending = randomUUID(); await service.receive(created(pending), install);
  await service.tick();
  const lock = t.mock.method(service as unknown as { sessionLock(id: string, op: () => Promise<unknown>): Promise<unknown> }, 'sessionLock');
  await service.tick();
  assert.deepEqual(lock.mock.calls.map((call) => call.arguments[0]), [pending]);
}));

test('receipts saved with the earlier flags load into explicit states and finish their Stop', async () => withTempAnimaHome(async (home) => {
  const { service, store, fake } = await seedLinear(home);
  const stopped = randomUUID();
  const legacy = (extra: object, session = randomUUID()) => ({ sessionId: session, receivedAt: new Date().toISOString(),
    acknowledgement: 'accepted', acknowledgementId: randomUUID(), ...extra });
  const receipts = {
    received: legacy({ itemId: 'a' }),
    running: legacy({ itemId: 'b', runItemId: 'run' }),
    awaiting: legacy({ itemId: 'c', runItemId: 'run', settled: true }),
    answered: legacy({ itemId: 'd', settled: true, answered: true }),
    stopping: legacy({ itemId: 'e', stopped: true }, stopped),
    stopped: legacy({ itemId: 'f', stopped: true, answered: true }),
    linked: legacy({ commentItemId: 'g' }),
    linkedStopped: legacy({ commentItemId: 'h', stopped: true }),
    stopReceived: legacy({ stopped: true, stopSignal: true }, stopped),
    stopApplied: legacy({ stopped: true, stopSignal: true, settled: true }),
    stopConfirmed: legacy({ stopped: true, stopSignal: true, answered: true, settled: true }),
  };
  await store.update((file) => ({ ...file, receipts: receipts as unknown as typeof file.receipts }));
  const states = () => store.read().then((file) => Object.fromEntries(Object.entries(file.receipts).map(([key, r]) => [key, `${r.kind}:${r.state}`])));
  assert.deepEqual(await states(), {
    received: 'request:received', running: 'request:running', awaiting: 'request:awaiting', answered: 'request:answered',
    stopping: 'request:stopping', stopped: 'request:stopped', linked: 'comment:linked', linkedStopped: 'comment:stopped',
    stopReceived: 'stop:received', stopApplied: 'stop:applied', stopConfirmed: 'stop:confirmed',
  });
  assert.ok(Object.values((await store.read()).receipts).every((r) => !['stopped', 'stopSignal', 'settled', 'answered'].some((flag) => flag in r)));
  // A Stop still unprocessed under the earlier flags is finished by the next tick, once.
  await service.tick(); await service.tick();
  assert.deepEqual(fake.posts.map((p) => [p.agentSessionId, p.content.type]), [[stopped, 'error']]);
  const after = await states();
  assert.equal(after.stopping, 'request:stopped'); assert.equal(after.stopReceived, 'stop:confirmed');
}));

test('a run ending never reopens a request it already answered or that was stopped', async () => withTempAnimaHome(async (home) => {
  const { service, fake, store } = await seedLinear(home);
  const queue = new WakeQueueService('scout');
  await service.receive(created(), install); const answered = await firstItem(); await service.markStarted(answered, answered.id);
  await service.respond(sessionId, 'response', 'Done', answered.id);
  await queue.complete(answered.id); await service.markSettled(answered);
  assert.equal((await store.read()).receipts[answered.id]!.state, 'answered');
  // Stop reaches a running request; the run then fails and its notice confirms the Stop.
  const other = randomUUID(); await service.receive(created(other), install);
  const stopped = (await queue.list()).find((i) => i.kind === 'linear' && i.sessionId === other) as LinearInboxItem;
  await queue.takeNextRunnable({ workerId: 'worker', isWorkerAlive: () => true }); await service.markStarted(stopped, stopped.id);
  await service.receive(prompted(other, true), install);
  assert.equal((await store.read()).receipts[stopped.id]!.state, 'stopping');
  await service.finishRun(stopped.id, 'This run was interrupted.');
  assert.equal((await store.read()).receipts[stopped.id]!.state, 'stopped');
  assert.deepEqual(fake.posts.filter((p) => p.content.type === 'error').map((p) => p.agentSessionId), [other]);
}));

test('a Stop waiting on its run is recorded as applied and the tick does not process it again', async (t) => withTempAnimaHome(async (home) => {
  const { service, fake, store } = await seedLinear(home);
  await service.receive(created(), install); const item = await firstItem();
  await new WakeQueueService('scout').takeNextRunnable({ workerId: 'worker', isWorkerAlive: () => true }); await service.markStarted(item, item.id);
  await service.receive(prompted(sessionId, true), install);
  assert.equal(fake.posts.filter((p) => p.content.type === 'error').length, 0, 'The run reports the Stop when it ends');
  assert.deepEqual(Object.values((await store.read()).receipts).map((r) => `${r.kind}:${r.state}`).sort(), ['request:stopping', 'stop:applied']);
  const stop = t.mock.method(service, 'stop');
  await service.tick();
  assert.equal(stop.mock.callCount(), 0);
}));

test('the tick republishes a request only until its run starts', async (t) => withTempAnimaHome(async (home) => {
  const { service } = await seedLinear(home);
  await service.receive(created(), install); const item = await firstItem();
  const enqueue = t.mock.method(WakeQueueService.prototype, 'enqueue');
  await service.tick();
  assert.equal(enqueue.mock.callCount(), 1, 'A received request is republished in case its first enqueue was lost');
  await new WakeQueueService('scout').takeNextRunnable({ workerId: 'worker', isWorkerAlive: () => true }); await service.markStarted(item, item.id);
  const before = enqueue.mock.callCount();
  await service.tick();
  assert.equal(enqueue.mock.callCount(), before);
}));

test('a webhook drops receipts finished over 30 days ago and the operations of their sessions', async () => withTempAnimaHome(async (home) => {
  const { service, store } = await seedLinear(home);
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60_000).toISOString();
  const receipt = (session: string, receivedAt: string, state: LinearReceipt['state'], extra: object = {}) => ({ kind: 'request' as const, state,
    sessionId: session, receivedAt, acknowledgement: 'accepted' as const, acknowledgementId: randomUUID(), itemId: randomUUID(), ...extra });
  const operation = (session: string) => ({ id: randomUUID(), sessionId: session, kind: 'activity' as const, state: 'accepted' as const, itemIds: [], contentHash: randomUUID() });
  const [expired, recent, active, unfinished, stopped] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await store.update((file) => ({ ...file,
    receipts: {
      expired: receipt(expired, daysAgo(31), 'answered'),
      recent: receipt(recent, daysAgo(29), 'awaiting'),
      active: receipt(active, daysAgo(40), 'answered', { lastActivityAt: daysAgo(1) }),
      unfinished: receipt(unfinished, daysAgo(40), 'awaiting'),
      stopped: receipt(stopped, daysAgo(31), 'stopping'),
    },
    operations: { expired: operation(expired), recent: operation(recent), stopped: operation(stopped) },
  }));
  await service.receive(created(), install);
  const file = await store.read();
  assert.deepEqual(Object.keys(file.receipts).filter((key) => !key.startsWith('linear:')).sort(), ['active', 'recent', 'unfinished']);
  assert.equal(Object.keys(file.receipts).filter((key) => key.startsWith('linear:')).length, 1);
  assert.deepEqual(Object.keys(file.operations), ['recent']);
}));

test('progress reconciliation keeps requests open; later turns can answer only delivered inputs', async () => withTempAnimaHome(async (home) => {
  const { service, fake, store, identity } = await seedLinear(home);
  await service.receive(created(), install); const first = await firstItem();
  await assert.rejects(service.respond(sessionId, 'response', 'Not yet', 'later-run'), /No request in this Linear session has reached you/);
  await service.markStarted(first, first.id);
  fake.loseResponse = true; await assert.rejects(service.respond(sessionId, 'thought', 'Started', first.id));
  fake.loseResponse = false;
  const recovered = new LinearSessionService(identity);
  await recovered.respond(sessionId, 'thought', 'Started', first.id);
  assert.equal(fake.posts.length, 1); assert.equal((await store.read()).receipts[first.id]!.state, 'running');
  await assert.rejects(recovered.respond(sessionId, 'response', 'Not this running turn', 'later-run'), /belongs to another run/);
  await new WakeQueueService('scout').complete(first.id); await recovered.markSettled(first);
  // A delivered but unanswered background request must survive receipt pruning.
  await store.update((f) => ({ ...f, receipts: { ...f.receipts, [first.id]: { ...f.receipts[first.id]!,
    receivedAt: new Date(Date.now() - 40 * 86400_000).toISOString(), lastActivityAt: undefined } } }));
  await recovered.receive(created(randomUUID()), install);
  assert.ok((await store.read()).receipts[first.id]);
  await recovered.respond(sessionId, 'response', 'Finished', 'later-run');
  await recovered.respond(sessionId, 'response', 'Finished', 'later-run');
  await assert.rejects(recovered.respond(sessionId, 'response', 'Extra result', 'later-run'), /session is closed/);
  assert.deepEqual(fake.posts.map((p) => p.content.type), ['thought', 'response']);
  assert.equal((await store.read()).receipts[first.id]!.state, 'answered');
}));

test('progress and questions can follow the agent\'s question until the person answers; the result waits for them', async () => withTempAnimaHome(async (home) => {
  const { service, fake, store, identity } = await seedLinear(home);
  const first = await settledRequest(service);
  await service.respond(sessionId, 'elicitation', 'Which version?', first.id);
  assert.equal((await store.read()).receipts[first.id]!.state, 'answered');
  const progress = await service.respond(sessionId, 'thought', 'Checking the logs meanwhile', 'later-run');
  const repeat = await service.respond(sessionId, 'thought', 'Checking the logs meanwhile', 'another-run');
  assert.equal(repeat.activityId, progress.activityId, 'The same post after the same request is a retry');
  fake.loseResponse = true;
  await assert.rejects(service.respond(sessionId, 'thought', 'Found the error', 'later-run'));
  fake.loseResponse = false;
  await new LinearSessionService(identity).respond(sessionId, 'thought', 'Found the error', 'later-run');
  await service.respond(sessionId, 'elicitation', 'Still need the version to finish.', 'later-run');
  for (const kind of ['response', 'error'] as const) {
    await assert.rejects(service.respond(sessionId, kind, 'Done', 'later-run'), /still waiting for the person's answer.*--kind thought/);
  }
  assert.deepEqual(fake.posts.map((p) => p.content.type), ['elicitation', 'thought', 'thought', 'elicitation']);
  assert.ok(Object.values((await store.read()).receipts).every((r) => r.state === 'answered'), 'Posts without a request change no receipt');

  await service.receive(prompted(), install);
  const answer = (await new WakeQueueService('scout').list()).find((i) => i.id !== first.id)!;
  await service.respond(sessionId, 'thought', 'Checking the logs meanwhile', 'later-run');
  assert.equal(fake.posts.length, 5, 'After a new prompt the same words are a new post');
  await service.markStarted(answer, answer.id);
  await service.respond(sessionId, 'response', 'Fixed in 1.2', answer.id);
  await assert.rejects(service.respond(sessionId, 'thought', 'One more thing', 'later-run'), /session is closed.*reply --to issue:/);
  await assert.rejects(service.respond(sessionId, 'elicitation', 'Anything else?', 'later-run'), /session is closed/);
  assert.deepEqual(fake.posts.map((p) => p.content.type), ['elicitation', 'thought', 'thought', 'elicitation', 'thought', 'response']);
}));

test('a Stop after the agent\'s question blocks further progress', async () => withTempAnimaHome(async (home) => {
  const { service, fake } = await seedLinear(home);
  const first = await settledRequest(service);
  await service.respond(sessionId, 'elicitation', 'Which version?', first.id);
  await service.receive(prompted(sessionId, true), install);
  await assert.rejects(service.respond(sessionId, 'thought', 'Still working', 'later-run'), /was stopped/);
  await assert.rejects(service.respond(sessionId, 'thought', 'Still working', first.id), /was stopped/);
  assert.deepEqual(fake.posts.map((p) => p.content.type), ['elicitation']);
}));

test('legacy activity operations without a kind still count as terminal replies', async () => withTempAnimaHome(async (home) => {
  const { service, fake, store } = await seedLinear(home);
  await service.receive(created(), install); const first = await firstItem(); await service.markStarted(first, first.id);
  await new WakeQueueService('scout').complete(first.id); await service.markSettled(first);
  fake.loseResponse = true;
  await assert.rejects(service.respond(sessionId, 'response', 'Legacy accepted', first.id));
  fake.loseResponse = false;
  await store.update((f) => ({ ...f, operations: Object.fromEntries(Object.entries(f.operations).map(([key, op]) => {
    const legacy = { ...op }; delete legacy.activityKind; return [key, legacy];
  })) }));
  await service.respond(sessionId, 'response', 'Legacy accepted', first.id);
  assert.equal(fake.posts.length, 1); assert.equal((await store.read()).receipts[first.id]!.state, 'answered');
}));

test('a new prompt in a quiet unanswered session clears the count until that request also ends unanswered', async () => withTempAnimaHome(async (home) => {
  const { service, identity, store, fake } = await seedLinear(home);
  await settledRequest(service);
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const age = async (minutes: number) => store.update((f) => ({ ...f, receipts: Object.fromEntries(Object.entries(f.receipts).map(([id, r]) => [id,
    { ...r, acknowledgement: 'accepted' as const, receivedAt: ago(minutes), lastActivityAt: ago(minutes) }])) }));
  await age(31);
  assert.equal((await identity.status()).unansweredSessions, 1);
  await service.receive(prompted(), install);
  await service.tick();
  assert.deepEqual(fake.posts.map((p) => p.content.body), ['Received by Anima.']);
  assert.equal((await identity.status()).unansweredSessions, undefined, 'The new prompt and its receipt are fresh session activity');
  // Even after 30 quiet minutes, a request that is still queued has not ended.
  await age(45);
  assert.equal((await identity.status()).unansweredSessions, undefined);
  const queue = new WakeQueueService('scout');
  const item = (await queue.list()).find((i) => i.kind === 'linear')!;
  await service.markStarted(item, item.id); await queue.complete(item.id); await service.markSettled(item);
  assert.equal((await identity.status()).unansweredSessions, 1);
  // A crash notice answers only its own request, but it is still fresh activity in the session.
  await service.receive(prompted(), install);
  const crashed = (await queue.list()).find((i) => i.kind === 'linear')!;
  await service.markStarted(crashed, crashed.id);
  await service.finishRun(crashed.id, 'The model run failed.');
  assert.equal((await store.read()).receipts[crashed.id]!.state, 'failed');
  assert.equal(Object.values((await store.read()).receipts).filter(isOpenRequest).length, 2);
  assert.equal((await identity.status()).unansweredSessions, undefined, 'The error is recent session activity');
  await age(31);
  assert.equal((await identity.status()).unansweredSessions, 1);
}));

test('a run that ends unanswered gets no runtime notice; the dashboard counts it after 30 quiet minutes', async (t) => withTempAnimaHome(async (home) => {
  const { service, identity, store, fake } = await seedLinear(home);
  const first = await settledRequest(service);
  const other = randomUUID(); await settledRequest(service, other);
  await store.update((f) => ({ ...f, receipts: Object.fromEntries(Object.entries(f.receipts).map(([id, r]) => [id, { ...r, acknowledgement: 'accepted' }])) }));
  const lock = t.mock.method(service as unknown as { sessionLock(id: string, op: () => Promise<unknown>): Promise<unknown> }, 'sessionLock');
  const age = async (minutes: number) => store.update((f) => ({ ...f, receipts: Object.fromEntries(Object.entries(f.receipts).map(([id, r]) => [id,
    { ...r, receivedAt: new Date(Date.now() - minutes * 60_000).toISOString(), lastActivityAt: undefined, lastStatusAttemptAt: undefined }])) }));
  await age(11);
  for (let tick = 0; tick < 3; tick++) await service.tick();
  assert.equal(fake.posts.length, 0, 'No heartbeat or missing-response error once the run ended');
  assert.equal(lock.mock.callCount(), 0, 'Ended requests take no session lock');
  assert.equal((await identity.status()).unansweredSessions, undefined, 'Not quiet for 30 minutes yet');
  await age(31);
  assert.equal((await identity.status()).unansweredSessions, 2);
  assert.equal((await store.read()).receipts[first.id]!.state, 'awaiting');
  // A request that is still queued or running is not one that ended without a reply.
  const third = randomUUID(); await service.receive(created(third), install);
  await store.update((f) => ({ ...f, receipts: Object.fromEntries(Object.entries(f.receipts).map(([id, r]) => [id,
    r.sessionId === third ? { ...r, receivedAt: new Date(Date.now() - 31 * 60_000).toISOString() } : r])) }));
  assert.equal((await identity.status()).unansweredSessions, 2);
  // Progress keeps a session fresh; a reply or a Stop resolves it.
  await service.respond(sessionId, 'thought', 'Still checking', 'later-run');
  assert.equal((await identity.status()).unansweredSessions, 1);
  // A Stop resolves the session even when its notice cannot be sent.
  fake.failMutation = true;
  await service.receive(prompted(other, true), install).catch(() => {});
  fake.failMutation = false;
  assert.equal(Object.values((await store.read()).receipts).find((r) => r.sessionId === other && r.kind === 'request')!.state, 'stopping');
  assert.equal((await identity.status()).unansweredSessions, undefined);
  await age(31);
  assert.equal((await identity.status()).unansweredSessions, 1, 'Without further activity the session is counted again');
  await service.respond(sessionId, 'response', 'Finished', 'later-run');
  assert.equal((await identity.status()).unansweredSessions, undefined);
  assert.deepEqual(fake.posts.map((p) => p.content.type), ['thought', 'response']);
}));
