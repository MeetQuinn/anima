import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Marked } from 'marked';
import { z } from 'zod';

import { requestZoomShareScreen } from '../zoom/bridge.js';
import { closeBrowser, connectBrowser } from '../zoom/devtools.js';
import { ZoomError } from '../zoom/invite.js';

// Recall shows the shared page at this size, so nothing is scaled.
const PICTURE = ['1280', '720'];
// The browser closes with the call, which lasts an hour at most. This is for when nobody is left to close it.
const IDLE_TIMEOUT_MS = 65 * 60_000;
const ANSWER_TIMEOUT_MS = 5_000;
// How long a site may take to answer, and then to finish loading. Something on a page may never finish: what there is can be shown.
const PATIENCE = { site: 20_000, load: 8_000 };
const NO_BROWSER = 'Showing a page needs agent-browser on this computer: npm install -g agent-browser, then agent-browser install. With any other headless browser, use share-screen browser <address>.';

const Answer = z.object({ success: z.boolean(), error: z.string().nullish(), data: z.record(z.string(), z.unknown()).nullish() });
const Tabs = z.array(z.object({ active: z.boolean(), targetId: z.string(), url: z.string() }));
const Shown = z.object({ title: z.string(), url: z.string(), status: z.number().nullish(), below: z.number() });

/** A page to show: a web address, or text to lay out, from a file or straight from the agent. */
export type Page = { kind: 'url'; address: string } | { kind: 'markdown' | 'html'; file?: string; text?: string };

/** The browser an agent shows its pages in. It uses the same one for a whole call. */
export function pageSession(agentId: string): string {
  const name = agentId.replace(/[^\w-]/g, '-');
  // Two agents never share a browser, even when only such a character tells them apart.
  return name === agentId ? `zoom-${name}` : `zoom-${name}-${createHash('sha256').update(agentId).digest('hex').slice(0, 6)}`;
}

/**
 * The browser for a call's pages, started unless it runs already. It starts here, on the agent's
 * side, and not in the Anima service: it can then open only what the agent could open itself.
 * The service closes it when the call ends.
 */
export async function meetingBrowser(agentId: string): Promise<string> {
  const session = pageSession(agentId);
  // This starts it, and also starts it again when its settings have changed. Only then is its address the right one.
  const { lifecycle } = await browser(session, 'tab', 'list');
  if ((lifecycle as { launched?: boolean } | undefined)?.launched) await browser(session, 'set', 'viewport', ...PICTURE);
  const address = String((await browser(session, 'get', 'cdp-url')).cdpUrl);
  try {
    await requestZoomShareScreen(agentId, { kind: 'ready', address });
  } catch (error) {
    await closeBrowser(address);
    throw error;
  }
  return address;
}

/** Take the page away when a share stops, and keep the browser for the next one. */
export async function clearPage(agentId: string): Promise<void> {
  const session = pageSession(agentId);
  await browser(session, 'get', 'cdp-url').then(() => browser(session, 'open', 'about:blank')).catch(() => undefined);
}

/**
 * Open a page in the browser at `address`. It loads in a tab behind the one people are looking at,
 * and comes to the front once it's good. After any error they still see the page they had.
 */
export async function openPage(agentId: string, address: string, page: Page, patience = PATIENCE) {
  const session = pageSession(agentId);
  const url = await pageUrl(session, page);
  const before = Tabs.parse((await browser(session, 'tab', 'list')).tabs).find(tab => tab.active);
  let targetId = '';
  let blank: unknown;
  let loaded = false;
  const { call, close, closed } = await connectBrowser(address, new AbortController().signal, ({ method, params, sessionId }) => {
    loaded ||= method === 'Page.lifecycleEvent' && params?.name === 'load' && params.frameId === targetId && params.loaderId !== blank;
    // A page that opens with a message box waits for somebody to close it.
    if (method === 'Page.javascriptDialogOpening') void call('Page.handleJavaScriptDialog', { accept: false }, sessionId);
  });
  const ask = async (method: string, params: object = {}, tab?: string, timeout = ANSWER_TIMEOUT_MS) => {
    const answer = await Promise.race([call(method, params, tab), closed, wait(timeout, undefined, { ref: false })]);
    if (!answer?.result) throw new ZoomError(`${url} did not open: ${answer?.error?.message ?? (method === 'Page.navigate' ? 'the site does not answer' : 'the browser does not answer')}.`);
    return answer.result;
  };
  const attach = async (id: string) => String((await ask('Target.attachToTarget', { targetId: id, flatten: true })).sessionId);
  const closeTab = (id: string) => ask('Target.closeTarget', { targetId: id }).catch(() => undefined);
  const evaluate = async (expression: string, tab: string) => {
    const { result } = await ask('Runtime.evaluate', { expression, returnByValue: true }, tab);
    return (result as { value?: unknown }).value;
  };
  try {
    targetId = String((await ask('Target.createTarget', { url: 'about:blank', background: true })).targetId);
    try {
      const tab = await attach(targetId);
      await ask('Page.enable', {}, tab);
      blank = ((await ask('Page.getFrameTree', {}, tab)).frameTree as { frame?: { loaderId?: string } }).frame?.loaderId;
      await ask('Page.setLifecycleEventsEnabled', { enabled: true }, tab);
      const { errorText } = await ask('Page.navigate', { url }, tab, patience.site);
      if (errorText) throw new ZoomError(`${url} did not open: ${String(errorText)}.`);
      for (const end = Date.now() + patience.load; !loaded && Date.now() < end;) await wait(20);
      const shown = Shown.parse(await evaluate(`({ title: document.title, url: location.href,
        status: performance.getEntriesByType('navigation')[0]?.responseStatus, below: document.documentElement.scrollHeight - innerHeight })`, tab));
      if (shown.url.startsWith('chrome-error:')) throw new ZoomError(`${url} leads to a page that did not open.`);
      if (shown.status && shown.status >= 400) throw new ZoomError(`${url} answers with error ${shown.status}.`);
      if (before?.url === shown.url) {
        // The same page again: people keep the place they are looking at.
        await attach(before.targetId).then(old => evaluate('scrollX + "," + scrollY', old))
          .then(place => evaluate(`scrollTo(${String(place)})`, tab)).catch(() => undefined);
      }
      await browser(session, 'tab', targetId);
      if (before) await closeTab(before.targetId);
      return { title: shown.title, url: shown.url, cutOff: page.kind !== 'url' && shown.below > 0 };
    } catch (error) {
      await closeTab(targetId);
      throw error;
    }
  } finally {
    close();
  }
}

async function browser(session: string, ...command: string[]): Promise<Record<string, unknown>> {
  const { error, stdout } = await new Promise<{ error: Error | null; stdout: string }>(done => {
    execFile('agent-browser', ['--session', session, '--json', '--headed', 'false', '--auto-connect', 'false', ...command], {
      env: { ...process.env, AGENT_BROWSER_IDLE_TIMEOUT_MS: String(IDLE_TIMEOUT_MS) },
    }, (failure, text) => done({ error: failure, stdout: text })).stdin?.end();
  });
  if (error && 'code' in error && error.code === 'ENOENT') throw new ZoomError(NO_BROWSER);
  let answer: z.infer<typeof Answer>;
  try { answer = Answer.parse(JSON.parse(stdout)); } catch { throw new ZoomError('agent-browser gave no usable answer. Try agent-browser open yourself to see why.'); }
  if (!answer.success) throw new ZoomError(`The browser did not do it: ${answer.error ?? 'no reason given'}.`);
  return answer.data ?? {};
}

async function pageUrl(session: string, page: Page): Promise<string> {
  if (page.kind === 'url') {
    if (!/^https?:\/\//i.test(page.address) || !URL.canParse(page.address)) throw new ZoomError('Use url with an address that starts with https:// or http://.');
    return new URL(page.address).href;
  }
  const path = page.file === undefined ? undefined : resolve(page.file);
  if (path && !(await stat(path).catch(() => undefined))?.isFile()) throw new ZoomError(`There is no file ${path}.`);
  // HTML can need the files beside it, so it opens where it is.
  if (path && page.kind === 'html') return pathToFileURL(path).href;
  const text = path ? await readFile(path, 'utf8') : page.text ?? '';
  if (!text.trim()) throw new ZoomError(`Write the ${page.kind === 'html' ? 'HTML' : 'Markdown'} on stdin, or name a file.`);
  const directory = join(tmpdir(), `anima-${session}`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, 'page.html');
  // The mark at the start says UTF-8, also for a page that doesn't.
  await writeFile(file, `\uFEFF${page.kind === 'html' ? text : board(text, path ? dirname(path) : process.cwd())}`, { mode: 0o600 });
  return pathToFileURL(file).href;
}

const escape = (text: string) => text.replace(/[&<>"]/g, character => `&#${character.charCodeAt(0)};`);

const layout = new Marked({
  renderer: {
    // Text can come from anywhere. Tags in it could restyle the board, or send the room to another website.
    // A comment isn't meant for readers. A line break is what a table needs.
    html: ({ text }) => escape(text.replace(/<!--[^]*?-->/g, '')).replace(/&#60;br ?\/?&#62;/gi, '<br>'),
  },
  // After a <kbd> or <code>, marked takes text as escaped already. A browser can still find a tag in it.
  walkTokens(token) { if (token.type === 'text') token.escaped = false; },
});

/** Markdown as a board for a call: large type that shrinks until everything fits on the screen. */
function board(markdown: string, folder: string): string {
  const title = /^#{1,6}\s+(.+)$/m.exec(markdown)?.[1] ?? 'Notes';
  const nonce = randomUUID();
  return `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src http: https: data: file:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<base href="${escape(pathToFileURL(`${folder}/`).href)}">
<title>${escape(title)}</title>
<style>
  html { font: 36px/1.45 system-ui, "Noto Sans", "Noto Sans CJK SC", sans-serif; color: #1d1d1f; background: #fff; overflow-wrap: break-word; }
  body { margin: 0; padding: 1.3em 1.7em; }
  body > :first-child { margin-top: 0; }
  body > :last-child { margin-bottom: 0; }
  h1 { font-size: 1.5em; line-height: 1.2; margin: 0 0 .6em; }
  h2 { font-size: 1.2em; margin: 1em 0 .4em; }
  h3, h4, h5, h6 { font-size: 1em; margin: 1em 0 .3em; }
  p, ul, ol, table, pre, blockquote { margin: .6em 0; }
  li { margin: .25em 0; }
  li:has(> input[type=checkbox]) { list-style: none; margin-left: -1.2em; }
  input[type=checkbox] { appearance: none; width: .8rem; height: .8rem; margin: 0 .35rem 0 0; border: .08rem solid #86868b; border-radius: .18rem; vertical-align: -.06rem; }
  input:checked { border-color: #248a3d; background: #248a3d; }
  input:checked::after { content: "✓"; display: block; font: 700 .7rem/.8rem system-ui, sans-serif; text-align: center; color: #fff; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; vertical-align: top; padding: .4em .7em .4em 0; border-bottom: 1px solid #d2d2d7; }
  code { font: .88em ui-monospace, "DejaVu Sans Mono", monospace; background: #f2f2f4; border-radius: .25em; padding: .1em .3em; }
  pre { background: #f2f2f4; border-radius: .4em; padding: .7em .9em; overflow: hidden; }
  pre code { background: none; padding: 0; }
  blockquote { border-left: .2em solid #d2d2d7; padding-left: .8em; color: #515154; }
  img { max-width: 100%; max-height: 75vh; }
  a { color: #0066cc; }
</style>
${layout.parse(markdown, { async: false })}
<script nonce="${nonce}">
  const page = document.documentElement;
  const fit = () => {
    for (let size = 36; size >= 18; size--) {
      page.style.fontSize = size + 'px';
      if (page.scrollHeight <= innerHeight && page.scrollWidth <= innerWidth) break;
    }
  };
  fit();
  addEventListener('load', fit);
  addEventListener('resize', fit);
</script>
`;
}
