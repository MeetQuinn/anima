import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocketServer } from 'ws';

import { captureBrowser } from '../zoom/browser-capture.js';
import { fakeChrome as chrome } from './helpers/chrome.js';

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

test('With two pages drawing, the room sees only the one that came to the front last', async (t) => {
  const browser = await chrome(t);
  const pictures: string[] = [];
  const meeting = new AbortController();
  const share = captureBrowser(browser.address, meeting.signal, jpeg => pictures.push(String(jpeg)));
  const ended = assert.rejects(share);
  const moving = setInterval(() => { for (const tab of ['a', 'b']) if (browser.watched().includes('session-' + tab)) browser.draw(tab, tab + Math.random()); }, 10);
  const seen = async () => {
    pictures.length = 0;
    await t.waitFor(() => assert.ok(pictures.length >= 5), { timeout: 3000 });
    return [...new Set(pictures.map(picture => picture[0]))].join('');
  };
  try {
    await t.waitFor(() => assert.equal(pictures.length > 0, true), { timeout: 2000 });
    assert.equal(await seen(), 'a');
    // A popup draws beside the page that opened it.
    browser.openTab('b');
    await t.waitFor(() => assert.equal(pictures.at(-1)?.[0], 'b'), { timeout: 2000 });
    assert.equal(await seen(), 'b');
    // A tab in the same window goes to the back instead.
    browser.front('b', false);
    await t.waitFor(() => assert.equal(pictures.at(-1)?.[0], 'a'), { timeout: 2000 });
    assert.equal(await seen(), 'a');
    browser.front('b', true);
    await t.waitFor(() => assert.equal(pictures.at(-1)?.[0], 'b'), { timeout: 2000 });
  } finally { clearInterval(moving); }
  await wait(150);
  // The page behind it stands still, and is shown again all the same.
  browser.draw('a', 'a still');
  browser.closeTab('b');
  await t.waitFor(() => assert.equal(pictures.at(-1), 'a still'), { timeout: 2000 });
  meeting.abort();
  await ended;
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
  await wait(150);
  assert.deepEqual(pictures, ['a1']);
});
