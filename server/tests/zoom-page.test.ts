import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';

import { registerZoomCommands } from '../tools/zoom-cli.js';
import { startZoomBridge } from '../zoom/bridge.js';

const ADDRESS = 'ws://127.0.0.1:9222/devtools/browser/a1';

// Stands in for agent-browser: remembers its pages and what it was asked.
const FAKE_BROWSER = `#!${process.execPath}
const fs = require('node:fs');
const file = process.env.ANIMA_HOME + '/browser.json';
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { asked: [], pages: ['about:blank'] };
const [action, value] = process.argv.slice(process.argv.indexOf('false') + 1);
let data = {}, error;
state.asked.push([action, value].filter(Boolean).join(' '));
state.session = process.argv[3];
state.idle = process.env.AGENT_BROWSER_IDLE_TIMEOUT_MS;
if (action === 'open' && value.includes('nowhere')) error = 'Navigation failed: net::ERR_NAME_NOT_RESOLVED';
else if (action === 'open') state.pages.push(value);
if (action === 'open' && value.includes('slow')) error = "Timed out after 25000ms waiting for load state 'load'";
if (action === 'back') state.pages.pop();
const url = state.pages.at(-1);
if (action === 'get') data = value === 'url' ? { url } : { cdpUrl: '${ADDRESS}' };
if (action === 'eval') data = { result: { title: 'A page', url, status: url.includes('missing') ? 404 : 200, below: url.includes('long') ? 300 : 0 } };
fs.writeFileSync(file, JSON.stringify(state));
console.log(JSON.stringify(error ? { success: false, error, data: null } : { success: true, error: null, data }));
process.exit(error ? 1 : 0);
`;

async function meeting(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-page-'));
  const before = { ANIMA_HOME: process.env.ANIMA_HOME, ANIMA_AGENT_ID: process.env.ANIMA_AGENT_ID, PATH: process.env.PATH };
  await mkdir(join(home, 'bin'));
  await writeFile(join(home, 'bin', 'agent-browser'), FAKE_BROWSER);
  await chmod(join(home, 'bin', 'agent-browser'), 0o755);
  Object.assign(process.env, { ANIMA_HOME: home, ANIMA_AGENT_ID: 'nora.test', PATH: join(home, 'bin') });
  const output: string[] = [];
  t.mock.method(console, 'log', (line: string) => output.push(line));
  const shared: unknown[] = [];
  let sharing = false;
  const no = async () => { throw new Error('not in this test'); };
  const stop = await startZoomBridge({
    join: no, status: no, setVoice: no, leave: no, context: no, chat: no, transcript: () => { throw new Error('not in this test'); },
    shareScreen: async (_agentId, command) => {
      if (command.kind === 'browser') { shared.push(command.address); sharing = true; }
      if (command.kind === 'stop') sharing = false;
      return sharing ? { state: 'sharing', source: 'browser' } : { state: 'idle' };
    },
  });
  t.after(async () => {
    await stop();
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await rm(home, { force: true, recursive: true });
  });
  const browser = async () => JSON.parse(await readFile(join(home, 'browser.json'), 'utf8')) as { asked: string[]; pages: string[]; session: string; idle: string };
  return {
    home, output, shared, browser,
    asked: async (from = 0) => (await browser()).asked.slice(from).map(line => line.replace(/file:.*/, 'file')),
    page: async (...args: string[]) => {
      const cli = new Command();
      registerZoomCommands(cli);
      await cli.parseAsync(['node', 'anima', 'zoom', 'share-screen', ...args]);
    },
    write: (text: string) => t.mock.getter(process, 'stdin', () => Object.assign(Readable.from([Buffer.from(text)]), { isTTY: false })),
  };
}

test('Markdown becomes a board on show, and new text changes it in the same place', async (t) => {
  const { output, shared, browser, asked, page, write } = await meeting(t);
  write('# Plan <b>\n\n| Step | Who |\n|---|---|\n| Copy | Ana |\n\n- [x] done\n\n<script>alert(1)</script>\n');
  await page('markdown');
  assert.deepEqual(await asked(), ['get url', 'set viewport', 'open file', 'eval ({ title: document.title, url: location.href, status: performance.getEntriesByType("navigation")[0]?.responseStatus, below: document.documentElement.scrollHeight - innerHeight })', 'get cdp-url']);
  assert.deepEqual(shared, [ADDRESS]);
  const { pages, session, idle } = await browser();
  assert.equal(session, 'zoom-nora-test');
  assert.equal(idle, '7200000', 'a board stays up while nobody touches it');
  assert.match(output.join('\n'), /only the host may share[^]*On show: "A page"[^]*agent-browser --session zoom-nora-test scroll/);

  const file = fileURLToPath(pages.at(-1)!);
  const board = await readFile(file, 'utf8');
  assert.match(board, /^\uFEFF<!doctype html>/);
  assert.match(board, /<title>Plan &#60;b&#62;<\/title>/);
  assert.match(board, /<td>Ana<\/td>/);
  // Only the board's own script may run, whatever the text brings along.
  const nonce = /script-src 'nonce-([\w-]+)'/.exec(board)?.[1];
  assert.equal(board.split(`nonce="${nonce}"`).length, 2);

  const before = (await browser()).asked.length;
  write('# Plan B');
  await page('markdown');
  assert.equal((await asked(before))[2], 'reload', 'people keep their place');
  assert.match(await readFile(file, 'utf8'), /Plan B/);
  assert.equal(output.at(-3), 'The room sees the new page.');

  write('  <h1>Mine</h1><script>draw()</script>');
  await page('html');
  assert.equal(await readFile(file, 'utf8'), '\uFEFF  <h1>Mine</h1><script>draw()</script>', 'HTML stays as it was written');

  await page('stop');
  assert.equal((await asked()).at(-1), 'close');
});

test('A page is a website or a file, and a long one says that part of it is out of sight', async (t) => {
  const { home, output, browser, page, write } = await meeting(t);
  await writeFile(join(home, 'plan.md'), '# From a file\n\n![](chart.png)');
  await page('markdown', join(home, 'plan.md'));
  const board = await readFile(fileURLToPath((await browser()).pages.at(-1)!), 'utf8');
  assert.match(board, /From a file/);
  assert.ok(board.includes(`<base href="file://${home}/">`), 'pictures beside the file are found');
  await writeFile(join(home, 'long.html'), '<h1>Mine</h1>');
  await page('html', join(home, 'long.html'));
  assert.equal((await browser()).pages.at(-1), `file://${home}/long.html`);
  assert.match(output.at(-2)!, /long\.html \(longer than the screen/);
  // Something on it never finishes loading. The rest is worth showing.
  await page('url', 'https://example.com/slow');
  assert.match(output.at(-2)!, /https:\/\/example\.com\/slow$/);
  for (const wrong of [['url'], ['url', 'example.com'], ['url', '/tmp/plan.md']]) await assert.rejects(page(...wrong), /address that starts with https/);
  for (const wrong of ['/no/such/file.md', home]) await assert.rejects(page('markdown', wrong), /There is no file/);
  write(' \n');
  await assert.rejects(page('html'), /Write the HTML on stdin, or name a file/);
});

test('The room never gets a wrong page: nothing is shared, or it keeps the page it had', async (t) => {
  const { shared, browser, asked, page } = await meeting(t);
  await assert.rejects(page('url', 'https://example.com/missing'), /answers with error 404/);
  assert.deepEqual(shared, []);
  assert.equal((await asked()).at(-1), 'close');

  await page('url', 'https://example.com/good');
  await assert.rejects(page('url', 'https://example.com/missing'), /answers with error 404/);
  assert.equal((await browser()).pages.at(-1), 'https://example.com/good');
  await assert.rejects(page('url', 'https://nowhere.example'), /ERR_NAME_NOT_RESOLVED/);
  assert.equal((await browser()).pages.at(-1), 'https://example.com/good', 'it never left that page, so it does not go back either');
  assert.equal(shared.length, 1);
});

test('Without agent-browser, the agent hears what to install', async (t) => {
  const { home, page } = await meeting(t);
  await rm(join(home, 'bin', 'agent-browser'));
  await assert.rejects(page('url', 'https://example.com'), /npm install -g agent-browser[^]*browser <address>/);
});
