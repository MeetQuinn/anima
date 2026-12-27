import assert from 'node:assert/strict';
import test from 'node:test';

import type { MeetingUpdate } from '../../shared/meeting.js';
import type { ZoomStatus } from '../../shared/zoom.js';
import type { AgentRuntime } from '../providers/contract.js';
import { activitiesForInboxItemWindow } from '../runtime/item-activities.js';
import { startZoomBridge } from '../zoom/bridge.js';
import { runtimeInput } from './helpers/agent-runtime.js';
import { withTempAnimaHome } from './helpers/harness.js';
import { enqueueInbox } from './helpers/runtime-worker.js';
import { makeSlackEvent } from './helpers/slack.js';

const runtime: AgentRuntime = {
  kind: 'claude-code', run: async () => ({}), appendToActiveRun: async () => ({ accepted: false }),
};
const meeting = (state: 'connecting' | 'speaking', digit = 'a'): ZoomStatus['meeting'] => ({
  id: 'mtg_' + digit.repeat(32), state, startedAt: '2026-12-25T13:21:00Z',
});

async function startRun(stateDir: string) {
  const { ctx } = await enqueueInbox(makeSlackEvent({
    channelId: 'D1', eventId: 'work', teamId: 'T1', text: 'work', ts: '1770000100.000001', userId: 'U1',
  }), { agentId: 'anima', stateDir, homePath: stateDir });
  return runtimeInput(runtime, ctx);
}

/** An agent's run whose events reach a real local bridge in front of a pretend voice. */
async function inCall(body: (env: {
  event: (type: string, extra?: Record<string, unknown>) => Promise<void>;
  heard: string[]; call: { meeting: ZoomStatus['meeting']; checks: number; broken: boolean };
}) => Promise<void>) {
  await withTempAnimaHome(async (stateDir) => {
    const { effects } = await startRun(stateDir);
    const heard: string[] = [];
    const call = { meeting: meeting('speaking'), checks: 0, broken: false };
    const unused = async () => assert.fail('Not used here');
    const stop = await startZoomBridge({
      status: async (agentId) => {
        assert.equal(agentId, 'anima');
        call.checks++;
        return { enabled: true, voice: 'bailin', meeting: call.meeting };
      },
      context: async (_agentId, { meetingId, kind, text }: MeetingUpdate) => {
        if (call.broken) throw new Error('The voice did not answer.');
        heard.push(`${meetingId.at(-1)} ${kind} ${/can't work/.test(text) ? 'busy' : /can work again/.test(text) ? 'back' : text}`);
      },
      join: unused, setVoice: unused, leave: unused, chat: unused, shareScreen: unused, transcript: () => assert.fail('Not used here'),
    });
    try {
      await body({ heard, call, event: (type, extra) => effects.recordEvent({ eventType: type, ...extra }) });
    } finally {
      await stop();
    }
  });
}

async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(done(), 'Timed out');
}

test('The voice hears once that its backend is compacting, and when it is back', () =>
  inCall(async ({ event, heard, call }) => {
    // Claude Code repeats the start while it compacts.
    for (let i = 0; i < 3; i++) await event('claude.compact.started');
    await event('claude.compact.completed');
    await until(() => heard.length === 2);
    assert.deepEqual(heard, ['a inform busy', 'a inform back']);
    assert.equal(call.checks, 3);

    // A failed compaction also ends it, in a later call as well.
    call.meeting = meeting('speaking', 'b');
    await event('codex.compact.started');
    await event('codex.compact.failed');
    await until(() => heard.length === 4);
    assert.deepEqual(heard.slice(2), ['b inform busy', 'b inform back']);
  }));

test('A voice that connects during compaction still hears about it', () =>
  inCall(async ({ event, heard, call }) => {
    call.meeting = meeting('connecting');
    await event('claude.compact.started');
    await until(() => call.checks === 1);
    call.meeting = meeting('speaking');
    call.broken = true;
    await event('claude.compact.started');
    await until(() => call.checks === 2);
    await new Promise(resolve => setTimeout(resolve, 50));
    call.broken = false;
    await event('claude.compact.started');
    await until(() => heard.length === 1);
    assert.deepEqual(heard, ['a inform busy']);
  }));

test('Compaction outside a call or in a subagent says nothing', () =>
  inCall(async ({ event, heard, call }) => {
    await event('codex.compact.started', { parentToolCallId: 'spawn', subRunId: 'child' });
    await event('codex.compact.completed', { parentToolCallId: 'spawn', subRunId: 'child' });
    await event('claude.system.status');
    call.meeting = null;
    await event('claude.compact.started');
    await event('claude.compact.completed');
    await until(() => call.checks === 1);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(call.checks, 1);
    assert.deepEqual(heard, []);
  }));

test('Without a dashboard, compaction is recorded as usual', () =>
  withTempAnimaHome(async (stateDir) => {
    const { effects, itemId } = await startRun(stateDir);
    await effects.recordEvent({ eventType: 'claude.compact.started' });
    await effects.recordEvent({ eventType: 'claude.compact.completed' });
    const events = (await activitiesForInboxItemWindow('anima', itemId)).map(activity => activity.payload?.['eventType']);
    assert.deepEqual(events, ['claude.compact.started', 'claude.compact.completed']);
  }));
