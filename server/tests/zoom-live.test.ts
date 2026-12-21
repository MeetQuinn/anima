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
  class LocalSocket extends WebSocket {
    constructor() { super(url); }
  }
  try {
    await body(LocalSocket as typeof WebSocket, server);
  } finally {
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

test('GPT Live uses the agent identity and only the latest delegation speaks, with no provider narration', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    const abort = new AbortController();
    const questions: string[] = [];
    let config;
    const connected = once(server, 'connection');
    const live = await openLive({
      apiKey: 'test-private', displayName: 'Ada', role: 'Designer', voice: 'tanyang',
      signal: abort.signal, offer: 'offer', WebSocketImpl,
      fetchImpl: async (_url, init) => {
        config = JSON.parse(String(init!.body)).session;
        return Response.json({ session: { id: 'live-1' }, transport: { sdp: 'answer' } });
      },
      log: () => undefined,
      reason: async ({ text, signal }) => {
        questions.push(text);
        if (questions.length === 1) await wait(500, undefined, { signal });
        return '查到了';
      },
    });
    assert.equal(live.answer, 'answer');
    assert.match(JSON.stringify(config), /Ada/);
    assert.match(JSON.stringify(config), /gpt-live-1.2/);
    assert.doesNotMatch(JSON.stringify(config), /Claude Code|Nora|test-private/);
    const [peer] = await connected as [WebSocket];
    const commentary = new Promise<string>((resolve) => peer.on('message', (raw) => {
      const event = JSON.parse(raw.toString());
      if (event.type === 'session.commentary.append') resolve(event.delegation_id + event.content);
    }));
    for (const id of ['one', 'two']) {
      peer.send(JSON.stringify({ type: 'session.input_transcript.delta', delta: id }));
      peer.send(JSON.stringify({ type: 'session.delegation.created', delegation: { target: 'client', id } }));
    }
    assert.equal(await commentary, 'two查到了');
    assert.deepEqual(questions, ['caller: one', 'caller: onetwo']);
    const closed = once(peer, 'close');
    abort.abort();
    await closed;
  }));

test('GPT Live sends meeting title and context as data and discloses an opted-in transcript', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    let config: unknown;
    const connected = once(server, 'connection');
    const abort = new AbortController();
    const live = await openLive({
      apiKey: 'test-private', displayName: 'Ada', role: 'Designer', voice: 'bailin', signal: abort.signal, offer: 'offer', WebSocketImpl,
      meeting: { title: 'Design review', context: 'Decide the mobile navigation.', saveTranscript: true },
      fetchImpl: async (_url, init) => {
        config = JSON.parse(String(init!.body)).session;
        return Response.json({ session: { id: 'live-brief' }, transport: { sdp: 'answer' } });
      },
      log: () => undefined,
      reason: async () => 'done',
    });
    const instructions = JSON.stringify(config);
    assert.match(instructions, /\\"title\\":\\"Design review\\"/);
    assert.match(instructions, /\\"background\\":\\"Decide the mobile navigation\.\\"/);
    assert.match(instructions, /文字记录会保存在 Anima/);
    const [peer] = await connected as [WebSocket];
    const closed = once(peer, 'close');
    live.close();
    await closed;
  }));

test('GPT Live archives consented deltas with timestamps, preserves repeated words, and deduplicates event ids', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    const transcript: Array<{ speaker: string; text: string; startMs: number; endMs: number }> = [];
    const abort = new AbortController();
    const connected = once(server, 'connection');
    const live = await openLive({
      apiKey: 'test-private', displayName: 'Ada', role: 'Designer', voice: 'bailin', signal: abort.signal, offer: 'offer', WebSocketImpl,
      meeting: { saveTranscript: true }, onTranscript: (fragment) => transcript.push(fragment),
      fetchImpl: async () => Response.json({ session: { id: 'live-transcript' }, transport: { sdp: 'answer' } }),
      log: () => undefined, reason: async () => 'done',
    });
    const [peer] = await connected as [WebSocket];
    peer.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: 'one', delta: 'yes ', start_ms: 10, end_ms: 15 }));
    peer.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: 'two', delta: 'yes', start_ms: 16, end_ms: 22 }));
    peer.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: 'two', delta: 'discarded', start_ms: 23, end_ms: 30 }));
    peer.send(JSON.stringify({ type: 'session.output_transcript.delta', event_id: 'three', delta: '好', start_ms: 31, end_ms: 44 }));
    await until(() => transcript.length === 3);
    assert.deepEqual(transcript, [
      { speaker: 'room', text: 'yes ', startMs: 10, endMs: 15 },
      { speaker: 'room', text: 'yes', startMs: 16, endMs: 22 },
      { speaker: 'agent', text: '好', startMs: 31, endMs: 44 },
    ]);
    const closed = once(peer, 'close');
    live.close();
    await closed;
  }));

test('GPT Live archives every consented utterance beyond the short reasoning window', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    const transcript: string[] = [];
    let reasonText = '';
    let reasonDone!: () => void;
    const reasoned = new Promise<void>((resolve) => { reasonDone = resolve; });
    const abort = new AbortController();
    const connected = once(server, 'connection');
    const live = await openLive({
      apiKey: 'test-private', displayName: 'Ada', role: 'Designer', voice: 'bailin', signal: abort.signal, offer: 'offer', WebSocketImpl,
      meeting: { saveTranscript: true }, onTranscript: (fragment) => transcript.push(fragment.text),
      fetchImpl: async () => Response.json({ session: { id: 'live-archive' }, transport: { sdp: 'answer' } }),
      log: () => undefined,
      reason: async ({ text }) => { reasonText = text; reasonDone(); return 'done'; },
    });
    const [peer] = await connected as [WebSocket];
    for (let index = 0; index < 30; index++) {
      peer.send(JSON.stringify({
        type: index % 2 ? 'session.output_transcript.delta' : 'session.input_transcript.delta',
        event_id: `utterance-${index}`, delta: `word-${index}`, start_ms: index, end_ms: index + 1,
      }));
    }
    await until(() => transcript.length === 30);
    peer.send(JSON.stringify({ type: 'session.delegation.created', delegation: { target: 'client', id: 'archive' } }));
    await reasoned;
    assert.deepEqual(transcript, Array.from({ length: 30 }, (_, index) => `word-${index}`));
    assert.doesNotMatch(reasonText, /word-0/);
    assert.match(reasonText, /word-29/);
    const closed = once(peer, 'close');
    live.close();
    await closed;
  }));

test('GPT Live does not archive transcript deltas without per-call consent', { timeout: 5000 }, () =>
  localSocket(async (WebSocketImpl, server) => {
    const transcript: unknown[] = [];
    const abort = new AbortController();
    const connected = once(server, 'connection');
    const live = await openLive({
      apiKey: 'test-private', displayName: 'Ada', role: 'Designer', voice: 'bailin', signal: abort.signal, offer: 'offer', WebSocketImpl,
      meeting: { title: 'Private call' }, onTranscript: (fragment) => transcript.push(fragment),
      fetchImpl: async () => Response.json({ session: { id: 'live-no-transcript' }, transport: { sdp: 'answer' } }),
      log: () => undefined, reason: async () => 'done',
    });
    const [peer] = await connected as [WebSocket];
    peer.send(JSON.stringify({ type: 'session.input_transcript.delta', event_id: 'private', delta: 'do not archive', start_ms: 0, end_ms: 1 }));
    await wait(20);
    assert.deepEqual(transcript, []);
    const closed = once(peer, 'close');
    live.close();
    await closed;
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
        const pcm = Buffer.alloc(4800);
        pcm.writeInt16LE(2500);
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
