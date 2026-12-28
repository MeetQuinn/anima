import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';

import Fastify from 'fastify';
import { WebSocket } from 'ws';

import { ZoomMedia } from '../zoom/media.js';
import { createRecall } from '../zoom/recall.js';
import { meetingPage } from '../zoom/page.js';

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

function nextScreenFrame(socket: WebSocket): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for screen frame')), 1_000);
    socket.once('message', (data, isBinary) => {
      clearTimeout(timer);
      if (!isBinary) reject(new Error('Expected binary screen frame'));
      else if (Buffer.isBuffer(data)) resolve(data);
      else if (Array.isArray(data)) resolve(Buffer.concat(data));
      else resolve(Buffer.from(data));
    });
  });
}

function nextScreenMessage(socket: WebSocket): Promise<Buffer | string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for screen message')), 1_000);
    socket.once('message', (data, isBinary) => {
      clearTimeout(timer);
      if (!isBinary) return resolve(data.toString());
      if (Buffer.isBuffer(data)) return resolve(data);
      if (Array.isArray(data)) return resolve(Buffer.concat(data));
      return resolve(Buffer.from(data));
    });
  });
}

async function noScreenMessage(socket: WebSocket) {
  await new Promise<void>((resolve, reject) => {
    const unexpected = () => {
      clearTimeout(timer);
      reject(new Error('Unexpected screen message'));
    };
    const timer = setTimeout(() => {
      socket.off('message', unexpected);
      resolve();
    }, 80);
    socket.once('message', unexpected);
  });
}

async function flush(socket: WebSocket) {
  const pong = once(socket, 'pong');
  socket.ping();
  await pong;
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

test('Zoom camera uses the meeting avatar with no referrer and keeps the initial until the image loads', async () => {
  const { app, media } = await mediaApp();
  const controller = new AbortController();
  try {
    const avatarUrl = 'https://cdn.example.test/image?size=512&v=1';
    const stream = media.publish(options({ signal: controller.signal, avatarUrl }));
    const page = await app.inject({ url: pagePath(stream.pageUrl) });
    assert.equal(page.headers['referrer-policy'], 'no-referrer');
    assert.match(page.body, /<small>Connecting…<\/small><\/main>/);
    assert.doesNotMatch(page.body, /local text transcript|会议文字稿|querySelector\('p'\)/);
    assert.ok(page.body.includes('<div class="avatar" data-src="https://cdn.example.test/image?size=512&amp;v=1">N</div>'));
    assert.match(page.body, /image\.onload = \(\) => avatar\.replaceChildren\(image\)/);
  } finally {
    controller.abort();
    await app.close();
  }
});

test('Zoom camera requests a large Slack avatar and can retry the cached thumbnail once', () => {
  const base = 'https://avatars.slack-edge.com/2026-01-01/123_abc';
  for (const suffix of ['72.png', '192.jpg']) {
    const avatarUrl = base + '_' + suffix;
    const page = meetingPage({ displayName: 'Nora', avatarUrl });
    const large = base + '_512.' + suffix.split('.')[1];
    assert.ok(page.includes(`data-src="${large}" data-fallback="${avatarUrl}">N</div>`));
    assert.match(page, /image\.onerror = null\s+image\.src = avatar\.dataset\.fallback/);
  }
});

test('Zoom leaves large, signed, nonstandard and non-Slack avatars untouched', () => {
  for (const avatarUrl of [
    'https://avatars.slack-edge.com/bot_512.png',
    'https://avatars.slack-edge.com/bot_1024.jpg',
    'https://avatars.slack-edge.com/bot_72.png?signature=keep',
    'https://avatars.slack-edge.com/bot_72.png#v',
    'https://avatars.slack-edge.com/bot.png',
    'https://avatars.slack-edge.com.example.org/bot_72.png',
    'https://example.org/bot_72.png',
  ]) {
    const page = meetingPage({ displayName: 'Nora', avatarUrl });
    assert.ok(page.includes(`data-src="${avatarUrl}">N</div>`));
    assert.doesNotMatch(page, /data-fallback=/);
  }
});

test('Zoom camera falls back to the first character for missing or unusable avatars', () => {
  for (const avatarUrl of [undefined, 'broken', 'http://example.test/a', 'https://user:pass@example.test/a', 'javascript:alert(1)']) {
    const page = meetingPage({ displayName: '小安', avatarUrl });
    assert.ok(page.includes('<div class="avatar">小</div>'));
  }
  const page = meetingPage({ displayName: '<Nora>', avatarUrl: 'https://example.test/"><script>bad()</script>' });
  assert.doesNotMatch(page, /<script>bad|<Nora>/);
});

test('Zoom page only negotiates video when screen input is enabled and clears it when frames stop', () => {
  const withoutScreen = meetingPage({ displayName: 'Nora' });
  assert.match(withoutScreen, /if \(!false\) return/);
  const withScreen = meetingPage({ displayName: 'Nora', receiveScreen: true });
  assert.match(withScreen, /addTransceiver\('video', \{ direction:'sendonly' \}\)/);
  assert.match(withScreen, /replaceTrack\(screenTrack\)/);
  assert.match(withScreen, /replaceTrack\(null\)/);
  assert.match(withScreen, /setTimeout\(clearScreen, 2500\)/);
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

test('Zoom media with screen reception does not forward cameras', async () => {
  const { app, media } = await mediaApp();
  const controller = new AbortController();
  const stream = media.publish(options({ signal: controller.signal, receiveScreen: true }));
  assert.ok(stream.screenVideoUrl);
  const offerResponse = await app.inject({ method: 'POST', url: pagePath(stream.pageUrl) + 'offer', headers: { 'content-type': 'text/plain' }, payload: offer });
  const screenListener = String(offerResponse.headers['x-screen-path']);
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  const host = `ws://127.0.0.1:${address.port}`;
  const source = await open(host + new URL(stream.screenVideoUrl).pathname);
  const viewer = await open(host + screenListener, { origin });
  const mixed = await open(host + new URL(stream.mixedAudioUrl).pathname);
  try {
    mixed.send(JSON.stringify(participant('participant_events.join', 'one')));
    mixed.send(JSON.stringify(participant('participant_events.webcam_on', 'one')));
    await flush(mixed);
    const frame = nextScreenFrame(viewer);
    source.send(JSON.stringify(screen('bot-a', 'webcam', png('not-a-screen'), 'one')));
    source.send(JSON.stringify(screen('wrong-bot', 'screenshare', png('wrong'))));
    const bytes = png('screen-png');
    source.send(JSON.stringify(screen('bot-a', 'screenshare', bytes)));
    assert.deepEqual(await frame, bytes);
  } finally {
    controller.abort();
    source.terminate();
    mixed.terminate();
    viewer.terminate();
    await app.close();
  }
});

test('The voice sees its own share before a camera, and somebody else\'s share before its own', { timeout: 10_000 }, async () => {
  const { app, media } = await mediaApp();
  const controller = new AbortController();
  const stream = media.publish(options({ signal: controller.signal, receiveScreen: true, receiveCamera: true }));
  assert.equal(media.publish(options({ signal: controller.signal })).setOwnScreen, undefined);
  const offerResponse = await app.inject({ method: 'POST', url: pagePath(stream.pageUrl) + 'offer', headers: { 'content-type': 'text/plain' }, payload: offer });
  const screenListener = String(offerResponse.headers['x-screen-path']);
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  const host = `ws://127.0.0.1:${address.port}`;
  const mixed = await open(host + new URL(stream.mixedAudioUrl).pathname);
  const video = await open(host + new URL(stream.screenVideoUrl!).pathname);
  const viewer = await open(host + screenListener, { origin });
  const messages: string[] = [];
  viewer.on('message', data => messages.push(String(data)));
  const next = async (text: string, from = messages.length) => {
    for (let attempt = 0; attempt < 400 && !messages.slice(from).includes(text); attempt++) await wait(10);
    assert.ok(messages.slice(from).includes(text), `expected ${text}`);
  };
  try {
    mixed.send(JSON.stringify(participant('participant_events.join', 'one')));
    mixed.send(JSON.stringify(participant('participant_events.webcam_on', 'one')));
    await flush(mixed);
    video.send(JSON.stringify(screen('bot-a', 'webcam', png('camera'), 'one')));
    await next(String(png('camera')), 0);
    stream.setOwnScreen!(Buffer.from('mine 1'));
    stream.setOwnScreen!(Buffer.from('mine 2'));
    await next('mine 2', 0);
    assert.ok(messages.includes('clear') && !messages.includes('mine 1'), 'it looks twice a second, at the newest picture');
    video.send(JSON.stringify(screen('bot-a', 'webcam', png('camera again'), 'one')));
    await next('mine 2');
    assert.ok(!messages.includes(String(png('camera again'))), 'a still page is renewed, and stays');
    video.send(JSON.stringify(screen('bot-a', 'screenshare', png('theirs'), 'one')));
    await next(String(png('theirs')), 0);
    const from = messages.length;
    await wait(1_700);
    assert.deepEqual(messages.slice(from), []);
    const stopped = messages.length;
    await next('mine 2', stopped);
    stream.setOwnScreen!();
    await next('clear', stopped);
    await wait(600);
    assert.equal(messages.at(-1), 'clear');
  } finally {
    controller.abort();
    mixed.terminate(); video.terminate(); viewer.terminate();
    await app.close();
  }
});

test('Zoom media forwards a sole participant camera, keeps raw audio flowing, and clears it when it turns off or leaves', async () => {
  const { app, media } = await mediaApp();
  const controller = new AbortController();
  const stream = media.publish(options({ signal: controller.signal, receiveScreen: true, receiveCamera: true }));
  assert.ok(stream.screenVideoUrl);
  const offerResponse = await app.inject({ method: 'POST', url: pagePath(stream.pageUrl) + 'offer', headers: { 'content-type': 'text/plain' }, payload: offer });
  const screenListener = String(offerResponse.headers['x-screen-path']);
  const audioListener = String(offerResponse.headers['x-audio-path']);
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  const host = `ws://127.0.0.1:${address.port}`;
  const mixed = await open(host + new URL(stream.mixedAudioUrl).pathname);
  const video = await open(host + new URL(stream.screenVideoUrl).pathname);
  const viewer = await open(host + screenListener, { origin });
  const audio = await open(host + audioListener, { origin });
  try {
    mixed.send(JSON.stringify(participant('participant_events.join', 'one')));
    await flush(mixed);
    const camera = png('one-camera');
    const displayed = nextScreenFrame(viewer);
    const heard = nextBinary(audio);
    video.send(JSON.stringify(screen('bot-a', 'webcam', camera, 'one')));
    mixed.send(JSON.stringify(raw('bot-a', Buffer.from([1, 0, 255, 127]))));
    assert.deepEqual(await displayed, camera);
    assert.deepEqual(await heard, Buffer.from([1, 0, 255, 127]));

    const cleared = nextScreenMessage(viewer);
    mixed.send(JSON.stringify(participant('participant_events.webcam_off', 'one')));
    assert.equal(await cleared, 'clear');
    video.send(JSON.stringify(screen('bot-a', 'webcam', png('late-frame'), 'one')));
    await noScreenMessage(viewer);

    mixed.send(JSON.stringify(participant('participant_events.webcam_on', 'one')));
    await flush(mixed);
    const redisplayed = nextScreenFrame(viewer);
    video.send(JSON.stringify(screen('bot-a', 'webcam', camera, 'one')));
    assert.deepEqual(await redisplayed, camera);
    const left = nextScreenMessage(viewer);
    mixed.send(JSON.stringify(participant('participant_events.leave', 'one')));
    assert.equal(await left, 'clear');
  } finally {
    controller.abort();
    mixed.terminate(); video.terminate(); viewer.terminate(); audio.terminate();
    await app.close();
  }
});

test('Zoom media uses the sole active speaker camera in group calls and gives screen sharing priority', async () => {
  const { app, media } = await mediaApp();
  const controller = new AbortController();
  let permitted = true;
  const stream = media.publish(options({ signal: controller.signal, receiveScreen: true, receiveCamera: true, canSend: () => permitted }));
  assert.ok(stream.screenVideoUrl);
  const offerResponse = await app.inject({ method: 'POST', url: pagePath(stream.pageUrl) + 'offer', headers: { 'content-type': 'text/plain' }, payload: offer });
  const screenListener = String(offerResponse.headers['x-screen-path']);
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  const host = `ws://127.0.0.1:${address.port}`;
  const mixed = await open(host + new URL(stream.mixedAudioUrl).pathname);
  const video = await open(host + new URL(stream.screenVideoUrl).pathname);
  const viewer = await open(host + screenListener, { origin });
  try {
    mixed.send(JSON.stringify(participant('participant_events.join', 'alice')));
    mixed.send(JSON.stringify(participant('participant_events.join', 'bob')));
    await flush(mixed);
    video.send(JSON.stringify(screen('wrong-bot', 'webcam', png('wrong-bot'), 'alice')));
    video.send(JSON.stringify(screen('bot-a', 'webcam', png('unknown'), 'unknown')));
    video.send(JSON.stringify(screen('bot-a', 'webcam', png('no-focus'), 'alice')));
    await noScreenMessage(viewer);

    mixed.send(JSON.stringify(speech('participant_events.speech_on', 'alice', 'Alice', 1)));
    await flush(mixed);
    const alice = png('alice');
    const aliceDisplayed = nextScreenFrame(viewer);
    video.send(JSON.stringify(screen('bot-a', 'webcam', alice, 'alice')));
    assert.deepEqual(await aliceDisplayed, alice);

    const focusLost = nextScreenMessage(viewer);
    mixed.send(JSON.stringify(speech('participant_events.speech_on', 'bob', 'Bob', 2)));
    assert.equal(await focusLost, 'clear');
    video.send(JSON.stringify(screen('bot-a', 'webcam', png('old-focus'), 'alice')));
    await noScreenMessage(viewer);
    mixed.send(JSON.stringify(speech('participant_events.speech_off', 'alice', 'Alice', 2.5)));
    await flush(mixed);
    const bob = png('bob');
    const bobDisplayed = nextScreenFrame(viewer);
    video.send(JSON.stringify(screen('bot-a', 'webcam', bob, 'bob')));
    assert.deepEqual(await bobDisplayed, bob);

    mixed.send(JSON.stringify(participant('participant_events.screenshare_on', 'unknown')));
    await noScreenMessage(viewer);
    const screenStarted = nextScreenMessage(viewer);
    mixed.send(JSON.stringify(participant('participant_events.screenshare_on', 'alice')));
    assert.equal(await screenStarted, 'clear');
    video.send(JSON.stringify(screen('bot-a', 'webcam', png('before-first-screen-frame'), 'bob')));
    await noScreenMessage(viewer);
    const share = png('share');
    const shareDisplayed = nextScreenFrame(viewer);
    video.send(JSON.stringify(screen('bot-a', 'screenshare', share, 'alice')));
    assert.deepEqual(await shareDisplayed, share);
    video.send(JSON.stringify(screen('bot-a', 'webcam', png('camera-during-share'), 'bob')));
    await noScreenMessage(viewer);

    mixed.send(JSON.stringify(participant('participant_events.screenshare_off', 'alice')));
    await flush(mixed);
    const bobAgain = png('bob-again');
    const bobAgainDisplayed = nextScreenFrame(viewer);
    video.send(JSON.stringify(screen('bot-a', 'webcam', bobAgain, 'bob')));
    assert.deepEqual(await bobAgainDisplayed, bobAgain);

    permitted = false;
    video.send(JSON.stringify(screen('bot-a', 'webcam', png('not-permitted'), 'bob')));
    await noScreenMessage(viewer);
  } finally {
    controller.abort();
    mixed.terminate(); video.terminate(); viewer.terminate();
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

test('Zoom media lists who is in the call, and a reconnect does not empty the list', async () => {
  const { app, media } = await mediaApp();
  const controller = new AbortController();
  const lists: string[][] = [];
  const audiences: string[] = [];
  const stream = media.publish(options({ signal: controller.signal, onPeople: (names) => lists.push(names), onAudience: (mode) => audiences.push(mode) }));
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  const path = `ws://127.0.0.1:${address.port}` + new URL(stream.mixedAudioUrl).pathname;
  const person = (event: string, id: string, name?: string) =>
    JSON.stringify({ event: 'participant_events.' + event, data: { bot: { id: 'bot-a' }, data: { participant: { id, name }, timestamp: { relative: 1 } } } });
  const sockets: WebSocket[] = [];
  const connect = async () => { const socket = await open(path); sockets.push(socket); return socket; };
  const say = async (socket: WebSocket, ...events: string[]) => {
    for (const event of events) socket.send(event);
    const pong = once(socket, 'pong'); socket.ping(); await pong;
  };
  try {
    const first = await connect();
    await say(first, person('join', 'bot-a', 'Nora (AI)'), person('join', '1', 'Alice'), person('join', '2'), person('update', '2', 'Bob'));
    assert.deepEqual(lists, [['Alice'], ['Alice', 'Unnamed'], ['Alice', 'Bob']]);
    await say(first, person('leave', '1'), person('speech_on', '2', 'Bobby'), person('speech_off', '2', 'Bobby'));
    assert.deepEqual(lists.slice(3), [['Bob'], ['Bobby']]);
    assert.equal(audiences.at(-1), 'one-on-one');
    const closed = once(first, 'close'); first.terminate(); await closed;
    const second = await connect();
    assert.equal(audiences.at(-1), 'team', 'somebody may have come unseen');
    await say(second, person('join', '3', 'Carol'));
    assert.deepEqual(lists.at(-1), ['Bobby', 'Carol'], 'Recall names only the newcomer');
    await say(second, person('join', '2', 'Bobby'), person('leave', '3'));
    assert.deepEqual(lists.at(-1), ['Bobby'], 'or everyone again');
    assert.equal(audiences.at(-1), 'one-on-one');
  } finally {
    controller.abort();
    for (const socket of sockets) socket.terminate();
    await app.close();
  }
});

test('Zoom media forwards timed participant speaker signals without treating names as identities', async () => {
  const { app, media } = await mediaApp();
  const controller = new AbortController();
  const signals: Array<{ id: string; name?: string; active: boolean; atMs: number; receivedAtMs?: number; occurredAtMs?: number }> = [];
  const stream = media.publish(options({ signal: controller.signal, onSpeaker: (signal) => signals.push(signal) }));
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  const source = await open(`ws://127.0.0.1:${address.port}` + new URL(stream.mixedAudioUrl).pathname);
  try {
    source.send(JSON.stringify(speech('participant_events.speech_on', 'first', 'Alice', 4.25, new Date(Date.now() - 2_000).toISOString())));
    source.send(JSON.stringify(speech('participant_events.speech_off', 'first', 'Alice', 6)));
    source.send(JSON.stringify(speech('participant_events.speech_on', 'second', 'Alice', 6, new Date(Date.now() + 60_000).toISOString())));
    source.send(JSON.stringify(speech('participant_events.speech_on', 'bad', 'line\nbreak', 7)));
    const pong = once(source, 'pong'); source.ping(); await pong;
    assert.deepEqual(signals.map(({ id, name, active, atMs }) => ({ id, ...(name ? { name } : {}), active, atMs })), [
      { id: 'first', name: 'Alice', active: true, atMs: 4250 },
      { id: 'first', name: 'Alice', active: false, atMs: 6000 },
      { id: 'second', name: 'Alice', active: true, atMs: 6000 },
      { id: 'bad', active: true, atMs: 7000 },
    ]);
    const [late, , ahead] = signals;
    assert.ok(Math.abs(late!.receivedAtMs! - late!.occurredAtMs! - 2_000) < 500, 'an event says how late it came');
    assert.equal(ahead!.occurredAtMs, undefined, 'a clock that disagrees is not used');
  } finally {
    controller.abort();
    source.terminate();
    await app.close();
  }
});

test('Zoom media delivers visible and bot-directed chat without replaying, speaking, or trusting names', async () => {
  const { app, media } = await mediaApp();
  const controller = new AbortController();
  const chats: Array<{ participantId: string; name?: string; text: string; to: string }> = [];
  const left: string[] = [];
  let authorized = false;
  const stream = media.publish(options({
    signal: controller.signal,
    canSend: () => authorized,
    onChat: (message) => chats.push(message),
    onParticipantLeave: (id) => left.push(id),
  }));
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  const source = await open(`ws://127.0.0.1:${address.port}` + new URL(stream.mixedAudioUrl).pathname);
  try {
    const visible = chat('123', ' Alice ', '  exact chat  ', 'everyone', 'chat-1');
    source.send(JSON.stringify(chat('123', 'Alice', 'before approval', 'everyone', 'before')));
    const ready = once(source, 'pong'); source.ping(); await ready;
    assert.equal(chats.length, 0);
    authorized = true;
    source.send(JSON.stringify(chat('everyone', 'Bob', 'invalid DM recipient', 'only_bot', 'bad')));
    source.send(JSON.stringify({ event: 'participant_events.chat_message', data: { bot: { id: 'bot-a' } } }));
    source.send(JSON.stringify(visible));
    source.send(JSON.stringify(visible));
    source.send(JSON.stringify(chat('456', 'Bob', 'private request', 'only_bot', 'chat-2')));
    source.send(JSON.stringify(chat('789', 'Mallory', 'wrong audience', 'host', 'chat-3')));
    source.send(JSON.stringify(participant('participant_events.leave', '456')));
    const pong = once(source, 'pong'); source.ping(); await pong;
    assert.deepEqual(chats, [
      { participantId: '123', name: 'Alice', text: '  exact chat  ', to: 'everyone' },
      { participantId: '456', name: 'Bob', text: 'private request', to: 'only_bot' },
    ]);
    assert.deepEqual(left, ['456']);
    source.send(JSON.stringify(participant('participant_events.join', '123')));
    source.close();
    await once(source, 'close');
    await wait(50);
    assert.deepEqual(left, ['456'], 'Recall reconnecting is not a departure');
  } finally {
    controller.abort();
    source.terminate();
    await app.close();
  }
});

test('Zoom reuses meeting-local names unless the roster or another speaker makes them ambiguous', async () => {
  const { app, media } = await mediaApp();
  const controller = new AbortController();
  const labels: Array<string | undefined> = [];
  const signals: Array<[string, string | undefined, boolean]> = [];
  const stream = media.publish(options({
    signal: controller.signal,
    onAudience: (_, sole) => labels.push(sole?.name),
    onSpeaker: ({ id, name, active }) => signals.push([id, name, active]),
  }));
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  const source = await open(`ws://127.0.0.1:${address.port}` + new URL(stream.mixedAudioUrl).pathname);
  try {
    const send = (event: string, id: number, name: string | null, relative: number) =>
      source.send(JSON.stringify({ event: 'participant_events.' + event, data: { bot: { id: 'bot-a' },
        data: { participant: { id, name }, timestamp: { relative } } } }));
    send('join', 1, ' Alice ', 0);
    send('update', 1, null, 0.5);
    send('speech_on', 1, null, 1);
    send('update', 1, 'Alice Li', 2);
    send('speech_on', 2, null, 3);
    send('join', 2, 'Bob', 4);
    send('speech_off', 1, null, 5);
    send('speech_off', 2, null, 6);
    send('leave', 1, null, 7);
    send('update', 1, 'stale', 8);
    send('join', 1, null, 9);
    send('speech_on', 1, null, 10);
    const pong = once(source, 'pong'); source.ping(); await pong;
    assert.deepEqual(labels, [undefined, 'Alice', 'Alice Li', undefined, undefined, 'Bob', undefined]);
    assert.deepEqual(signals, [
      ['1', 'Alice', true], ['1', 'Alice Li', true], ['2', undefined, true], ['2', 'Bob', true],
      ['1', 'Alice Li', false], ['2', 'Bob', false], ['1', undefined, true],
    ]);
  } finally {
    controller.abort();
    source.terminate();
    await app.close();
  }
});

test('Recall retains the exit reason when cleanup completes between polls', async () => {
  const changes: Array<{ code: string; sub_code?: string | null }> = [];
  const recall = createRecall({
    apiKey: 'recall-private', region: 'ap-northeast-1',
    fetchImpl: async () => Response.json({ status_changes: changes }),
  });
  await assert.rejects(recall.status('bot-1'), /Unknown Recall bot status/);
  changes.push({ code: 'in_waiting_room' }, { code: 'call_ended', sub_code: 'timeout_exceeded_waiting_room' });
  const exit = { code: 'call_ended', subCode: 'timeout_exceeded_waiting_room' };
  assert.deepEqual(await recall.status('bot-1'), exit);
  changes.push({ code: 'done', sub_code: null });
  assert.deepEqual(await recall.status('bot-1'), exit);
  changes.push({ code: 'media_expired' });
  assert.deepEqual(await recall.status('bot-1'), exit);
  changes.push({ code: 'in_call_recording' });
  assert.equal((await recall.status('bot-1')).code, 'in_call_recording');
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
    'audio_mixed_raw.data', 'participant_events.join', 'participant_events.update', 'participant_events.leave',
    'participant_events.speech_on', 'participant_events.speech_off', 'participant_events.chat_message',
  ] }]);
  assert.deepEqual(body.recording_config.participant_events, {});
  assert.equal(body.recording_config.audio_mixed_mp3, null);
  assert.equal(body.recording_config.video_mixed_mp4, null);
});

function raw(botId: string, pcm: Buffer) {
  return { event: 'audio_mixed_raw.data', data: { bot: { id: botId }, data: { buffer: pcm.toString('base64') } } };
}

function participant(event: 'participant_events.join' | 'participant_events.leave' | 'participant_events.webcam_on' | 'participant_events.webcam_off' | 'participant_events.screenshare_on' | 'participant_events.screenshare_off', id: string) {
  return { event, data: { bot: { id: 'bot-a' }, data: { participant: { id } } } };
}

function speech(event: 'participant_events.speech_on' | 'participant_events.speech_off', id: string, name: string, relative: number, absolute?: string) {
  return { event, data: { bot: { id: 'bot-a' }, data: { participant: { id, name }, timestamp: { relative, absolute } } } };
}

function chat(id: string, name: string, text: string, to: string, eventId: string) {
  return { event: 'participant_events.chat_message', data: { bot: { id: 'bot-a' }, data: {
    id: eventId, participant: { id, name }, timestamp: { absolute: '2026-12-26T00:00:00.000Z' }, data: { text, to },
  } } };
}

function screen(botId: string, type: 'webcam' | 'screenshare', png: Buffer, participantId?: string) {
  return { event: 'video_separate_png.data', data: { bot: { id: botId }, data: { type, buffer: png.toString('base64'), ...(participantId ? { participant: { id: participantId } } : {}) } } };
}

function png(text: string) {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(text)]);
}

test('Recall only subscribes to separate video when requested and never stops the voice camera', async () => {
  const calls: Array<{ method: string; url: string; body: string }> = [];
  const recall = createRecall({
    apiKey: 'recall-private', region: 'ap-northeast-1',
    fetchImpl: async (url, init) => {
      calls.push({ method: init!.method!, url: String(url), body: String(init!.body) });
      if (String(url).endsWith('output_media/')) return new Response(null, { status: 200 });
      return Response.json({ id: 'bot_1' });
    },
  });
  const input = { meetingUrl: 'https://zoom.us/j/123456789', displayName: 'Nora', minutes: 60,
    pageUrl: origin + '/webhooks/zoom/voice/', mixedAudioUrl: 'wss://meet.example.com/webhooks/zoom/audio' };
  const screenVideoUrl = 'wss://meet.example.com/webhooks/zoom/input/screen';
  await recall.join(input);
  assert.equal(JSON.parse(calls[0]!.body).recording_config.video_separate_png, undefined);
  await recall.join({ ...input, screenVideoUrl });
  const config = JSON.parse(calls[1]!.body).recording_config;
  assert.deepEqual(config.video_separate_png, {});
  assert.equal(config.video_mixed_layout, 'gallery_view_v2');
  assert.equal(config.retention, null);
  assert.deepEqual(config.realtime_endpoints[0].events.slice(-4), [
    'participant_events.webcam_on', 'participant_events.webcam_off',
    'participant_events.screenshare_on', 'participant_events.screenshare_off',
  ]);
  assert.deepEqual(config.realtime_endpoints[1], { type: 'websocket', url: screenVideoUrl, events: ['video_separate_png.data'] });
  const url = origin + '/webhooks/zoom/one/present';
  await recall.present('bot_1', url);
  await recall.stopPresenting('bot_1');
  const path = 'https://ap-northeast-1.recall.ai/api/v1/bot/bot_1/output_media/';
  assert.deepEqual(calls.slice(2).map(call => ({ ...call, body: JSON.parse(call.body) })), [
    { method: 'POST', url: path, body: { screenshare: { kind: 'webpage', config: { url } } } },
    { method: 'DELETE', url: path, body: { screenshare: true } },
  ]);
});

test('Recall sends a Zoom chat message without requiring a JSON response', async () => {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const recall = createRecall({
    apiKey: 'recall-private', region: 'ap-northeast-1',
    fetchImpl: async (url, init) => {
      requests.push({ url: String(url), init: init! });
      return new Response(null, { status: 200 });
    },
  });
  await recall.sendChat('bot_1', 'https://example.com/build/42', 'everyone');
  await recall.sendChat('bot_1', 'private detail', '16778240');
  await assert.rejects(recall.sendChat('bot_1', 'invalid', 'host'), /recipient/);
  assert.deepEqual(requests.map(({ url, init }) => ({
    url, method: init.method, body: JSON.parse(String(init.body)),
  })), [
    {
      url: 'https://ap-northeast-1.recall.ai/api/v1/bot/bot_1/send_chat_message/', method: 'POST',
      body: { to: 'everyone', message: 'https://example.com/build/42' },
    },
    {
      url: 'https://ap-northeast-1.recall.ai/api/v1/bot/bot_1/send_chat_message/', method: 'POST',
      body: { to: '16778240', message: 'private detail' },
    },
  ]);
});
