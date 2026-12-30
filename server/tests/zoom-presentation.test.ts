import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import Fastify from 'fastify';
import { WebSocket } from 'ws';
import { ZoomError } from '../zoom/invite.js';
import { ZoomMedia } from '../zoom/media.js';
import { MeetingPresentation } from '../zoom/presentation.js';
import type { ScreenTarget } from '../zoom/screen-capture.js';

const origin = 'https://meet.example.com';
const window = { kind: 'window', id: 42 } as const;
const browser = { kind: 'browser', address: 'ws://127.0.0.1:9222/devtools/browser/a1' } as const;
const firstFrame = Buffer.from('test jpeg');

async function fixture(access: 'off' | 'windows' | 'displays', body: (context: {
  presentation: MeetingPresentation;
  meeting: AbortController;
  calls: string[];
  pictures: Array<string | undefined>;
  sharing: boolean[];
  posted: () => Promise<void>;
  page: () => Promise<string>;
  viewer: () => Promise<{ first: Buffer; socket: WebSocket }>;
  fault: { stop: boolean; capture: boolean; post?: Promise<void>; delete?: Promise<void>; endCapture?: () => void; send?: (data: Buffer) => void };
}) => Promise<void>) {
  const media = new ZoomMedia();
  const app = Fastify();
  media.register(app);
  const host = (await app.listen({ host: '127.0.0.1', port: 0 })).replace('http:', 'ws:');
  const meeting = new AbortController();
  const calls: string[] = [];
  const pictures: Array<string | undefined> = [];
  const sharing: boolean[] = [];
  const fault: { stop: boolean; capture: boolean; post?: Promise<void>; delete?: Promise<void>; endCapture?: () => void; send?: (data: Buffer) => void } = { stop: false, capture: false };
  let path = '';
  const capture = async (source: string, signal: AbortSignal, send: (data: Buffer) => void) => {
    calls.push('capture-' + source);
    if (fault.capture) throw new ZoomError('Window unavailable');
    fault.send = send;
    send(firstFrame);
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => {
        calls.push('abort');
        resolve();
      });
      fault.endCapture = () => reject(new ZoomError('The shared window or display closed.'));
    });
  };
  const presentation = new MeetingPresentation({
    signal: meeting.signal, publicUrl: origin, output: media.output, localPresentation: access, botId: 'bot-a',
    onPicture: jpeg => pictures.push(jpeg && String(jpeg)), onSharing: on => sharing.push(on),
    recall: {
      async present(bot, page) {
        assert.equal(bot, 'bot-a');
        assert.equal(new URL(page).origin, origin);
        path = new URL(page).pathname;
        calls.push('post');
        await fault.post;
      },
      async stopPresenting(bot) {
        assert.equal(bot, 'bot-a');
        calls.push('delete');
        await fault.delete;
        if (fault.stop) throw Error('secret');
      },
    },
  }, {
    async listScreenSources() {
      calls.push('list');
      return { windows: [{ id: 42, title: 'demo', app: 'Browser', onScreen: true }], displays: [{ id: 1, width: 1920, height: 1080 }] };
    },
    captureScreen(target: ScreenTarget, signal: AbortSignal, send: (data: Buffer) => void) {
      return capture(target.kind + target.id, signal, send);
    },
    captureBrowser(address: string, signal: AbortSignal, send: (data: Buffer) => void) {
      return capture(address, signal, send);
    },
  });
  // Recall has the request, and has not opened the page yet.
  const posted = async () => { while (!path) await setImmediate(); };
  const page = async () => {
    const response = await app.inject({ url: path });
    return response.body;
  };
  const viewer = async () => {
    assert.match(path, /^\/webhooks\/zoom\/[\w-]{43}\/present$/);
    assert.equal((await app.inject({ method: 'HEAD', url: path })).statusCode, 204);
    const response = await app.inject({ url: path });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.match(String(response.headers['permissions-policy']), /microphone=\(\)/);
    assert.doesNotMatch(response.body, /getUserMedia|iframe/);
    assert.equal((await app.inject({ url: path })).statusCode, 404);
    const listener = response.body.match(/\/webhooks\/zoom\/[\w-]{43}\/frames/)![0];
    const foreign = new WebSocket(host + listener, { origin: 'https://foreign.example.com' });
    await assert.rejects(once(foreign, 'open'), /403/);
    const socket = new WebSocket(host + listener, { origin });
    const [first] = await once(socket, 'message');
    const duplicate = new WebSocket(host + listener, { origin });
    await assert.rejects(once(duplicate, 'open'), /404/);
    return { first, socket };
  };
  try { await body({ presentation, calls, pictures, sharing, meeting, posted, page, viewer, fault }); } finally {
    meeting.abort();
    await app.close();
  }
}

test('Window-only sharing lists allowed sources, streams a static initial frame, and revokes on stop', () =>
  fixture('windows', async ({ presentation, calls, posted, viewer }) => {
    const list = await presentation.run({ kind: 'list' });
    assert.deepEqual(list.displays, []);
    assert.equal(list.windows?.[0]?.id, 42);
    await assert.rejects(presentation.run({ kind: 'display', id: 1 }), /individual windows/);
    const start = presentation.run(window);
    await posted();
    assert.deepEqual(presentation.snapshot, { state: 'starting', source: 'window', id: 42 });
    await assert.rejects(presentation.run(browser), /Stop the current/);
    const { first, socket } = await viewer();
    assert.deepEqual(await start, { state: 'sharing', source: 'window', id: 42 });
    assert.deepEqual(first, firstFrame);
    assert.equal((await presentation.run({ kind: 'status' })).state, 'sharing');
    const closed = once(socket, 'close');
    assert.deepEqual(await presentation.run({ kind: 'stop' }), { state: 'idle' });
    await closed;
    assert.deepEqual(calls, ['list', 'capture-window42', 'post', 'abort', 'delete']);
  }));

test('An agent shows its own browser with Mac access off, and a still page keeps its newest picture', () =>
  fixture('off', async ({ presentation, calls, pictures, sharing, fault, posted, viewer }) => {
    await assert.rejects(presentation.run({ kind: 'list' }), /Present from this Mac/);
    await assert.rejects(presentation.run(window), /Present from this Mac/);
    const start = presentation.run(browser);
    await posted();
    // Nobody is looking yet. The page moves on, then stands still.
    fault.send!(Buffer.from('older'));
    fault.send!(Buffer.from('newer'));
    assert.deepEqual(sharing, [], 'the voice hears of it once the picture is on its way');
    const { first, socket } = await viewer();
    assert.deepEqual(await start, { state: 'sharing', source: 'browser' });
    assert.deepEqual(sharing, [true]);
    assert.equal(String(first), 'newer');
    // A new page in the browser on show is no new share. Another browser is.
    assert.deepEqual(await presentation.run(browser), { state: 'sharing', source: 'browser' });
    await assert.rejects(presentation.run({ ...browser, address: browser.address + '2' }), /Stop the current/);
    const last = new Promise<void>(resolve => {
      socket.on('message', (data, binary) => { if (binary && String(data) === 'frame 50') resolve(); });
    });
    for (let i = 1; i <= 50; i++) fault.send!(Buffer.from('frame ' + i));
    await last;
    await presentation.run({ kind: 'stop' });
    assert.deepEqual(calls, ['capture-' + browser.address, 'post', 'abort', 'delete']);
    assert.deepEqual([pictures[0], pictures.at(-2), pictures.at(-1)], ['test jpeg', 'frame 50', undefined], 'the voice sees what the room sees');
    assert.deepEqual(sharing, [true, false]);
  }));

test('Viewer loss stops the output', (t) =>
  fixture('off', async ({ presentation, calls, sharing, posted, viewer }) => {
    const start = presentation.run(browser);
    await posted();
    const { socket } = await viewer();
    await start;
    socket.close();
    await once(socket, 'close');
    await t.waitFor(() => assert.equal(presentation.snapshot.state, 'failed'), { timeout: 2000 });
    assert.deepEqual(calls.slice(1), ['post', 'abort', 'delete']);
    assert.deepEqual(sharing, [true, false]);
  }));

test('A late start cannot override stop. A failed remote stop is retriable and local capture ends immediately', () =>
  fixture('displays', async ({ presentation, calls, fault, page }) => {
    let release!: () => void;
    fault.post = new Promise(resolve => { release = resolve; });
    fault.stop = true;
    const start = presentation.run({ kind: 'display', id: 1 });
    await setImmediate();
    const stopping = presentation.run({ kind: 'stop' });
    assert.deepEqual(calls, ['capture-display1', 'post', 'abort']);
    assert.equal(await page(), '');
    release();
    await Promise.all([assert.rejects(start, /cancelled/), assert.rejects(stopping, /Retry stop/)]);
    assert.doesNotMatch(JSON.stringify(presentation.snapshot), /secret/);
    fault.stop = false;
    assert.equal((await presentation.run({ kind: 'stop' })).state, 'idle');
    assert.deepEqual(calls, ['capture-display1', 'post', 'abort', 'delete', 'delete']);
  }));

test('Source errors never start output, and leaving cancels a replacement without waiting on Recall', () =>
  fixture('windows', async ({ presentation, meeting, calls, fault, posted, page }) => {
    fault.capture = true;
    await assert.rejects(presentation.run(window), /Window unavailable/);
    assert.deepEqual(calls, ['capture-window42']);
    fault.capture = false;
    const start = presentation.run(window);
    await posted();
    meeting.abort();
    await assert.rejects(start, /cancelled/);
    assert.equal(await page(), '');
    assert.deepEqual(calls.slice(-3), ['capture-window42', 'post', 'abort']);
    await assert.rejects(presentation.run(browser), /meeting has ended/);
  }));

test('Whoever shares learns why the picture never reached Zoom', (t) =>
  fixture('windows', async ({ presentation, fault, posted, calls }) => {
    const closed = assert.rejects(presentation.run(window), /window or display closed/);
    await posted();
    let deleted!: () => void;
    fault.delete = new Promise(resolve => { deleted = resolve; });
    fault.endCapture!();
    await closed;
    assert.deepEqual(calls, ['capture-window42', 'post', 'abort', 'delete']);

    t.mock.timers.enable({ apis: ['setTimeout'] });
    const unopened = assert.rejects(presentation.run(browser), /did not open the shared screen in time/);
    await setImmediate();
    assert.equal(calls.length, 4, 'a new share waits until the failed one is gone from Zoom');
    deleted();
    while (calls.length < 6) await setImmediate();
    t.mock.timers.tick(20_000);
    await unopened;
    await setImmediate();
    assert.deepEqual(presentation.snapshot, { state: 'failed', error: 'Recall did not open the shared screen in time. Try again.' });
    assert.deepEqual(calls.slice(4), ['capture-' + browser.address, 'post', 'abort', 'delete']);
  }));
