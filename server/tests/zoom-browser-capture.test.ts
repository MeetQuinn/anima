import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { WebSocketServer, type WebSocket } from 'ws';

import { captureBrowser } from '../zoom/browser-capture.js';

type Request = { id: number; method: string; params: Record<string, unknown>; sessionId?: string };

/** As much of Chrome's debugging protocol as a share needs. */
async function chrome(t: test.TestContext, commandLine = '/opt/chrome --headless=new --remote-debugging-port=0') {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  t.after(() => { for (const socket of server.clients) socket.terminate(); server.close(); });
  const requests: Request[] = [];
  let socket: WebSocket | undefined;
  const emit = (method: string, params: object, sessionId?: string) => socket!.send(JSON.stringify({ method, params, sessionId }));
  const openTab = (targetId: string, type = 'page') => emit('Target.targetCreated', { targetInfo: { targetId, type } });
  server.on('connection', connected => {
    socket = connected;
    connected.on('message', data => {
      const request = JSON.parse(String(data)) as Request;
      requests.push(request);
      const result = request.method === 'SystemInfo.getInfo' ? { commandLine }
        : request.method === 'Target.attachToTarget' ? { sessionId: 'session-' + String(request.params.targetId) } : {};
      connected.send(JSON.stringify({ id: request.id, result }));
      if (request.method === 'Target.setDiscoverTargets') {
        openTab('a');
        openTab('worker', 'service_worker');
      }
    });
  });
  return {
    address: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/devtools/browser/a1`,
    requests, openTab,
    quit: () => socket!.close(),
    draw: (tab: string, picture: string) =>
      emit('Page.screencastFrame', { sessionId: 7, data: Buffer.from(picture).toString('base64') }, 'session-' + tab),
    watched: () => requests.filter(({ method }) => method === 'Page.startScreencast').map(({ sessionId }) => sessionId),
  };
}

test('A share follows every tab, sends the newest picture and ends with the browser', async (t) => {
  const browser = await chrome(t);
  const pictures: string[] = [];
  const share = captureBrowser(browser.address, new AbortController().signal, jpeg => pictures.push(String(jpeg)));
  const ended = assert.rejects(share, /The shared browser closed/);
  await t.waitFor(() => assert.deepEqual(browser.watched(), ['session-a']));
  for (const picture of ['a1', 'a2', 'a3']) browser.draw('a', picture);
  await t.waitFor(() => assert.deepEqual(pictures, ['a1', 'a3']), { timeout: 2000 });
  // Chrome stops sending unless each picture is acknowledged.
  assert.equal(browser.requests.filter(({ method, sessionId }) => method === 'Page.screencastFrameAck' && sessionId === 'session-a').length, 3);

  browser.openTab('b');
  await t.waitFor(() => assert.deepEqual(browser.watched(), ['session-a', 'session-b']));
  browser.draw('b', 'b1');
  await t.waitFor(() => assert.equal(pictures.at(-1), 'b1'), { timeout: 2000 });
  browser.quit();
  await ended;
  assert.deepEqual([...new Set(browser.requests.map(({ method }) => method))].sort(), [
    'Page.enable', 'Page.screencastFrameAck', 'Page.startScreencast', 'SystemInfo.getInfo', 'Target.attachToTarget', 'Target.setDiscoverTargets',
  ], 'a share only watches');
});

test('A browser with a window is refused before any tab is seen', async (t) => {
  const browser = await chrome(t, '/Applications/Chrome --user-data-dir=/tmp/no--headless --remote-debugging-port=9222');
  await assert.rejects(captureBrowser(browser.address, new AbortController().signal, () => assert.fail('no picture')), /has a window/);
  assert.deepEqual(browser.requests.map(({ method }) => method), ['SystemInfo.getInfo']);
});

test('A share says when no browser answers, and lets go of the browser when it stops', async (t) => {
  const gone = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(gone, 'listening');
  const { port } = gone.address() as AddressInfo;
  gone.close();
  await once(gone, 'close');
  await assert.rejects(captureBrowser(`ws://127.0.0.1:${port}/devtools/browser/a1`, new AbortController().signal, () => {}), /No browser answers/);

  const browser = await chrome(t);
  const meeting = new AbortController();
  const pictures: string[] = [];
  const share = captureBrowser(browser.address, meeting.signal, jpeg => pictures.push(String(jpeg)));
  await t.waitFor(() => assert.equal(browser.watched().length, 1));
  browser.draw('a', 'a1');
  browser.draw('a', 'a2');
  await t.waitFor(() => assert.deepEqual(pictures, ['a1']));
  meeting.abort();
  await assert.rejects(share);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.deepEqual(pictures, ['a1']);
});
