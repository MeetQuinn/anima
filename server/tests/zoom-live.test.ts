import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocket, WebSocketServer } from 'ws';

import { WakeQueueService } from '../inbox/wake-queue.service.js';
import { openLive } from '../zoom/live.js';
import { MeetingSession } from '../zoom/meeting-session.js';
import { withAnimaHome } from './anima-home.js';

async function localSocket(body: (Socket: typeof WebSocket, server: WebSocketServer) => Promise<void>) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(typeof address === 'object' && address);
  const url = 'ws://127.0.0.1:' + address.port;
  class LocalSocket extends WebSocket { constructor() { super(url); } }
  try { await body(LocalSocket as typeof WebSocket, server); }
  finally {
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function until(matches: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (matches()) return;
    await wait(5);
  }
  assert.fail('Timed out waiting for Live event');
}

function liveOptions(WebSocketImpl: typeof WebSocket, overrides: Record<string, unknown> = {}) {
  return {
    apiKey: 'test-private', displayName: 'Ada', role: 'Designer', voice: 'bailin' as const,
    signal: new AbortController().signal, offer: 'offer', WebSocketImpl,
    fetchImpl: async () => Response.json({ session: { id: 'live-1' }, transport: { sdp: 'answer' } }),
    log: () => undefined, onDelegate: () => undefined, onTranscript: () => undefined,
    ...overrides,
  } as Parameters<typeof openLive>[0];
}

test('GPT Live starts with the standing identity and delegates to the same agent’s work session', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    let instructions = '';
    let startup = '';
    const connected = once(server, 'connection');
    const live = await openLive(liveOptions(WebSocketImpl, {
      role: 'Designer.',
      voice: 'meridian',
      meeting: { title: 'Design review', context: 'Lin invited you to lead. We ruled out video. Option B is a guided chat.' },
      fetchImpl: async (_url: unknown, init: RequestInit) => {
        const { session } = JSON.parse(String(init.body));
        assert.deepEqual(session.delegation, { type: 'client', acknowledgement_delay_ms: 800 });
        assert.equal(session.speech_eagerness, 'low');
        assert.equal(session.audio.output.voice, 'meridian');
        assert.match(session.input[0].content[0].text, /Lin invited you to lead\. We ruled out video\. Option B is a guided chat\./);
        instructions = session.instructions;
        startup = JSON.stringify(session);
        return Response.json({ session: { id: 'live-brief' }, transport: { sdp: 'answer' } });
      },
    }));
    assert.equal(live.answer, 'answer');
    assert.match(instructions, /^You are Ada, Designer\. You're an AI teammate joining colleagues on Zoom\./);
    assert.match(instructions, /Let the invitation guide how you participate/);
    assert.match(instructions, /Backchannel policy:\n.*silence/);
    assert.match(instructions, /Interruption policy:\n.*yield and listen/);
    assert.match(instructions, /Delegation policy:\n.*ongoing Anima session.*reason more deeply/);
    assert.match(instructions, /Share what you think and why/);
    assert.match(instructions, /Ask it before you say you can't do something/);
    assert.match(instructions, /even when you can answer or nobody asked a question/);
    assert.match(instructions, /including your words, but no video/);
    assert.match(instructions, /Delegating is private.*people only hear you.*doesn't give you the floor/);
    assert.match(instructions, /Leave room for a reply/);
    assert.match(instructions, /Wait for confirmation before reporting results/);
    assert.match(startup, /gpt-live-1\.2/);
    assert.match(startup, /Design review/);
    assert.doesNotMatch(instructions, /Design review|guided chat|invited you to lead/);
    assert.match(startup, /may be several people/);
    assert.match(startup, /Unless invited to take a more active role, stay silent/);
    assert.match(startup, /Join in when addressed/);
    assert.match(startup, /work for the group.*confirmed result back at a natural opening, even if nobody asks again/);
    assert.doesNotMatch(startup, /A greeting is optional|one-on-one conversation/);
    assert.doesNotMatch(startup, /one or two short sentences|only when directly addressed|handoff|anima meeting context/i);
    assert.doesNotMatch(startup, /transcri|consent|recording notice/i);
    assert.doesNotMatch(startup, /你好|Chinese|Claude Code|Nora|test-private/);
    const [peer] = await connected as [WebSocket];
    const closed = once(peer, 'close'); live.close(); await closed;
  }));

test('An own voice speaks by its ID with its description, and a built-in one takes over when OpenAI has lost it', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl) => {
    const ownVoice = { id: 'voice_felix1', name: 'Felix', prompt: 'Clear and friendly.' };
    const asked: { voice: unknown; described: boolean }[] = [];
    let lost = false;
    const start = () => openLive(liveOptions(WebSocketImpl, {
      ownVoice,
      fetchImpl: async (_url: unknown, init: RequestInit) => {
        const { session } = JSON.parse(String(init.body));
        asked.push({ voice: session.audio.output.voice, described: session.instructions.includes('How you sound: Clear and friendly.') });
        if (lost && asked.length === 1) return Response.json({ error: { message: 'No voice found.' } }, { status: 400 });
        return Response.json({ session: { id: 'live-own' }, transport: { sdp: 'answer' } });
      },
    }));
    (await start()).close();
    assert.deepEqual(asked.splice(0), [{ voice: { id: 'voice_felix1' }, described: true }]);
    lost = true;
    (await start()).close();
    assert.deepEqual(asked, [{ voice: { id: 'voice_felix1' }, described: true }, { voice: 'bailin', described: false }]);
  }));

test('A one-on-one call uses the standing role fallback and leaves the greeting optional', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    let startup = '';
    const connected = once(server, 'connection');
    const live = await openLive(liveOptions(WebSocketImpl, {
      audience: 'one-on-one', role: '',
      fetchImpl: async (_url: unknown, init: RequestInit) => {
        startup = JSON.stringify(JSON.parse(String(init.body)).session);
        return Response.json({ session: { id: 'live-solo' }, transport: { sdp: 'answer' } });
      },
    }));
    assert.match(startup, /You are Ada, general-purpose Anima agent\./);
    assert.match(startup, /one-on-one conversation/);
    assert.match(startup, /people only hear you/);
    assert.match(startup, /take initiative/);
    assert.doesNotMatch(startup, /stay silent while others talk|work for the group/);
    assert.match(startup, /A greeting is optional/);
    assert.doesNotMatch(startup, /Introduce yourself briefly|Immediately say|transcri|consent|recording notice/i);
    const [peer] = await connected as [WebSocket];
    const closed = once(peer, 'close'); live.close(); await closed;
  }));

test('GPT Live emits both sides of the conversation and drops duplicate fragments', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    const transcript: Array<{ speaker: string; text: string; startMs: number; endMs: number }> = [];
    const connected = once(server, 'connection');
    const live = await openLive(liveOptions(WebSocketImpl, {
      meeting: { title: 'Private call' }, onTranscript: (fragment: { speaker: string; text: string; startMs: number; endMs: number }) => transcript.push(fragment),
    }));
    const [peer] = await connected as [WebSocket];
    peer.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: 'one', delta: 'yes ', start_ms: 10, end_ms: 15 }));
    peer.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: 'two', delta: 'yes', start_ms: 16, end_ms: 22 }));
    peer.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: 'two', delta: 'discarded', start_ms: 23, end_ms: 30 }));
    peer.send(JSON.stringify({ type: 'session.output_transcript.delta', event_id: 'three', delta: 'okay', start_ms: 31, end_ms: 44 }));
    await until(() => transcript.length === 3);
    assert.deepEqual(transcript, [
      { speaker: 'room', text: 'yes ', startMs: 10, endMs: 15 },
      { speaker: 'room', text: 'yes', startMs: 16, endMs: 22 },
      { speaker: 'agent', text: 'okay', startMs: 31, endMs: 44 },
    ]);
    const closed = once(peer, 'close'); live.close(); await closed;
  }));

test('GPT Live keeps a timed Zoom display label on the matching room turn only', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    const transcript: Array<Record<string, unknown>> = [];
    const connected = once(server, 'connection');
    const live = await openLive(liveOptions(WebSocketImpl, {
      onTranscript: (fragment: Record<string, unknown>) => transcript.push(fragment),
    }));
    const [peer] = await connected as [WebSocket];
    const sent: Array<{ type: string; content: string }> = [];
    peer.on('message', raw => sent.push(JSON.parse(raw.toString())));
    // Alice and Bob met 100 seconds into the recording, and the voice was slow to
    // connect. The first notice came late, and so did the ones about these words.
    const now = performance.now();
    const signal = (id: string, name: string, active: boolean, atMs: number, lateMs: number) =>
      live.setSpeakerSignal({ id, name, active, atMs: 100_000 + atMs, occurredAtMs: now - 5_000 + atMs, receivedAtMs: now - 5_000 + atMs + lateMs });
    const say = (delta: string, start_ms: number, end_ms: number) =>
      peer.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: delta, delta, start_ms, end_ms }));
    signal('alice-id', 'Alice', true, 0, 4_000);
    say('first', 1000, 1200);
    say('second', 2000, 2200);
    say('switch', 1400, 1600);
    say('trailing', 3100, 3300);
    say('both', 4800, 5000);
    await wait(50);
    assert.deepEqual(transcript, [], 'words wait for the notice of who said them');
    signal('alice-id', 'Alice', false, 1500, 2_000);
    signal('bob-id', 'Bob', true, 1500, 2_000);
    signal('bob-id', 'Bob', false, 3000, 2_000);
    signal('bob-id', 'Bob', true, 4500, 500);
    signal('alice-id', 'Alice', true, 4500, 500);
    await until(() => transcript.length >= 4);
    live.flush();
    assert.ok(sent.every(event => event.type === 'session.thinking.append'));
    assert.match(sent[0]!.content, /Alice/);
    assert.deepEqual(transcript, [
      { speaker: 'room', speakerId: 'alice-id', speakerName: 'Alice', text: 'first', startMs: 1000, endMs: 1200 },
      { speaker: 'room', speakerId: 'bob-id', speakerName: 'Bob', text: 'second', startMs: 2000, endMs: 2200 },
      { speaker: 'room', text: 'switch', startMs: 1400, endMs: 1600 },
      { speaker: 'room', speakerId: 'bob-id', speakerName: 'Bob', text: 'trailing', startMs: 3100, endMs: 3300 },
      { speaker: 'room', text: 'both', startMs: 4800, endMs: 5000 },
    ]);
    const closed = once(peer, 'close'); live.close(); await closed;
  }));

test('A request that comes before its words still gets them, and the name of who asked', { timeout: 10_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'anima-live-'));
  try {
    await withAnimaHome(home, () => localSocket(async (WebSocketImpl, server) => {
      const session = new MeetingSession('nora', 'Nora (AI)', {
        start: { id: 'mtg_' + 'a'.repeat(32), title: 'Weekly', startedAt: new Date().toISOString() }, receive() {},
      });
      const connected = once(server, 'connection');
      const live = await openLive(liveOptions(WebSocketImpl, {
        onTranscript: session.hear.bind(session), onDelegate: session.delegate.bind(session),
      }));
      session.attach(live);
      const [peer] = await connected as [WebSocket];
      const sent: Array<{ type: string; content: string; delegation_id: string | null }> = [];
      peer.on('message', raw => sent.push(JSON.parse(raw.toString())));
      const ask = (id: string, offset_ms: number) =>
        peer.send(JSON.stringify({ type: 'session.delegation.created', offset_ms, delegation: { target: 'client', id } }));
      const questions = async () => (await new WakeQueueService('nora').list()).filter(item => item.kind === 'zoom_consult');
      const now = performance.now();
      live.setSpeakerSignal({ id: 'alice-id', name: 'Alice', active: true, atMs: 0, occurredAtMs: now - 1_200, receivedAtMs: now });
      ask('early', 1200);
      await wait(200);
      peer.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: 'words', delta: 'Is it ready?', start_ms: 1000, end_ms: 1200 }));
      await wait(300);
      assert.equal((await questions()).length, 0, 'the words are still waiting for a name');
      for (let attempt = 0; attempt < 150 && !(await questions()).length; attempt++) await wait(20);
      assert.deepEqual((await questions()).map(item => item.segments), [[
        { speaker: 'room', speakerId: 'alice-id', speakerName: 'Alice', text: 'Is it ready?', startMs: 1000, endMs: 1200 },
      ]]);
      const asked = performance.now();
      ask('silent', 9000);
      const notice = () => sent.find(event => event.delegation_id === 'silent' && event.content);
      for (let attempt = 0; attempt < 150 && !notice(); attempt++) await wait(10);
      assert.ok(performance.now() - asked < 1_200, 'without words there is nothing to wait for');
      const lost = notice()!;
      assert.equal(lost.type, 'session.thinking.append', 'the voice decides whether to say it');
      assert.match(lost.content, /already has those words/);
      const closed = once(peer, 'close'); live.close(); await closed;
      await session.close();
    }));
  } finally {
    await rm(home, { force: true, recursive: true });
  }
});

test('Public chat in silence reaches Live as context and a client delegation carries exact text despite a stale audio offset', { timeout: 5000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'anima-chat-'));
  try {
    await withAnimaHome(home, () => localSocket(async (WebSocketImpl, server) => {
      const session = new MeetingSession('nora', 'Nora (AI)', {
        start: { id: 'mtg_' + 'a'.repeat(32), title: 'Weekly', startedAt: new Date().toISOString() }, receive() {},
      });
      const connected = once(server, 'connection');
      const live = await openLive(liveOptions(WebSocketImpl, { onDelegate: session.delegate.bind(session) }));
      session.attach(live);
      const [peer] = await connected as [WebSocket];
      const events: Array<{ type: string; content: string; delegation_id: string | null }> = [];
      peer.on('message', raw => {
        const event = JSON.parse(raw.toString());
        if (event.type === 'session.close') return;
        if (event.content) events.push(event);
        peer.send(JSON.stringify({ type: 'session.thinking.appended', client_event_id: event.event_id }));
      });
      const queue = new WakeQueueService('nora');
      const questions = async () => (await queue.list()).filter(item => item.kind === 'zoom_consult');
      const text = '帮我看看这个版本的链接。' + '补充内容'.repeat(200) + ' https://example.com/version?a=1&b=2';
      session.receiveChat({ participantId: '42', name: 'Alice', text, to: 'everyone' });
      await until(() => events.length === 1);
      assert.equal(events[0]!.type, 'session.thinking.append');
      assert.equal(events[0]!.delegation_id, null);
      assert.match(events[0]!.content, /Alice.*帮我看看/);
      assert.ok(Buffer.byteLength(events[0]!.content) <= 480);
      assert.deepEqual(await questions(), []);
      peer.send(JSON.stringify({ type: 'session.delegation.created', offset_ms: 0, delegation: { target: 'client', id: 'text-only' } }));
      await until(() => session.requests.length === 1);
      const sent: string[] = [];
      await session.chat({ kind: 'reply', requestId: session.requests[0]!, text: 'Already fixed' }, async recipient => { sent.push(recipient); });
      await until(() => events.length === 2);
      await session.close();
      const [question] = await questions();
      assert.deepEqual(sent, ['everyone']);
      assert.equal(question?.segments[0]?.medium, 'chat');
      assert.equal(question?.segments[0]?.text, text);
      assert.equal(events[1]!.type, 'session.thinking.append');
      assert.equal(events[1]!.delegation_id, 'text-only');
      assert.match(events[1]!.content, /Already fixed/);
      const closed = once(peer, 'close'); live.close(); await closed;
    }));
  } finally {
    await rm(home, { force: true, recursive: true });
  }
});

test('Words wait for a name only while more than one other person is there', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    const transcript: Array<Record<string, unknown>> = [];
    const connected = once(server, 'connection');
    const live = await openLive(liveOptions(WebSocketImpl, {
      audience: 'one-on-one', onTranscript: (fragment: Record<string, unknown>) => transcript.push(fragment),
    }));
    const [peer] = await connected as [WebSocket];
    const say = (delta: string, start_ms: number) =>
      peer.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: delta, delta, start_ms, end_ms: start_ms + 200 }));
    live.setSpeakerSignal({ id: 'alice-id', name: 'Alice', active: true, atMs: 0 });
    say('alone', 1000);
    await until(() => transcript.length === 1);
    assert.equal(transcript[0]!.speakerName, 'Alice');
    live.setAudience('team');
    say('together', 2000);
    await wait(300);
    assert.equal(transcript.length, 1);
    live.flush();
    assert.equal(transcript.length, 2);
    const closed = once(peer, 'close'); live.close(); await closed;
  }));

test('The voice learns who is there once a wave of joins is over, and again only when that changes', { timeout: 10_000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    const connected = once(server, 'connection');
    const live = await openLive(liveOptions(WebSocketImpl));
    const [peer] = await connected as [WebSocket];
    const heard: Array<{ type: string; content: string; delegation_id: string | null }> = [];
    peer.on('message', raw => heard.push(JSON.parse(raw.toString())));
    live.setPeople(['Alice']);
    live.setPeople(['Alice', 'Bob "B" Lee']);
    for (let attempt = 0; attempt < 200 && !heard.length; attempt++) await wait(20);
    live.setPeople(['Alice']);
    live.setPeople(['Alice', 'Bob "B" Lee']);
    await wait(1_300);
    assert.deepEqual(heard.map(({ type, content, delegation_id }) => [type, content, delegation_id]), [
      ['session.thinking.append', 'In the call now, besides you: ["Alice","Bob \\"B\\" Lee"].', null],
    ], 'a reconnect that names the same people again says nothing new');
    live.setPeople(Array.from({ length: 200 }, (_, index) => `参会者 ${index}`));
    for (let attempt = 0; attempt < 200 && heard.length < 2; attempt++) await wait(20);
    assert.ok(Buffer.byteLength(heard[1]!.content) < 700);
    const [, names, more] = heard[1]!.content.match(/besides you: (\[.*\]) and (\d+) more\.$/)!;
    assert.equal(JSON.parse(names!).length + Number(more), 200);
    live.setPeople([]);
    for (let attempt = 0; attempt < 200 && heard.length < 3; attempt++) await wait(20);
    assert.equal(heard[2]!.content, 'Nobody else is in the call now.');
    const closed = once(peer, 'close'); live.close(); await closed;
  }));

test('The voice learns when its screen is shared, and whether it sees it too', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    const connected = once(server, 'connection');
    const live = await openLive(liveOptions(WebSocketImpl));
    const [peer] = await connected as [WebSocket];
    const heard: string[] = [];
    peer.on('message', raw => heard.push(JSON.parse(raw.toString()).content));
    live.setSharing(true, true);
    live.setSharing(true, false);
    live.setSharing(false, true);
    for (let attempt = 0; attempt < 200 && heard.length < 3; attempt++) await wait(20);
    assert.match(heard[0]!, /sharing your screen now\. You see what you share\. Zoom doesn't say/);
    assert.doesNotMatch(heard[1]!, /You see/);
    assert.equal(heard[2], "You're no longer sharing your screen.");
    const closed = once(peer, 'close'); live.close(); await closed;
  }));

test('Delegation suppresses automatic acknowledgments in both audiences and keeps the private chat reminder', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    const delegated: string[] = [];
    const connected = once(server, 'connection');
    const live = await openLive(liveOptions(WebSocketImpl, { audience: 'one-on-one', onDelegate: (id: string) => delegated.push(id),
      fetchImpl: async (_url: unknown, init: RequestInit) => {
        // The same alone and in company: nothing makes it say "let me check".
        assert.deepEqual(JSON.parse(String(init.body)).session.delegation, { type: 'client', acknowledgement_delay_ms: 800 });
        return Response.json({ session: { id: 'live-alone' }, transport: { sdp: 'answer' } });
      } }));
    const [peer] = await connected as [WebSocket];
    const sent: Array<Record<string, unknown>> = [];
    peer.on('message', raw => {
      const { event_id, ...event } = JSON.parse(raw.toString());
      assert.ok(event_id);
      sent.push(event);
    });
    const ask = async (id: string) => {
      peer.send(JSON.stringify({ type: 'session.delegation.created', delegation: { target: 'client', id } }));
      await until(() => delegated.includes(id));
    };
    await ask('spoken');
    live.setQuiet(true);
    await ask('private');
    await ask('private-again');
    live.setQuiet(false);
    live.setAudience('team');
    await ask('in-company');
    await until(() => sent.length === 5);
    await wait(20);
    const thinking = (delegation_id: string, content: string) => ({ type: 'session.thinking.append', delegation_id, content });
    const quiet = 'Your backend has this now and answers it where it was asked.';
    assert.deepEqual(sent.slice(0, 3), [thinking('spoken', ''), thinking('private', quiet), thinking('private-again', quiet)]);
    assert.equal(sent[3]?.type, 'session.instructions.append');
    assert.equal(sent[3]?.delegation_id, null);
    assert.match(String(sent[3]?.content), /several people.*stay silent.*Keep thinking along/);
    assert.match(String(sent[3]?.content), /confirmed result back at a natural opening/);
    assert.deepEqual(sent.slice(4), [thinking('in-company', '')]);
    const closed = once(peer, 'close'); live.close(); await closed;
  }));

test('GPT Live forwards independent duplicate delegations', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    const delegated: Array<[string, number | undefined]> = [];
    const connected = once(server, 'connection');
    const live = await openLive(liveOptions(WebSocketImpl, { audience: 'one-on-one', onDelegate: (id: string, offsetMs?: number) => delegated.push([id, offsetMs]) }));
    const [peer] = await connected as [WebSocket];
    peer.send(JSON.stringify({ type: 'session.delegation.created', offset_ms: 8, delegation: { target: 'client', id: 'same' } }));
    peer.send(JSON.stringify({ type: 'session.delegation.created', delegation: { target: 'client', id: 'same' } }));
    peer.send(JSON.stringify({ type: 'session.delegation.created', delegation: { target: 'other', id: 'ignored' } }));
    await until(() => delegated.length === 2);
    assert.deepEqual(delegated, [['same', 8], ['same', undefined]]);
    const closed = once(peer, 'close'); live.close(); await closed;
  }));

test('GPT Live confirms typed updates, rejects provider errors, and updates audience context', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    const connected = once(server, 'connection');
    const live = await openLive(liveOptions(WebSocketImpl));
    const [peer] = await connected as [WebSocket];
    const received: Array<Record<string, unknown>> = [];
    peer.on('message', (raw) => {
      const event = JSON.parse(raw.toString()); received.push(event);
      if (event.content === 'Result: nope') {
        peer.send(JSON.stringify({ type: 'error', client_event_id: event.event_id, error: { code: 'invalid', message: 'bad update' } }));
      } else if (event.type === 'session.thinking.append') {
        peer.send(JSON.stringify({ type: 'session.thinking.appended', client_event_id: event.event_id }));
      }
    });
    await live.update('inform', 'fact', 'one');
    await live.update('progress', 'halfway', 'one');
    await live.update('cancel', 'superseded', 'two');
    await live.update('result', 'done', 'one');
    await assert.rejects(() => live.update('result', 'nope', 'one'), (error: Error) => {
      assert.match(error.message, /500 tokens/);
      assert.doesNotMatch(error.message, /bad update/);
      return true;
    });
    const boundary = '字'.repeat(479) + '🎙';
    await live.update('result', boundary, 'one');
    await assert.rejects(() => live.update('inform', boundary + '字'), /481 characters.*480 characters/);
    live.setAudience('one-on-one');
    await until(() => received.some((event) => event.type === 'session.instructions.append'));
    const audience = received.find(event => event.type === 'session.instructions.append');
    assert.equal(audience?.delegation_id, null);
    assert.match(String(audience?.content), /one-on-one conversation.*take initiative/);
    // A result is context too. Commentary would ask the voice to say it.
    assert.deepEqual(received.filter((event) => event.type === 'session.thinking.append').map((event) => [event.type, event.content]),
      ['fact', 'Progress: halfway', 'Cancelled: superseded', 'Result: done', 'Result: nope', 'Result: ' + boundary].map(content => ['session.thinking.append', content]));
    const closed = once(peer, 'close'); live.close(); await closed;
    await assert.rejects(() => live.update('inform', 'later'), /session closed/);
  }));
