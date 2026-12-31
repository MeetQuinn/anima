import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';

import { registerZoomCommands } from '../tools/zoom-cli.js';
import { openPage, pageSession } from '../tools/zoom-page.js';
import { startZoomBridge } from '../zoom/bridge.js';
import { ZoomError } from '../zoom/invite.js';
import { fakeChrome } from './helpers/chrome.js';

interface Tab { targetId: string; url: string; scroll: number }
interface State { asked: string[]; tabs: Tab[]; front?: string; session?: string; idle?: string }

// Stands in for agent-browser. The tabs are the fake Chrome's, in a file they both use.
const FAKE_AGENT_BROWSER = `#!${process.execPath}
const fs = require('node:fs');
const file = process.env.ANIMA_HOME + '/browser.json';
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const [action, value] = process.argv.slice(process.argv.lastIndexOf('false') + 1);
const launched = !state.tabs.length;
state.asked.push([action, value].filter(Boolean).join(' '));
state.session = process.argv[3];
state.idle = process.env.AGENT_BROWSER_IDLE_TIMEOUT_MS;
let data = {}, error;
if (action === 'get' && launched) error = 'Browser not launched';
else {
  if (launched) { state.tabs.push({ targetId: 'first', url: 'about:blank', scroll: 0 }); state.front = 'first'; }
  if (action === 'open') state.tabs.find(tab => tab.targetId === state.front).url = value;
  if (action === 'tab' && value !== 'list') state.front = value;
  data = { lifecycle: { launched }, cdpUrl: process.env.FAKE_CHROME, tabs: state.tabs.map(tab => ({ ...tab, active: tab.targetId === state.front })) };
}
fs.writeFileSync(file, JSON.stringify(state));
console.log(JSON.stringify(error ? { success: false, error, data: null } : { success: true, error: null, data }));
process.exit(error ? 1 : 0);
`;

async function meeting(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-page-'));
  const file = join(home, 'browser.json');
  const state = () => JSON.parse(readFileSync(file, 'utf8')) as State;
  const change = (edit: (state: State) => void) => { const now = state(); edit(now); writeFileSync(file, JSON.stringify(now)); };
  writeFileSync(file, JSON.stringify({ asked: [], tabs: [] }));
  /** Addresses that answer with an error from now on. */
  const broken = new Set<string>();
  let tabs = 0;
  const chrome = await fakeChrome(t, undefined, ({ method, params, sessionId }, emit) => {
    const targetId = sessionId?.slice('session-'.length) ?? String(params.targetId);
    const url = String(params.url);
    if (method === 'Target.createTarget') {
      assert.equal(params.background, true, 'the room keeps looking at the page it has');
      change(({ tabs: open }) => { open.push({ targetId: `tab${++tabs}`, url, scroll: 0 }); });
      return { targetId: `tab${tabs}` };
    }
    if (method === 'Target.closeTarget') change(now => { now.tabs = now.tabs.filter(tab => tab.targetId !== targetId); });
    if (method === 'Browser.close') change(now => { now.tabs = []; });
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { loaderId: 'blank' } } };
    if (method === 'Page.navigate') {
      if (url.includes('silent')) return undefined;
      if (url.includes('nowhere')) return { errorText: 'net::ERR_NAME_NOT_RESOLVED' };
      change(now => { now.tabs.find(tab => tab.targetId === targetId)!.url = url; });
      if (!url.includes('slow')) emit('Page.lifecycleEvent', { name: 'load', frameId: targetId, loaderId: 'page' }, sessionId);
    }
    if (method === 'Runtime.evaluate') {
      const expression = String(params.expression);
      const tab = state().tabs.find(({ targetId: id }) => id === targetId)!;
      const place = /^scrollTo\(0,(\d+)\)/.exec(expression)?.[1];
      if (place) change(now => { now.tabs.find(({ targetId: id }) => id === targetId)!.scroll = Number(place); });
      return { result: { value: expression.startsWith('scrollX') ? `0,${tab.scroll}`
        : { title: 'A page', url: tab.url.includes('dead-end') ? 'chrome-error://chromewebdata/' : tab.url, status: broken.has(tab.url) ? 500 : tab.url.includes('missing') ? 404 : 200, below: tab.url.includes('long') ? 300 : 0 } } };
    }
    return {};
  });
  const before = { ANIMA_HOME: process.env.ANIMA_HOME, ANIMA_AGENT_ID: process.env.ANIMA_AGENT_ID, PATH: process.env.PATH, FAKE_CHROME: process.env.FAKE_CHROME };
  await mkdir(join(home, 'bin'));
  await writeFile(join(home, 'bin', 'agent-browser'), FAKE_AGENT_BROWSER);
  await chmod(join(home, 'bin', 'agent-browser'), 0o755);
  Object.assign(process.env, { ANIMA_HOME: home, ANIMA_AGENT_ID: 'nora.test', PATH: join(home, 'bin'), FAKE_CHROME: chrome.address });
  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  const shared: unknown[] = [];
  const call = { sharing: false, over: false, ready: [] as string[] };
  const no = async () => { throw new Error('not in this test'); };
  const stop = await startZoomBridge({
    join: async () => ({ enabled: true, voice: 'bailin', localPresentation: 'off', meeting: null }) as never,
    status: no, setVoice: no, leave: no, context: no, say: no, chat: no, transcript: () => { throw new Error('not in this test'); },
    shareScreen: async (_agentId, command) => {
      if (command.kind === 'ready') {
        if (call.over) throw new ZoomError('This meeting has ended.', 409);
        call.ready.push(command.address);
      }
      if (command.kind === 'browser') { shared.push(command.address); call.sharing = true; }
      if (command.kind === 'stop') call.sharing = false;
      return call.sharing ? { state: 'sharing', source: 'browser' } : { state: 'idle' };
    },
  });
  t.after(async () => {
    await stop();
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await rm(home, { force: true, recursive: true });
  });
  const zoom = async (...args: string[]) => {
    const cli = new Command();
    registerZoomCommands(cli);
    await cli.parseAsync(['node', 'anima', 'zoom', ...args]);
  };
  return {
    home, output, shared, broken, call, state, change, zoom, address: chrome.address,
    page: (...args: string[]) => zoom('share-screen', ...args),
    onShow: () => state().tabs.find(tab => tab.targetId === state().front)!,
    write: (text: string) => t.mock.getter(process, 'stdin', () => Object.assign(Readable.from([Buffer.from(text)]), { isTTY: false })),
  };
}

test('Markdown becomes a board on show, and new text changes it in the same place', async (t) => {
  const { output, shared, state, change, onShow, address, page, write } = await meeting(t);
  write('# Plan <b>\n\n| Step | Who |\n|---|---|\n| Copy | Ana<br>Sam |\n\n- [x] done\n');
  await page('markdown');
  assert.deepEqual(shared, [address]);
  const session = pageSession('nora.test');
  assert.equal(state().session, session);
  assert.notEqual(session, pageSession('nora-test'), 'two agents never use the same browser');
  assert.ok(Number(state().idle) > 60 * 60_000, 'a board stays up for a whole call while nobody touches it');
  assert.match(output.join('\n'), new RegExp(`only the host may share[^]*On show: "A page"[^]*agent-browser --session ${session} scroll`));
  const file = fileURLToPath(onShow().url);
  const board = await readFile(file, 'utf8');
  assert.match(board, /^\uFEFF<!doctype html>/);
  assert.match(board, /<title>Plan &#60;b&#62;<\/title>/);
  assert.match(board, /<td>Ana<br>Sam<\/td>/);

  change(now => { now.tabs[0]!.scroll = 700; });
  write('# Plan B');
  await page('markdown');
  assert.match(await readFile(file, 'utf8'), /Plan B/);
  assert.equal(onShow().scroll, 700, 'people keep their place');
  assert.equal(state().tabs.length, 1, 'the page before it is gone');
  assert.equal(output.at(-3), 'The room sees the new page.');

  write('  <h1>Mine</h1><script>draw()</script>');
  await page('html');
  assert.equal(await readFile(file, 'utf8'), '\uFEFF  <h1>Mine</h1><script>draw()</script>', 'HTML stays as it was written');

  await page('stop');
  assert.equal(onShow().url, 'about:blank');
});

test('Tags in Markdown are shown as text, because they could blank the board or send the room to another website', async (t) => {
  const { onShow, page, write } = await meeting(t);
  write('# Mail\n\n<!-- only for me -->\n\nHello <meta http-equiv="refresh" content="0;url=https://other.example"> there\n\n<style>body { display: none }</style>\n\n<script>alert(1)</script>\n\npress <kbd><meta/http-equiv=refresh content="0;url=https:&#47;&#47;other.example">R &amp; D</kbd>\n');
  await page('markdown');
  const board = await readFile(fileURLToPath(onShow().url), 'utf8');
  const body = board.slice(board.indexOf('</style>'));
  assert.match(body, /Hello &#60;meta http-equiv=&#34;refresh&#34;/);
  assert.match(body, /&#60;style&#62;body/);
  assert.match(body, /press &#60;kbd&#62;&lt;meta\/http-equiv=refresh .*R &amp; D/);
  assert.doesNotMatch(body, /<meta|<style|only for me/);
  // Only the board's own script may run.
  const nonce = /script-src 'nonce-([\w-]+)'/.exec(board)?.[1];
  assert.deepEqual(body.match(/<script[^>]*>/g), [`<script nonce="${nonce}">`]);
});

test('A page is a website or a file, and a long one says that part of it is out of sight', async (t) => {
  const { home, output, onShow, address, page, write } = await meeting(t);
  await writeFile(join(home, 'plan.md'), '# From a file\n\n![](chart.png)');
  await page('markdown', join(home, 'plan.md'));
  const board = await readFile(fileURLToPath(onShow().url), 'utf8');
  assert.match(board, /From a file/);
  assert.ok(board.includes(`<base href="file://${home}/">`), 'pictures beside the file are found');
  await writeFile(join(home, 'long.html'), '<h1>Mine</h1>');
  await page('html', join(home, 'long.html'));
  assert.equal(onShow().url, `file://${home}/long.html`);
  assert.match(output.at(-2)!, /long\.html \(longer than the screen/);
  // Something on it never finishes loading. The rest is worth showing.
  await openPage('nora.test', address, { kind: 'url', address: 'https://example.com/slow' }, { site: 1000, load: 50 });
  assert.equal(onShow().url, 'https://example.com/slow');
  for (const wrong of [['url'], ['url', 'example.com'], ['url', '/tmp/plan.md']]) await assert.rejects(page(...wrong), /address that starts with https/);
  for (const wrong of ['/no/such/file.md', home]) await assert.rejects(page('markdown', wrong), /There is no file/);
  write(' \n');
  await assert.rejects(page('html'), /Write the HTML on stdin, or name a file/);
});

test('The room never gets a wrong page: nothing is shared, or it keeps the page it has', async (t) => {
  const { shared, broken, state, onShow, address, page } = await meeting(t);
  await assert.rejects(page('url', 'https://example.com/missing'), /answers with error 404/);
  assert.deepEqual(shared, []);

  await page('url', 'https://example.com/good');
  const good = onShow();
  const kept = () => {
    assert.deepEqual(onShow(), good);
    assert.deepEqual(state().tabs, [good], 'the failed page is gone');
  };
  await assert.rejects(page('url', 'https://example.com/missing'), /answers with error 404/);
  kept();
  await assert.rejects(page('url', 'https://nowhere.example'), /ERR_NAME_NOT_RESOLVED/);
  kept();
  await assert.rejects(page('url', 'https://example.com/dead-end'), /leads to a page that did not open/);
  kept();
  broken.add('https://example.com/good');
  await assert.rejects(page('url', 'https://example.com/good'), /answers with error 500/);
  kept();
  await assert.rejects(openPage('nora.test', address, { kind: 'url', address: 'https://example.com/silent' }, { site: 50, load: 50 }), /the site does not answer/);
  kept();
  assert.equal(shared.length, 1);
});

test('The browser starts when the agent joins, and closes at once if the call is over by then', async (t) => {
  const { home, output, call, state, address, zoom } = await meeting(t);
  await zoom('join', 'https://zoom.us/j/12345678901');
  assert.deepEqual(state().asked, ['tab list', 'set viewport', 'get cdp-url']);
  assert.deepEqual(call.ready, [address], 'the service closes this one when the call ends');
  call.over = true;
  await zoom('join', 'https://zoom.us/j/12345678901');
  assert.deepEqual(state().tabs, []);
  await rm(join(home, 'bin', 'agent-browser'));
  await zoom('join', 'https://zoom.us/j/12345678901');
  assert.deepEqual(output, Array(3).fill('Zoom is joining the meeting.'), 'a call does not need a browser');
});

test('Without agent-browser, the agent hears what to install', async (t) => {
  const { home, page } = await meeting(t);
  await rm(join(home, 'bin', 'agent-browser'));
  await assert.rejects(page('url', 'https://example.com'), /npm install -g agent-browser[^]*browser <address>/);
});
