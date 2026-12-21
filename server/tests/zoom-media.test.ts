import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';

import Fastify from 'fastify';
import { WebSocket } from 'ws';

import { ZoomMedia } from '../zoom/media.js';
import { createRecall } from '../zoom/recall.js';

const origin = 'https://meet.example.com';
const offer = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';

function options(input: Partial<Parameters<ZoomMedia['publish']>[0]> = {}) {
  return {
    signal: new AbortController().signal,
    publicUrl: origin,
    displayName: 'Nora',
    getBotId: () => 'bot-a',
    canSend: () => true,
    onEvent: () => undefined,
    connect: async () => ({ answer: 'v=0\r\nm=audio 9\r\n', close: () => undefined }),
    ...input,
  };
}

async function mediaApp() {
  const app = Fastify();
  const media = new ZoomMedia();
  media.register(app);
  await app.ready();
  return { app, media };
}

function pagePath(pageUrl: string) {
  return new URL(pageUrl).pathname;
}

async function open(url: string, headers: Record<string, string> = {}) {
  const socket = new WebSocket(url, { headers });
  await once(socket, 'open');
  return socket;
}

function nextBinary(socket: WebSocket): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for PCM')), 1_000);
    socket.once('message', (data, isBinary) => {
      clearTimeout(timer);
      if (!isBinary) reject(new Error('Expected binary PCM'));
      else if (Buffer.isBuffer(data)) resolve(data);
      else if (Array.isArray(data)) resolve(Buffer.concat(data));
      else resolve(Buffer.from(data));
    });
  });
}

test('Zoom media gates HEAD and accepts exactly one text SDP offer', async () => {
  const { app, media } = await mediaApp();
  const controller = new AbortController();
  let permitted = false;
  let connects = 0;
  const stream = media.publish(options({ signal: controller.signal, canSend: () => permitted, connect: async (body) => {
    connects++;
    assert.equal(body, offer);
    return { answer: 'answer-sdp', close: () => undefined };
  } }));
  const base = pagePath(stream.pageUrl);
  try {
    assert.equal((await app.inject({ method: 'HEAD', url: base + 'offer' })).statusCode, 202);
    assert.equal((await app.inject({ method: 'POST', url: base + 'offer', headers: { 'content-type': 'text/plain' }, payload: offer })).statusCode, 403);
    permitted = true;
    assert.equal((await app.inject({ method: 'HEAD', url: base + 'offer' })).statusCode, 204);
    const accepted = await app.inject({ method: 'POST', url: base + 'offer', headers: { 'content-type': 'text/plain' }, payload: offer });
    assert.equal(accepted.statusCode, 200, accepted.body);
    assert.equal(accepted.body, 'answer-sdp');
    assert.match(String(accepted.headers['x-audio-path']), /^\/webhooks\/zoom\//);
    assert.equal(connects, 1);
    assert.equal((await app.inject({ method: 'POST', url: base + 'offer', headers: { 'content-type': 'text/plain' }, payload: offer })).statusCode, 403);
  } finally {
    controller.abort();
    await app.close();
  }
});

test('Zoom media revokes page and offer paths when its meeting ends', async () => {
  const { app, media } = await mediaApp();
  const controller = new AbortController();
  const stream = media.publish(options({ signal: controller.signal }));
  const base = pagePath(stream.pageUrl);
  try {
    assert.equal((await app.inject({ url: base })).statusCode, 200);
    controller.abort();
    assert.equal((await app.inject({ url: base })).statusCode, 404);
    assert.equal((await app.inject({ method: 'HEAD', url: base + 'offer' })).statusCode, 404);
  } finally {
    await app.close();
  }
});

test('Zoom media forwards only a meeting’s matched raw PCM callback', async () => {
  const { app, media } = await mediaApp();
  const first = new AbortController();
  const second = new AbortController();
  const events: string[] = [];
  const one = media.publish(options({ signal: first.signal, onEvent: (event) => events.push(`one:${event}`) }));
  const two = media.publish(options({ signal: second.signal, getBotId: () => 'bot-b', onEvent: (event) => events.push(`two:${event}`) }));
  const oneOffer = await app.inject({ method: 'POST', url: pagePath(one.pageUrl) + 'offer', headers: { 'content-type': 'text/plain' }, payload: offer });
  const twoOffer = await app.inject({ method: 'POST', url: pagePath(two.pageUrl) + 'offer', headers: { 'content-type': 'text/plain' }, payload: offer });
  const oneListener = String(oneOffer.headers['x-audio-path']);
  const twoListener = String(twoOffer.headers['x-audio-path']);
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  const host = `ws://127.0.0.1:${address.port}`;
  const sockets: WebSocket[] = [];
  try {
    const firstSource = await open(host + new URL(one.mixedAudioUrl).pathname);
    const firstReceiver = await open(host + oneListener, { origin });
    const secondSource = await open(host + new URL(two.mixedAudioUrl).pathname);
    const secondReceiver = await open(host + twoListener, { origin });
    sockets.push(firstSource, firstReceiver, secondSource, secondReceiver);
    const pcm = Buffer.from([1, 0, 255, 127]);
    const firstAudio = nextBinary(firstReceiver);
    firstSource.send(JSON.stringify(raw('bot-a', pcm)));
    assert.deepEqual(await firstAudio, pcm);
    const secondAudio = nextBinary(secondReceiver);
    secondSource.send(JSON.stringify(raw('bot-b', pcm)));
    assert.deepEqual(await secondAudio, pcm);
    assert.deepEqual(events.sort(), ['one:raw-audio', 'one:raw-frames', 'two:raw-audio', 'two:raw-frames']);
  } finally {
    first.abort();
    second.abort();
    for (const socket of sockets) socket.terminate();
    await app.close();
  }
});

test('Zoom media derives audience from Recall joins before the audio receiver opens', async () => {
  const { app, media } = await mediaApp();
  const controller = new AbortController();
  const audiences: string[] = [];
  const stream = media.publish(options({ signal: controller.signal, onAudience: (mode) => audiences.push(mode) }));
  const offerResponse = await app.inject({ method: 'POST', url: pagePath(stream.pageUrl) + 'offer', headers: { 'content-type': 'text/plain' }, payload: offer });
  const listener = String(offerResponse.headers['x-audio-path']);
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  const host = `ws://127.0.0.1:${address.port}`;
  const sockets: WebSocket[] = [];
  try {
    const source = await open(host + new URL(stream.mixedAudioUrl).pathname);
    sockets.push(source);
    source.send(JSON.stringify(participant('participant_events.join', 'bot-a')));
    source.send(JSON.stringify(participant('participant_events.join', 'one')));
    const joined = once(source, 'pong');
    source.ping();
    await joined;
    assert.deepEqual(audiences, ['team', 'one-on-one']);
    const receiver = await open(host + listener, { origin });
    sockets.push(receiver);
    const audio = nextBinary(receiver);
    source.send(JSON.stringify(raw('bot-a', Buffer.from([1, 0, 255, 127]))));
    await audio;

    source.send(JSON.stringify(participant('participant_events.join', 'two')));
    source.send(JSON.stringify(participant('participant_events.join', 'two')));
    source.send(JSON.stringify(participant('participant_events.leave', 'two')));
    source.send(JSON.stringify(participant('participant_events.leave', 'one')));
    const left = once(source, 'pong');
    source.ping();
    await left;
    assert.deepEqual(audiences, ['team', 'one-on-one', 'team', 'one-on-one', 'team']);
  } finally {
    controller.abort();
    for (const socket of sockets) socket.terminate();
    await app.close();
  }
});

test('Recall join uses zero-retention mixed raw audio configuration', async () => {
  let request: { url: string; init: RequestInit } | undefined;
  const recall = createRecall({
    apiKey: 'recall-private',
    region: 'ap-northeast-1',
    fetchImpl: async (url, init) => {
      request = { url: String(url), init: init! };
      return new Response(JSON.stringify({ id: 'bot_1' }), { status: 200 });
    },
  });
  const id = await recall.join({
    meetingUrl: 'https://zoom.us/j/123456789?pwd=private', displayName: 'Nora', minutes: 60,
    pageUrl: 'https://meet.example.com/webhooks/zoom/page/', mixedAudioUrl: 'wss://meet.example.com/webhooks/zoom/mixed',
  });
  assert.equal(id, 'bot_1');
  assert.equal(request!.url, 'https://ap-northeast-1.recall.ai/api/v1/bot/');
  assert.equal(request!.init.headers instanceof Headers ? request!.init.headers.get('Authorization') : (request!.init.headers as Record<string, string>).Authorization, 'recall-private');
  const body = JSON.parse(String(request!.init.body));
  assert.equal(body.recording_config.retention, null);
  assert.deepEqual(body.recording_config.realtime_endpoints, [{ type: 'websocket', url: 'wss://meet.example.com/webhooks/zoom/mixed', events: [
    'audio_mixed_raw.data', 'participant_events.join', 'participant_events.leave',
  ] }]);
  assert.deepEqual(body.recording_config.participant_events, {});
  assert.equal(body.recording_config.audio_mixed_mp3, null);
  assert.equal(body.recording_config.video_mixed_mp4, null);
});

function raw(botId: string, pcm: Buffer) {
  return { event: 'audio_mixed_raw.data', data: { bot: { id: botId }, data: { buffer: pcm.toString('base64') } } };
}

function participant(event: 'participant_events.join' | 'participant_events.leave', id: string) {
  return { event, data: { bot: { id: 'bot-a' }, data: { participant: { id } } } };
}
