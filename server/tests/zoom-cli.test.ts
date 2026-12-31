import assert from 'node:assert/strict';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Command } from 'commander';
import type { TalkResult } from '../../shared/meeting.js';
import { zoomVoices } from '../../shared/zoom-voices.js';
import { ZoomVoice, type OwnVoice } from '../../shared/zoom.js';

import {
  requestMeetingContext,
  requestMeetingTranscript,
  requestZoomJoin,
  requestZoomChat,
  requestZoomLeave,
  requestZoomShareScreen,
  requestZoomStatus,
  requestZoomVoice,
  startZoomBridge,
  zoomBridgeSocketPath,
} from '../zoom/bridge.js';
import { ZoomError } from '../zoom/invite.js';
import { registerMeetingCommands } from '../tools/meeting-cli.js';
import { registerZoomCommands } from '../tools/zoom-cli.js';

const agentId = 'nora';

test('share-screen defaults to listing sources and says that the room may not see it', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-share-cli-'));
  const previousHome = process.env.ANIMA_HOME;
  const previousAgent = process.env.ANIMA_AGENT_ID;
  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  try {
    process.env.ANIMA_HOME = home;
    process.env.ANIMA_AGENT_ID = agentId;
    const calls: unknown[] = [];
    const displays: { id: number; width: number; height: number }[] = [];
    const stop = await startZoomBridge({
      join: async () => undefined,
      status: async () => ({ enabled: true, voice: 'bailin' as const, meeting: null }),
      setVoice: async () => undefined,
      leave: async () => ({ enabled: true, voice: 'bailin' as const, meeting: null }),
      context: async () => undefined,
      say: async () => ({ state: 'said' as const, said: '', heard: '' }),
      transcript: () => ({ meetingId: 'mtg_0123456789abcdef0123456789abcdef', segments: [], totalSegments: 0 }),
      chat: async () => undefined,
      shareScreen: async (_agentId, command) => {
        calls.push(command);
        if (command.kind === 'list') return {
          state: 'idle', displays,
          windows: [{ id: 42, app: 'Chrome', title: 'Anima dashboard', onScreen: true }, { id: 43, app: 'Notes', title: 'Plan', onScreen: false }],
        };
        if (command.kind === 'status') return { state: 'sharing', source: 'browser' };
        if (command.kind === 'window' || command.kind === 'display') return { state: 'sharing', source: command.kind, id: command.id };
        if (command.kind === 'browser') return { state: 'sharing', source: 'browser' };
        return { state: 'idle' };
      },
    });
    const run = async (...args: string[]) => {
      const cli = new Command();
      registerZoomCommands(cli);
      await cli.parseAsync(['node', 'anima', 'zoom', 'share-screen', ...args]);
    };
    try {
      await run();
      assert.deepEqual(calls, [{ kind: 'list' }]);
      assert.equal(output.at(-2), 'window 42 "Chrome" "Anima dashboard"');
      assert.match(output.at(-1)!, /^window 43 "Notes" "Plan" \(not on the screen now/);

      await run('status');
      assert.match(output.at(-1)!, /Sharing your browser\. .*only the host may share/);

      await run('window', '42');
      assert.deepEqual(calls.at(-1), { kind: 'window', id: 42 });
      assert.match(output.at(-1)!, /Sharing window 42\./);

      const address = 'ws://127.0.0.1:9222/devtools/browser/d5c21fd2-7836';
      await run('browser', address);
      assert.deepEqual(calls.at(-1), { kind: 'browser', address });
      assert.match(output.at(-1)!, /Sharing your browser\./);
      for (const elsewhere of ['ws://192.168.1.4:9222/devtools/browser/a1', 'ws://127.0.0.1:9222/devtools/page/a1', 'http://127.0.0.1:9222']) {
        await assert.rejects(() => run('browser', elsewhere), /debugging address on this computer/);
      }
      calls.pop();

      await assert.rejects(() => run('window', 'nope'), /numeric ID/);
      await assert.rejects(() => run('tab', '3'), /Use share-screen markdown, html, url <address>, browser <address>/);
      assert.equal(calls.length, 3);

      displays.push({ id: 7, width: 1920, height: 1080 });
      await run('display');
      assert.deepEqual(calls.at(-1), { kind: 'display', id: 7 });
      displays.push({ id: 8, width: 1920, height: 1080 });
      await assert.rejects(() => run('display'), /several displays/);
      await run('display', '8');
      assert.deepEqual(calls.at(-1), { kind: 'display', id: 8 });
    } finally {
      await stop();
    }
  } finally {
    if (previousHome === undefined) delete process.env.ANIMA_HOME; else process.env.ANIMA_HOME = previousHome;
    if (previousAgent === undefined) delete process.env.ANIMA_AGENT_ID; else process.env.ANIMA_AGENT_ID = previousAgent;
    await rm(home, { force: true, recursive: true });
  }
});

test('an agent sends public Zoom chat and replies through the request that chose its audience', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-chat-cli-'));
  const previousHome = process.env.ANIMA_HOME;
  const previousAgent = process.env.ANIMA_AGENT_ID;
  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  try {
    process.env.ANIMA_HOME = home;
    process.env.ANIMA_AGENT_ID = agentId;
    const calls: unknown[] = [];
    const stop = await startZoomBridge({
      join: async () => undefined,
      status: async () => ({ enabled: true, voice: 'bailin' as const, meeting: null }),
      setVoice: async () => undefined,
      leave: async () => ({ enabled: true, voice: 'bailin' as const, meeting: null }),
      context: async () => undefined,
      say: async () => ({ state: 'said' as const, said: '', heard: '' }),
      transcript: () => ({ meetingId: 'mtg_0123456789abcdef0123456789abcdef', segments: [], totalSegments: 0 }),
      chat: async (_agentId, command) => { calls.push(command); },
      shareScreen: async () => ({ state: 'idle' }),
    });
    const run = async (...args: string[]) => {
      const cli = new Command();
      registerZoomCommands(cli);
      await cli.parseAsync(['node', 'anima', 'zoom', 'chat', ...args]);
    };
    try {
      await run('send', 'https://example.com/preview');
      await run('reply', 'req_0123456789abcdef0123456789abcdef', 'I found the cause.');
      assert.deepEqual(calls, [
        { kind: 'send', text: 'https://example.com/preview' },
        { kind: 'reply', requestId: 'req_0123456789abcdef0123456789abcdef', text: 'I found the cause.' },
      ]);
      assert.deepEqual(output.slice(-2), ['Zoom chat message sent.', 'Zoom chat reply sent.']);
      await assert.rejects(() => run('reply', 'not-a-request-id', 'Answer'), /pending request ID/);
      await assert.rejects(() => run('send', '字'.repeat(2001)), /2000 characters/);
    } finally {
      await stop();
    }
  } finally {
    if (previousHome === undefined) delete process.env.ANIMA_HOME; else process.env.ANIMA_HOME = previousHome;
    if (previousAgent === undefined) delete process.env.ANIMA_AGENT_ID; else process.env.ANIMA_AGENT_ID = previousAgent;
    await rm(home, { force: true, recursive: true });
  }
});

test('meeting say reports a part as said, and fails when the talk is cut short so that a chain of parts ends', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'anima-meeting-say-'));
  const previous = { ANIMA_HOME: process.env.ANIMA_HOME, ANIMA_AGENT_ID: process.env.ANIMA_AGENT_ID };
  const meetingId = 'mtg_0123456789abcdef0123456789abcdef';
  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  let stop: (() => Promise<void>) | undefined;
  try {
    Object.assign(process.env, { ANIMA_HOME: home, ANIMA_AGENT_ID: agentId });
    const given: unknown[] = [];
    let result: TalkResult = { state: 'said', said: 'First', heard: '' };
    const no = async () => { throw new Error('not in this test'); };
    stop = await startZoomBridge({
      join: no, status: no, setVoice: no, leave: no, context: no, chat: no, shareScreen: no,
      transcript: () => { throw new Error('not in this test'); },
      say: async (id, part) => { given.push({ id, part }); return result; },
    });
    const run = async (...args: string[]) => {
      const cli = new Command();
      registerMeetingCommands(cli);
      process.exitCode = 0;
      await cli.parseAsync(['node', 'anima', 'meeting', 'say', '--meeting', meetingId, ...args]);
      const code = process.exitCode;
      process.exitCode = 0;
      return code;
    };
    assert.equal(await run('First, the plan.'), 0);
    assert.deepEqual(given, [{ id: agentId, part: { meetingId, text: 'First, the plan.' } }]);
    result = { state: 'interrupted', said: 'Then the', heard: 'Wait, which team?' };
    assert.equal(await run('Then the price.'), 1);
    assert.equal(output.at(-1), 'Someone spoke or typed: "Wait, which team?". Your voice got to: "Then the"');
    result = { state: 'stopped', said: '', heard: '' };
    assert.equal(await run('Then the price.'), 1);
    assert.equal(output.at(-1), 'The talk stopped. Your voice said nothing.');
    await assert.rejects(() => run('字'.repeat(301)), /301 characters\. Split it into parts of at most 300/);
    assert.equal(given.length, 3);
  } finally {
    await stop?.();
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await rm(home, { force: true, recursive: true });
  }
});

test('an agent can inspect built-in Zoom voices and select one, or the one made for it, for its next meeting', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-voice-cli-'));
  const previousHome = process.env.ANIMA_HOME;
  const previousAgent = process.env.ANIMA_AGENT_ID;
  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  try {
    process.env.ANIMA_HOME = home;
    process.env.ANIMA_AGENT_ID = agentId;
    const felix = { id: 'voice_felix1', name: 'Felix' };
    let selected: { voice: ZoomVoice; ownVoice?: OwnVoice } = { voice: 'bailin' };
    const stop = await startZoomBridge({
      join: async () => undefined,
      status: async () => ({ enabled: true, ...selected, meeting: null }),
      setVoice: async (id, voice) => {
        assert.equal(id, agentId);
        selected = voice === felix.id ? { ...selected, ownVoice: felix } : { voice: ZoomVoice.parse(voice) };
      },
      leave: async () => ({ enabled: true, ...selected, meeting: null }),
      context: async () => undefined,
      say: async () => ({ state: 'said' as const, said: '', heard: '' }),
      transcript: () => ({ meetingId: 'mtg_0123456789abcdef0123456789abcdef', segments: [], totalSegments: 0 }),
      chat: async () => undefined,
      shareScreen: async () => ({ state: 'idle' }),
    });
    const run = async (...args: string[]) => {
      const cli = new Command();
      registerZoomCommands(cli);
      await cli.parseAsync(['node', 'anima', 'zoom', 'voice', ...args]);
    };
    try {
      await run();
      assert.match(output.at(-1)!, /bailin.*Bailin/);
      await run('list');
      assert.equal(output.filter(line => /^\w+\t/.test(line)).length, zoomVoices.length);
      assert.ok(output.some(line => line.startsWith('luciernaga\tLuciérnaga')));
      await run('set', 'tanyang');
      assert.deepEqual(selected, { voice: 'tanyang' });
      assert.match(output.at(-1)!, /tanyang.*Tanyang.*next meeting/);
      await run('set', felix.id);
      assert.match(output.at(-1)!, /voice_felix1 · Felix.*next meeting/);
      await run();
      assert.match(output.at(-1)!, /voice_felix1 · Felix/);
      await assert.rejects(() => run('set', 'unknown'), /Unknown Zoom voice/);
      await assert.rejects(() => run('list', 'tanyang'), /does not take a voice ID/);
    } finally {
      await stop();
    }
  } finally {
    if (previousHome === undefined) delete process.env.ANIMA_HOME; else process.env.ANIMA_HOME = previousHome;
    if (previousAgent === undefined) delete process.env.ANIMA_AGENT_ID; else process.env.ANIMA_AGENT_ID = previousAgent;
    await rm(home, { force: true, recursive: true });
  }
});

test('the local Zoom bridge is private, validates agent-provided links, and leaves an active dashboard alone', async () => {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-cli-'));
  const previousHome = process.env.ANIMA_HOME;
  try {
    process.env.ANIMA_HOME = home;
    {
      const joined: Array<{ agentId: string; meetingUrl: string }> = [];
      const service: Parameters<typeof startZoomBridge>[0] = {
        join: async (joinedAgentId, meetingUrl) => { joined.push({ agentId: joinedAgentId, meetingUrl }); },
        status: async () => ({ enabled: true, voice: 'bailin' as const, meeting: null }),
        setVoice: async () => undefined,
        leave: async () => ({ enabled: true, voice: 'bailin' as const, meeting: null }),
        context: async () => undefined,
        say: async () => ({ state: 'said' as const, said: '', heard: '' }),
        transcript: () => ({ meetingId: 'mtg_0123456789abcdef0123456789abcdef', segments: [], totalSegments: 0 }),
        chat: async () => undefined,
        shareScreen: async () => ({ state: 'idle' }),
      };
      const stop = await startZoomBridge(service);
      const socketPath = zoomBridgeSocketPath();
      const socket = await lstat(socketPath);
      assert.equal(socket.isSocket(), true);
      assert.equal(socket.mode & 0o777, 0o600);

      await requestZoomJoin(agentId, 'https://zoom.us/j/123456789?pwd=private');
      assert.deepEqual(joined, [{ agentId, meetingUrl: 'https://zoom.us/j/123456789?pwd=private' }]);
      await assert.rejects(() => requestZoomJoin('../nora', 'https://zoom.us/j/123456789'), ZoomError);
      await assert.rejects(() => startZoomBridge(service), /already running/);
      assert.deepEqual(await requestZoomStatus(agentId), { enabled: true, voice: 'bailin', meeting: null });
      await requestZoomJoin(agentId, 'https://zoom.us/j/123456789');
      assert.equal(joined.length, 2);

      await stop();
      await assert.rejects(() => lstat(socketPath), { code: 'ENOENT' });
    }
  } finally {
    if (previousHome === undefined) delete process.env.ANIMA_HOME; else process.env.ANIMA_HOME = previousHome;
    await rm(home, { force: true, recursive: true });
  }
});

test('the local Zoom bridge sends no internal failure detail to the CLI', async () => {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-cli-error-'));
  const previousHome = process.env.ANIMA_HOME;
  try {
    process.env.ANIMA_HOME = home;
    {
      const stop = await startZoomBridge({
        join: async () => { throw new Error('private upstream credential'); },
        status: async () => ({ enabled: true, voice: 'bailin' as const, meeting: null }),
        setVoice: async () => undefined,
        leave: async () => ({ enabled: true, voice: 'bailin' as const, meeting: null }),
        context: async () => undefined,
        say: async () => ({ state: 'said' as const, said: '', heard: '' }),
        transcript: () => ({ meetingId: 'mtg_0123456789abcdef0123456789abcdef', segments: [], totalSegments: 0 }),
        chat: async () => undefined,
        shareScreen: async () => ({ state: 'idle' }),
      });
      await assert.rejects(
        () => requestZoomJoin(agentId, 'https://zoom.us/j/123456789'),
        (error: unknown) => error instanceof ZoomError && error.message === 'Zoom could not join the meeting.',
      );
      await stop();
    }
  } finally {
    if (previousHome === undefined) delete process.env.ANIMA_HOME; else process.env.ANIMA_HOME = previousHome;
    await rm(home, { force: true, recursive: true });
  }
});

test('the local Zoom bridge routes bounded live meeting controls only to the current agent', async () => {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-cli-live-'));
  const previousHome = process.env.ANIMA_HOME;
  let stop: (() => Promise<void>) | undefined;
  try {
    process.env.ANIMA_HOME = home;
    const calls: Array<{ action: string; agentId: string; value: unknown }> = [];
    const meetingId = 'mtg_0123456789abcdef0123456789abcdef';
    stop = await startZoomBridge({
      join: async () => undefined,
      status: async () => ({
        enabled: true,
        voice: 'bailin' as const,
        meeting: { state: 'speaking', startedAt: '2026-01-01T00:00:00.000Z', id: meetingId, title: 'Weekly', pendingRequests: ['req_0123456789abcdef0123456789abcdef'] },
      }),
      setVoice: async (id: string, voice: string) => { calls.push({ action: 'set-voice', agentId: id, value: voice }); },
      leave: async (id: string, idToLeave: string) => {
        calls.push({ action: 'leave', agentId: id, value: idToLeave });
        return { enabled: true, voice: 'bailin' as const, meeting: null };
      },
      context: async (id: string, update: unknown) => { calls.push({ action: 'context', agentId: id, value: update }); },
      say: async () => ({ state: 'said' as const, said: '', heard: '' }),
      transcript: (id: string, query: unknown) => {
        calls.push({ action: 'transcript', agentId: id, value: query });
        return { meetingId, segments: [{ speaker: 'room', startMs: 0, endMs: 300, text: 'hello' }], totalSegments: 1 };
      },
      chat: async (id: string, command: unknown) => { calls.push({ action: 'chat', agentId: id, value: command }); },
      shareScreen: async (id: string, command: unknown) => {
        calls.push({ action: 'share-screen', agentId: id, value: command });
        return { state: 'sharing', source: 'window', id: 42 };
      },
    });

    const status = await requestZoomStatus(agentId);
    assert.deepEqual(status, {
      enabled: true,
      voice: 'bailin',
      meeting: { state: 'speaking', startedAt: '2026-01-01T00:00:00.000Z', id: meetingId, title: 'Weekly', pendingRequests: ['req_0123456789abcdef0123456789abcdef'] },
    });
    await requestMeetingContext(agentId, {
      meetingId, kind: 'result', requestId: 'req_0123456789abcdef0123456789abcdef', text: 'Done.',
    });
    assert.deepEqual(await requestMeetingTranscript(agentId, { meetingId, keywords: ['hello'], limit: 1 }), {
      meetingId, segments: [{ speaker: 'room', startMs: 0, endMs: 300, text: 'hello' }], totalSegments: 1,
    });
    await requestZoomLeave(agentId, meetingId);
    await requestZoomVoice(agentId, 'tanyang');
    await requestZoomChat(agentId, { kind: 'send', text: 'Here is the link.' });
    await requestZoomChat(agentId, { kind: 'reply', requestId: 'req_0123456789abcdef0123456789abcdef', text: 'Private answer.' });
    assert.deepEqual(await requestZoomShareScreen(agentId, { kind: 'window', id: 42 }), {
      state: 'sharing', source: 'window', id: 42,
    });
    assert.deepEqual(calls, [
      { action: 'context', agentId, value: { meetingId, kind: 'result', requestId: 'req_0123456789abcdef0123456789abcdef', text: 'Done.' } },
      { action: 'transcript', agentId, value: { meetingId, keywords: ['hello'], limit: 1 } },
      { action: 'leave', agentId, value: meetingId },
      { action: 'set-voice', agentId, value: 'tanyang' },
      { action: 'chat', agentId, value: { kind: 'send', text: 'Here is the link.' } },
      { action: 'chat', agentId, value: { kind: 'reply', requestId: 'req_0123456789abcdef0123456789abcdef', text: 'Private answer.' } },
      { action: 'share-screen', agentId, value: { kind: 'window', id: 42 } },
    ]);
    await assert.rejects(() => requestZoomLeave(agentId, 'mtg_not-a-meeting'), ZoomError);
    await assert.rejects(() => requestMeetingContext(agentId, { meetingId, kind: 'result', text: 'unscoped' }), ZoomError);
    await assert.rejects(() => requestMeetingContext(agentId, { meetingId, kind: 'inform', text: '字'.repeat(481) }), /481 characters.*480 characters/);
    assert.equal(calls.length, 7);
    await stop();
    stop = undefined;
  } finally {
    await stop?.();
    if (previousHome === undefined) delete process.env.ANIMA_HOME; else process.env.ANIMA_HOME = previousHome;
    await rm(home, { force: true, recursive: true });
  }
});
