import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocket, WebSocketServer } from 'ws';

import { openLive } from '../zoom/live.js';
import { previewVoice } from '../zoom/preview.js';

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

test('GPT Live uses agent identity, meeting language, and a safe team default', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    let config: unknown;
    const connected = once(server, 'connection');
    const live = await openLive(liveOptions(WebSocketImpl, {
      meeting: { title: 'Design review', context: 'Decide the mobile navigation.' },
      fetchImpl: async (_url: unknown, init: RequestInit) => {
        config = JSON.parse(String(init.body)).session;
        return Response.json({ session: { id: 'live-brief' }, transport: { sdp: 'answer' } });
      },
    }));
    assert.equal(live.answer, 'answer');
    const instructions = JSON.stringify(config);
    assert.match(instructions, /Ada/);
    assert.match(instructions, /gpt-live-1.2/);
    assert.match(instructions, /\\"title\\":\\"Design review\\"/);
    assert.match(instructions, /language of the meeting/);
    assert.match(instructions, /team meeting\. Listen by default/);
    assert.match(instructions, /A greeting is optional/);
    assert.match(instructions, /skip the greeting entirely/);
    assert.match(instructions, /Only mention transcription if asked/);
    assert.match(instructions, /automatically saves a local text transcript/);
    assert.match(instructions, /objects to transcription, delegate a request to leave/);
    assert.doesNotMatch(instructions, /first have a reason to speak|tell everyone that Anima/);
    assert.doesNotMatch(instructions, /你好|Chinese|Claude Code|Nora|test-private/);
    const [peer] = await connected as [WebSocket];
    const closed = once(peer, 'close'); live.close(); await closed;
  }));

test('A one-on-one call leaves the greeting optional and discusses transcription only on request', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    let startup = '';
    const connected = once(server, 'connection');
    const live = await openLive(liveOptions(WebSocketImpl, {
      audience: 'one-on-one',
      fetchImpl: async (_url: unknown, init: RequestInit) => {
        startup = JSON.stringify(JSON.parse(String(init.body)).session);
        return Response.json({ session: { id: 'live-solo' }, transport: { sdp: 'answer' } });
      },
    }));
    assert.match(startup, /one-on-one conversation/);
    assert.match(startup, /A greeting is optional/);
    assert.match(startup, /waiting for you, you may briefly greet/);
    assert.match(startup, /A pause alone is not an invitation/);
    assert.match(startup, /Only mention transcription if asked/);
    assert.match(startup, /objects to transcription, delegate a request to leave/);
    assert.doesNotMatch(startup, /Introduce yourself briefly|Immediately say|first have a reason to speak|tell everyone that Anima/);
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
    live.setSpeakerSignal({ id: 'alice-id', name: 'Alice', active: true, atMs: 0 });
    live.setSpeakerSignal({ id: 'alice-id', name: 'Alice', active: false, atMs: 150 });
    live.setSpeakerSignal({ id: 'bob-id', name: 'Bob', active: true, atMs: 150 });
    live.setSpeakerSignal({ id: 'alice-id', name: 'Alice', active: true, atMs: 300 });
    peer.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: 'alice-turn', delta: 'first', start_ms: 100, end_ms: 120 }));
    peer.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: 'bob-turn', delta: 'second', start_ms: 200, end_ms: 220 }));
    peer.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: 'handoff', delta: 'switch', start_ms: 80, end_ms: 280 }));
    peer.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: 'overlap', delta: 'both', start_ms: 440, end_ms: 470 }));
    await until(() => transcript.length === 4 && sent.length >= 4);
    assert.ok(sent.every(event => event.type === 'session.thinking.append'));
    assert.match(sent[0]!.content, /Alice/);
    assert.deepEqual(transcript, [
      { speaker: 'room', speakerId: 'alice-id', speakerName: 'Alice', text: 'first', startMs: 100, endMs: 120 },
      { speaker: 'room', speakerId: 'bob-id', speakerName: 'Bob', text: 'second', startMs: 200, endMs: 220 },
      { speaker: 'room', text: 'switch', startMs: 80, endMs: 280 },
      { speaker: 'room', text: 'both', startMs: 440, endMs: 470 },
    ]);
    const closed = once(peer, 'close'); live.close(); await closed;
  }));

test('GPT Live forwards independent duplicate delegations without backend narration', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    const delegated: Array<[string, number | undefined]> = [];
    const connected = once(server, 'connection');
    const live = await openLive(liveOptions(WebSocketImpl, { onDelegate: (id: string, offsetMs?: number) => delegated.push([id, offsetMs]) }));
    const [peer] = await connected as [WebSocket];
    const sent: unknown[] = [];
    peer.on('message', (raw) => sent.push(JSON.parse(raw.toString())));
    peer.send(JSON.stringify({ type: 'session.delegation.created', offset_ms: 8, delegation: { target: 'client', id: 'same' } }));
    peer.send(JSON.stringify({ type: 'session.delegation.created', delegation: { target: 'client', id: 'same' } }));
    peer.send(JSON.stringify({ type: 'session.delegation.created', delegation: { target: 'other', id: 'ignored' } }));
    await until(() => delegated.length === 2);
    assert.deepEqual(delegated, [['same', 8], ['same', undefined]]);
    assert.deepEqual(sent, []);
    const closed = once(peer, 'close'); live.close(); await closed;
  }));

test('GPT Live confirms typed updates, rejects provider errors, and appends audience policy', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    const connected = once(server, 'connection');
    const live = await openLive(liveOptions(WebSocketImpl));
    const [peer] = await connected as [WebSocket];
    const received: Array<Record<string, unknown>> = [];
    peer.on('message', (raw) => {
      const event = JSON.parse(raw.toString()); received.push(event);
      if (event.type === 'session.thinking.append') peer.send(JSON.stringify({ type: 'session.thinking.appended', client_event_id: event.event_id }));
      if (event.type === 'session.commentary.append' && event.content === 'nope') {
        peer.send(JSON.stringify({ type: 'error', client_event_id: event.event_id, error: { code: 'invalid', message: 'bad update' } }));
      } else if (event.type === 'session.commentary.append') {
        peer.send(JSON.stringify({ type: 'session.commentary.appended', client_event_id: event.event_id }));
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
    assert.doesNotMatch(String(audience?.content), /greet|introduce yourself/i);
    assert.deepEqual(received.filter((event) => event.type === 'session.thinking.append').map((event) => event.content), ['fact', 'Progress: halfway', 'Cancelled: superseded']);
    assert.deepEqual(received.filter((event) => event.type === 'session.commentary.append').map((event) => event.content), ['done', 'nope', boundary]);
    const closed = once(peer, 'close'); live.close(); await closed;
    await assert.rejects(() => live.update('inform', 'later'), /session closed/);
  }));

test('Voice preview sends silence only after startup and produces mono PCM WAV from Live audio', { timeout: 5000 }, () =>
  localSocket(async (Socket, server) => {
    server.once('connection', (ws) => ws.on('message', (raw) => {
      const event = JSON.parse(raw.toString());
      if (event.type === 'session.start') {
        assert.equal(event.session.audio.output.voice, 'bailin');
        ws.send(JSON.stringify({ type: 'session.started' }));
      } else if (event.type === 'session.input_audio.append') {
        assert.deepEqual(Buffer.from(event.audio, 'base64'), Buffer.alloc(4800));
        const pcm = Buffer.alloc(4800); pcm.writeInt16LE(2500);
        ws.send(JSON.stringify({ type: 'session.output_audio.delta', delta: pcm.toString('base64') }));
        ws.send(JSON.stringify({ type: 'session.closed' }));
      }
    }));
    const result = await previewVoice('test-private', 'bailin', Socket);
    assert.equal(result.subarray(0, 4).toString(), 'RIFF');
    assert.equal(result.readUInt32LE(24), 24_000);
    assert.equal(result.readUInt32LE(40), 4800);
    assert.equal(result.readInt16LE(44), 2500);
  }));
