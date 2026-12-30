import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { marked } from 'marked';
import { z } from 'zod';

import { ZoomError } from '../zoom/invite.js';

// Recall shows the shared page at this size, so nothing is scaled.
const PICTURE = ['1280', '720'];
// A page can stay up for a whole meeting without anybody touching it.
const IDLE_TIMEOUT_MS = 2 * 60 * 60_000;
const NO_BROWSER = 'Showing a page needs agent-browser on this computer: npm install -g agent-browser, then agent-browser install. With any other headless browser, use share-screen browser <address>.';

const Answer = z.object({ success: z.boolean(), error: z.string().nullish(), data: z.record(z.string(), z.unknown()).nullish() });
const Shown = z.object({ title: z.string(), url: z.string(), status: z.number().nullish(), below: z.number() });

/** A page to show: a web address, or text to lay out, from a file or straight from the agent. */
export type Page = { kind: 'url'; address: string } | { kind: 'markdown' | 'html'; file?: string; text?: string };

/** The browser an agent shows its pages in. It uses the same one until the share stops, so a page can be changed in place. */
export const pageSession = (agentId: string) => `zoom-${agentId.replace(/[^\w-]/g, '-')}`;

/**
 * Open a page to share. The browser starts here, on the agent's side, and not in the Anima service:
 * it can then open only what the agent could open itself.
 */
export async function openPage(agentId: string, page: Page) {
  const session = pageSession(agentId);
  const url = await pageUrl(session, page);
  const before = await browser(session, 'get', 'url');
  await browser(session, 'set', 'viewport', ...PICTURE);
  try {
    // Reloading keeps the place people are looking at.
    await (before.url === url ? browser(session, 'reload') : browser(session, 'open', url)).catch(error => {
      // Something on the page never finishes loading. What there is can be shown.
      if (!String(error).includes('waiting for load')) throw error;
    });
    const { result } = await browser(session, 'eval',
      '({ title: document.title, url: location.href, status: performance.getEntriesByType("navigation")[0]?.responseStatus, below: document.documentElement.scrollHeight - innerHeight })');
    const shown = Shown.parse(result);
    if (shown.status && shown.status >= 400) throw new ZoomError(`${url} answers with error ${shown.status}.`);
    const { cdpUrl } = await browser(session, 'get', 'cdp-url');
    return { title: shown.title, url: shown.url, address: String(cdpUrl), cutOff: page.kind !== 'url' && shown.below > 0 };
  } catch (error) {
    // The room may be watching. Give it back the page it had.
    const now = await browser(session, 'get', 'url').catch(() => before);
    if (now.url !== before.url) await browser(session, 'back').catch(() => undefined);
    throw error;
  }
}

export const closePage = (agentId: string) => browser(pageSession(agentId), 'close').catch(() => undefined);

async function browser(session: string, ...command: string[]): Promise<Record<string, unknown>> {
  const { error, stdout } = await new Promise<{ error: Error | null; stdout: string }>(done => {
    execFile('agent-browser', ['--session', session, '--json', '--headed', 'false', ...command], {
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

/** Markdown as a board for a call: large type that shrinks until everything fits on the screen. */
function board(markdown: string, folder: string): string {
  const title = /^#{1,6}\s+(.+)$/m.exec(markdown)?.[1] ?? 'Notes';
  const nonce = randomUUID();
  const escape = (text: string) => text.replace(/[&<>"]/g, character => `&#${character.charCodeAt(0)};`);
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
  img, svg { max-width: 100%; max-height: 75vh; }
  a { color: #0066cc; }
</style>
${marked.parse(markdown, { async: false })}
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
