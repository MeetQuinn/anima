import assert from 'node:assert/strict';
import test from 'node:test';

import type {
  AgentRuntime,
  AgentRuntimeFollowupInput,
  AgentRuntimeInput,
  AgentRuntimeResult,
} from '../providers/contract.js';
import { AgentRuntimeWorker } from '../runtime/runtime-worker.js';
import { TEAM_ACTIVE_RUN_LIMIT, TeamRunLimiter } from '../runtime/team-run-limiter.js';
import { ServerSettingsService } from '../settings/settings.service.js';
import { ServerConfigStore } from '../storage/schema/server.store.js';
import { makeSlackEvent } from './helpers/slack.js';
import { sleep, waitFor, withTempAnimaHome } from './helpers/harness.js';
import {
  ControlledRuntime,
  FollowupRuntime,
  enqueueInbox,
  queueFor,
  silentLogger,
  waitForInboxItemAppendedTo,
} from './helpers/runtime-worker.js';

test('team run limit defaults to ten active provider runs', () => {
  assert.equal(TEAM_ACTIVE_RUN_LIMIT, 10);
});

test('server config controls the runtime-wide active provider run limit', async () => {
  await withTempAnimaHome(async (stateDir) => {
    const store = new ServerConfigStore(stateDir);
    const settings = new ServerSettingsService(store);

    assert.equal(await settings.getMaxConcurrentAgentRuns(), 10);
    await store.write({ runtime: { maxConcurrentAgentRuns: 9 } });
    assert.equal(await settings.getMaxConcurrentAgentRuns(), 9);
    await store.write({ runtime: { maxConcurrentAgentRuns: 5 } });
    assert.equal(await settings.getMaxConcurrentAgentRuns(), 5);
    await store.write({ runtime: { maxConcurrentAgentRuns: 100 } });
    assert.equal(await settings.getMaxConcurrentAgentRuns(), 100);

    await assert.rejects(
      store.write({ runtime: { maxConcurrentAgentRuns: 0 } }),
      /expected number to be >0/,
    );
    await assert.rejects(
      store.write({ runtime: { maxConcurrentAgentRuns: 101 } }),
      /expected number to be <=100/,
    );
  });
});

test('team run limiter applies increases and decreases without interrupting active runs', async () => {
  const limiter = new TeamRunLimiter(1);
  const firstRelease = await limiter.acquire();
  let secondRelease: (() => void) | undefined;
  let thirdRelease: (() => void) | undefined;

  void limiter.acquire().then((release) => {
    secondRelease = release;
  });
  await sleep(10);
  assert.equal(secondRelease, undefined);

  limiter.setLimit(2);
  await waitFor(() => secondRelease !== undefined, {
    description: 'increased limit to admit a queued run',
  });
  assert.equal(limiter.currentLimit(), 2);

  limiter.setLimit(1);
  void limiter.acquire().then((release) => {
    thirdRelease = release;
  });
  firstRelease();
  await sleep(10);
  assert.equal(thirdRelease, undefined);

  secondRelease!();
  await waitFor(() => thirdRelease !== undefined, {
    description: 'decreased limit to admit after active runs drain',
  });
  thirdRelease!();
});

test('team run limiter rejects invalid limits', () => {
  assert.throws(() => new TeamRunLimiter(0), /positive integer/);
  const limiter = new TeamRunLimiter();
  assert.throws(() => limiter.setLimit(1.5), /positive integer/);
});

test('team run limiter admits waiters in request order', async () => {
  const limiter = new TeamRunLimiter(2);
  const firstRelease = await limiter.acquire();
  const secondRelease = await limiter.acquire();
  const admitted: string[] = [];

  const third = limiter.acquire().then((release) => {
    admitted.push('third');
    return release;
  });
  const fourth = limiter.acquire().then((release) => {
    admitted.push('fourth');
    return release;
  });

  await sleep(10);
  assert.deepEqual(admitted, []);

  firstRelease();
  const thirdRelease = await third;
  assert.deepEqual(admitted, ['third']);

  secondRelease();
  const fourthRelease = await fourth;
  assert.deepEqual(admitted, ['third', 'fourth']);

  thirdRelease();
  fourthRelease();
});

test('runtime workers keep an eleventh provider run queued and release a slot after failure', async () => {
  await withTempAnimaHome(async (stateDir) => {
    const limiter = new TeamRunLimiter();
    const runtimes: AgentRuntime[] = [
      ...Array.from({ length: TEAM_ACTIVE_RUN_LIMIT - 1 }, () => new ControlledRuntime()),
      new DeferredFailureRuntime(),
      new ControlledRuntime(),
    ];
    const workers: AgentRuntimeWorker[] = [];
    const itemIds: string[] = [];
    const drains: Promise<number>[] = [];

    try {
      for (const [index, runtime] of runtimes.entries()) {
        const agentId = `limit-agent-${index}`;
        const decision = await enqueueInbox(
          makeSlackEvent({
            channelId: `D-${index}`,
            eventId: `evt-team-limit-${index}`,
            teamId: 'T-demo',
            text: `work ${index}`,
            ts: `17700000${index}.000001`,
            userId: 'U1',
          }),
          { agentId, stateDir },
        );
        itemIds.push(decision.ctx.item.id);
        workers.push(new AgentRuntimeWorker({
          agentId,
          agentRuntime: runtime,
          pollIntervalMs: 10_000,
          queue: queueFor(agentId),
          stateDir,
          workerId: `worker-${index}`,
        }, silentLogger, limiter));
      }

      for (let index = 0; index < TEAM_ACTIVE_RUN_LIMIT; index += 1) {
        drains.push(workers[index]!.drainOnce());
        await waitFor(() => runtimeCalls(runtimes[index]!) === 1, {
          description: `provider run ${index} to start`,
        });
      }

      drains.push(workers[TEAM_ACTIVE_RUN_LIMIT]!.drainOnce());
      await sleep(50);
      assert.equal(runtimeCalls(runtimes[TEAM_ACTIVE_RUN_LIMIT]!), 0);
      assert.equal(
        (await queueFor(`limit-agent-${TEAM_ACTIVE_RUN_LIMIT}`).find(itemIds[TEAM_ACTIVE_RUN_LIMIT]!))
          ?.handling.status,
        'queued',
      );
      for (let index = 0; index < TEAM_ACTIVE_RUN_LIMIT; index += 1) {
        assert.equal(
          (await queueFor(`limit-agent-${index}`).find(itemIds[index]!))?.handling.status,
          'running',
        );
      }

      (runtimes[TEAM_ACTIVE_RUN_LIMIT - 1] as DeferredFailureRuntime).fail();
      await waitFor(() => runtimeCalls(runtimes[TEAM_ACTIVE_RUN_LIMIT]!) === 1, {
        description: 'eleventh provider run to start after failure',
      });

      for (let index = 0; index < TEAM_ACTIVE_RUN_LIMIT - 1; index += 1) {
        (runtimes[index] as ControlledRuntime).finishNext();
      }
      (runtimes[TEAM_ACTIVE_RUN_LIMIT] as ControlledRuntime).finishNext();
      await Promise.all(drains);
    } finally {
      await Promise.all(workers.map((worker) => worker.close()));
    }
  });
});

test('waiting agents run in the order their work arrived, even if one was idle in between', async () => {
  await withTempAnimaHome(async (stateDir) => {
    const limiter = new TeamRunLimiter(1);
    const order: string[] = [];
    const agent = (agentId: string) => {
      const runtime = new ControlledRuntime();
      const worker = new AgentRuntimeWorker({
        agentId, agentRuntime: runtime, onItemStarted: async () => { order.push(agentId); },
        pollIntervalMs: 10_000, queue: queueFor(agentId), stateDir, workerId: `${agentId}-worker`,
      }, silentLogger, limiter);
      const message = (ts: string) => enqueueInbox(makeSlackEvent({
        channelId: `D-${agentId}`, eventId: `evt-${agentId}`, teamId: 'T-demo', text: 'work', ts, userId: 'U1',
      }), { agentId, stateDir });
      return { runtime, worker, message };
    };
    const [busy, first, idle] = [agent('busy'), agent('first'), agent('idle')];
    const drains: Promise<number>[] = [];
    try {
      await busy.message('1770000200.000001');
      drains.push(busy.worker.drainOnce());
      await waitFor(() => busy.runtime.calls.length === 1, { description: 'the only slot to be taken' });

      // The regular poll of an agent without work.
      const poll = idle.worker.drainOnce();
      assert.equal(await Promise.race([poll, sleep(1_000).then(() => 'still waiting for a slot')]), 0);

      await first.message('1770000201.000001');
      drains.push(first.worker.drainOnce());
      await sleep(50);
      await idle.message('1770000202.000001');
      drains.push(idle.worker.drainOnce());
      await sleep(50);

      for (const { runtime } of [busy, first, idle]) {
        await waitFor(() => runtime.calls.length === 1, { description: 'the next agent to start' });
        runtime.finishNext();
      }
      await Promise.all(drains);
      assert.deepEqual(order, ['busy', 'first', 'idle']);
    } finally {
      await Promise.all([busy, first, idle].map(({ worker }) => worker.close()));
    }
  });
});

test('an active run appends follow-ups without consuming another team slot', async () => {
  await withTempAnimaHome(async (stateDir) => {
    const limiter = new TeamRunLimiter();
    const runtimes = [
      new FollowupRuntime(),
      ...Array.from({ length: TEAM_ACTIVE_RUN_LIMIT }, () => new ControlledRuntime()),
    ];
    const workers: AgentRuntimeWorker[] = [];
    const drains: Promise<number>[] = [];

    try {
      for (const [index, runtime] of runtimes.entries()) {
        const agentId = `followup-limit-agent-${index}`;
        await enqueueInbox(
          makeSlackEvent({
            channelId: `D-${index}`,
            eventId: `evt-followup-limit-${index}`,
            teamId: 'T-demo',
            text: `primary ${index}`,
            ts: `17700001${index}.000001`,
            userId: 'U1',
          }),
          { agentId, stateDir },
        );
        workers.push(new AgentRuntimeWorker({
          agentId,
          agentRuntime: runtime,
          pollIntervalMs: 10_000,
          queue: queueFor(agentId),
          stateDir,
          workerId: `followup-worker-${index}`,
        }, silentLogger, limiter));
      }

      for (let index = 0; index < TEAM_ACTIVE_RUN_LIMIT; index += 1) {
        drains.push(workers[index]!.drainOnce());
        await waitFor(() => runtimes[index]!.calls.length === 1, {
          description: `provider run ${index} to start`,
        });
      }
      drains.push(workers[TEAM_ACTIVE_RUN_LIMIT]!.drainOnce());

      const followup = await enqueueInbox(
        makeSlackEvent({
          channelId: 'C-followup',
          eventId: 'evt-followup-with-full-team',
          teamId: 'T-demo',
          text: 'append while all slots are occupied',
          threadTs: '1770000100.000001',
          ts: '1770000101.000001',
          userId: 'U2',
        }),
        { agentId: 'followup-limit-agent-0', stateDir },
      );
      await waitForInboxItemAppendedTo(
        'followup-limit-agent-0',
        followup.ctx.item.id,
        runtimes[0]!.calls[0]!.itemId,
      );
      assert.equal((runtimes[0] as FollowupRuntime).followups.length, 1);
      assert.equal(runtimes[TEAM_ACTIVE_RUN_LIMIT]!.calls.length, 0);

      runtimes[1]!.finishNext();
      await waitFor(() => runtimes[TEAM_ACTIVE_RUN_LIMIT]!.calls.length === 1, {
        description: 'waiting provider run to start after a slot releases',
      });

      runtimes[0]!.finishNext();
      for (let index = 2; index <= TEAM_ACTIVE_RUN_LIMIT; index += 1) {
        runtimes[index]!.finishNext();
      }
      await Promise.all(drains);
    } finally {
      await Promise.all(workers.map((worker) => worker.close()));
    }
  });
});

class DeferredFailureRuntime implements AgentRuntime {
  readonly kind = 'deferred-failure';
  readonly calls: AgentRuntimeInput[] = [];
  private rejectRun?: (error: unknown) => void;

  async run(input: AgentRuntimeInput): Promise<AgentRuntimeResult> {
    this.calls.push(input);
    return new Promise((_resolve, reject) => {
      this.rejectRun = reject;
    });
  }

  async appendToActiveRun(_input: AgentRuntimeFollowupInput): Promise<{ accepted: boolean }> {
    return { accepted: false };
  }

  async close(): Promise<void> {
    this.rejectRun?.(new Error('closed'));
    this.rejectRun = undefined;
  }

  fail(): void {
    assert.ok(this.rejectRun, 'Expected an active provider run');
    this.rejectRun(new Error('controlled provider failure'));
    this.rejectRun = undefined;
  }
}

function runtimeCalls(runtime: AgentRuntime): number {
  return 'calls' in runtime && Array.isArray(runtime.calls) ? runtime.calls.length : 0;
}
