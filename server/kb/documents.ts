import { open, opendir, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { KbTreeNode } from '../../shared/kb.js';

// What makes a folder of files readable as documents: each Markdown file has a
// title, a folder's README is the folder's own page, and everything that is
// neither a document nor holds one is an "other file".

const HEAD_BYTES = 4 * 1024;
const TITLE_CACHE_LIMIT = 20_000;
const HOLDS_SCAN_LIMIT = 4_000;
const HOLDS_TTL_MS = 60_000;

const titles = new Map<string, { mtimeMs: number; title: string | undefined }>();
const holds = new Map<string, { at: number; value: boolean }>();

export function isDocument(name: string): boolean {
  return /\.(md|markdown)$/i.test(name) && !name.startsWith('.');
}

export function isFolderPage(name: string): boolean {
  return /^readme\.(md|markdown)$/i.test(name);
}

/** Folders a reader never means: hidden ones, scratch ones, installed packages. */
export function isAsideFolder(name: string): boolean {
  return /^[._]/.test(name) || name === 'node_modules' || name === 'tmp';
}

/** The title written in the document: `title:` in its front matter, or its first `#` heading. */
export function titleIn(markdown: string): string | undefined {
  const lines = markdown.replace(/^\ufeff/, '').split(/\r\n|\r|\n/);
  let index = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
    if (end > 0) {
      const named = lines.slice(1, end).find((line) => /^title:\s*\S/.test(line));
      const value = named?.replace(/^title:\s*/, '').replace(/^(["'])(.*)\1\s*$/, '$2').trim();
      if (value && !/^[|>]/.test(value)) return value;
      index = end + 1;
    }
  }
  let fenced = false;
  for (const line of lines.slice(index)) {
    if (/^\s{0,3}(```|~~~)/.test(line)) fenced = !fenced;
    const heading = fenced ? undefined : /^#\s+(.+?)(?:\s+#+)?\s*$/.exec(line)?.[1];
    if (heading) return plainText(heading) || undefined;
  }
  return undefined;
}

/** One line of Markdown without its marks. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/\s*\{#[\w.:-]+\}$/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`|~~)/g, '')
    .replace(/(^|\W)[*_](\S(?:.*?\S)?)[*_](?=\W|$)/g, '$1$2')
    .trim();
}

export async function documentTitle(absPath: string, mtimeMs: number): Promise<string | undefined> {
  const known = titles.get(absPath);
  if (known?.mtimeMs === mtimeMs) return known.title;
  const handle = await open(absPath, 'r').catch(() => undefined);
  if (!handle) return undefined;
  let title: string | undefined;
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
    title = titleIn(buffer.subarray(0, bytesRead).toString('utf8'));
  } finally {
    await handle.close();
  }
  if (titles.size >= TITLE_CACHE_LIMIT) titles.clear();
  titles.set(absPath, { mtimeMs, title });
  return title;
}

/** The page a folder opens: its README, or the one document it holds. */
export async function folderPage(absDir: string): Promise<{ name: string; title?: string } | undefined> {
  const entries = await readdir(absDir, { withFileTypes: true }).catch(() => []);
  let name = entries.find((entry) => entry.isFile() && isFolderPage(entry.name))?.name;
  if (!name) {
    const documents = entries.filter((entry) => entry.isFile() && isDocument(entry.name));
    if (documents.length !== 1) return undefined;
    for (const entry of entries) {
      if (entry.isDirectory() && !isAsideFolder(entry.name) && (await holdsDocuments(join(absDir, entry.name)))) return undefined;
    }
    name = documents[0]!.name;
  }
  const absPath = join(absDir, name);
  const info = await stat(absPath).catch(() => undefined);
  if (!info?.isFile()) return undefined;
  const title = await documentTitle(absPath, info.mtimeMs);
  return { name, ...(title ? { title } : {}) };
}

/** Whether a folder holds a document at any depth. A folder too large to know counts as holding one. */
export async function holdsDocuments(absDir: string): Promise<boolean> {
  const known = holds.get(absDir);
  if (known && Date.now() - known.at < HOLDS_TTL_MS) return known.value;
  const value = await scanForDocument(absDir);
  holds.set(absDir, { at: Date.now(), value });
  return value;
}

async function scanForDocument(absDir: string): Promise<boolean> {
  const dirs = [absDir];
  let scanned = 0;
  for (const dir of dirs) {
    const entries = await opendir(dir).catch(() => undefined);
    if (!entries) continue;
    for await (const entry of entries) {
      if (++scanned > HOLDS_SCAN_LIMIT) return true;
      if (entry.isDirectory()) {
        if (!isAsideFolder(entry.name)) dirs.push(join(dir, entry.name));
      } else if (isDocument(entry.name)) return true;
    }
  }
  return false;
}

/** What a listing shows for one entry, beyond its name. Without an `mtimeMs` a file is not opened for its title. */
export async function describeEntry(
  root: string,
  entry: Pick<KbTreeNode, 'name' | 'path' | 'type'>,
  mtimeMs?: number,
): Promise<Pick<KbTreeNode, 'title' | 'page' | 'other' | 'date'>> {
  const absPath = join(root, entry.path);
  const date = dateIn(entry.name);
  if (entry.type === 'file') {
    if (!isDocument(entry.name)) return { other: true };
    const title = mtimeMs === undefined ? undefined : await documentTitle(absPath, mtimeMs);
    return { ...(date ? { date } : {}), ...(title ? { title } : {}) };
  }
  if (isAsideFolder(entry.name) || !(await holdsDocuments(absPath))) return { other: true };
  const page = await folderPage(absPath);
  return {
    ...(date ? { date } : {}),
    ...(page ? { page: `${entry.path}/${page.name}`, ...(page.title ? { title: page.title } : {}) } : {}),
  };
}

// A day (2026-12-24, 20261224) or a month (2026-12), and not a part of a longer number.
const DATE = /(?<!\d)((?:19|20)\d{2})(?:([-_.]?)(\d{2})\2(\d{2})|[-_.](\d{2}))(?!\d)/;

/** The date a name carries, as YYYY-MM-DD or YYYY-MM. */
export function dateIn(name: string): string | undefined {
  const [, year, , month, day, only] = DATE.exec(name) ?? [];
  if (!year) return undefined;
  const date = [year, month ?? only, day].filter(Boolean).join('-');
  const time = Date.parse(date);
  // 20264512 is a number, not a day.
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(date) ? date : undefined;
}

/**
 * The order of one folder, from what is in it. A folder of mostly dated
 * documents is a log: newest first, after the few that are about all of it.
 * Any other is in the order of its titles. Agents' own folders and files that
 * are not documents come last either way.
 */
export function arrange(nodes: KbTreeNode[]): { entries: KbTreeNode[]; byDate: boolean } {
  const documents = nodes.filter((node) => !node.other && !node.agents);
  const byDate = documents.filter((node) => node.date).length > documents.length / 2;
  const group = (node: KbTreeNode) => (node.other ? (node.type === 'dir' ? 3 : 4) : node.agents ? 2 : byDate && node.date ? 1 : 0);
  const label = (node: KbTreeNode) => (node.other ? node.name : (node.title ?? node.name));
  const entries = [...nodes].sort((a, b) =>
    group(a) - group(b)
    || (group(a) === 1 ? b.date!.localeCompare(a.date!) : 0)
    || label(a).localeCompare(label(b), undefined, { numeric: true, sensitivity: 'base' })
    || (a.name < b.name ? -1 : 1));
  return { entries, byDate };
}

const WALK_SCAN_LIMIT = 50_000;
const WALK_TIME_LIMIT_MS = 1_500;

export interface WalkedDocument {
  path: string;
  name: string;
  mtimeMs: number;
}

export interface DocumentWalk {
  documents: WalkedDocument[];
  truncated: boolean;
}

/**
 * Every document under a folder, except in the folders to skip. Like the search
 * by name it is bounded and goes level by level, so what a limit leaves out is deep.
 */
export async function walkDocuments(
  root: string,
  { skip, shouldStop = () => false }: { skip?: ReadonlySet<string>; shouldStop?: () => boolean } = {},
): Promise<DocumentWalk> {
  const deadline = Date.now() + WALK_TIME_LIMIT_MS;
  const documents: WalkedDocument[] = [];
  const dirs = [''];
  let scanned = 0;
  for (const dir of dirs) {
    const entries = await opendir(join(root, dir)).catch(() => undefined);
    if (!entries) continue;
    const files: string[] = [];
    let truncated = false;
    for await (const entry of entries) {
      scanned += 1;
      if (scanned > WALK_SCAN_LIMIT || Date.now() > deadline || shouldStop()) {
        truncated = true;
        break;
      }
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!isAsideFolder(entry.name) && !skip?.has(join(root, path))) dirs.push(path);
      } else if (entry.isFile() && isDocument(entry.name)) files.push(path);
    }
    documents.push(...(await Promise.all(files.map(async (path) => ({
      path,
      name: path.split('/').at(-1)!,
      mtimeMs: (await stat(join(root, path)).catch(() => undefined))?.mtimeMs ?? 0,
    })))));
    if (truncated) return { documents, truncated };
  }
  return { documents, truncated: false };
}

/** The folders above a document, each with its page and title, outermost first. */
export async function trailOf(root: string, path: string): Promise<KbTreeNode[]> {
  const parts = path.split('/').slice(0, -1);
  const trail = await Promise.all(parts.map(async (name, index): Promise<KbTreeNode> => {
    const dir = parts.slice(0, index + 1).join('/');
    const page = await folderPage(join(root, dir));
    return {
      name,
      path: dir,
      type: 'dir',
      ...(page ? { page: `${dir}/${page.name}`, ...(page.title ? { title: page.title } : {}) } : {}),
    };
  }));
  // A folder's own page is the folder: it is not also above itself.
  if (trail.at(-1)?.page === path) trail.pop();
  return trail;
}
