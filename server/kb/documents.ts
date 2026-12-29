import { open, opendir, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { KbTreeNode } from '../../shared/kb.js';

// What makes a folder of files readable as documents: each Markdown file has a
// title, and a folder's README is the page the folder opens.

const HEAD_BYTES = 4 * 1024;
const TITLE_CACHE_LIMIT = 20_000;

const titles = new Map<string, { mtimeMs: number; title: string | undefined }>();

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

/** The page a folder opens: its README. */
export async function folderPage(absDir: string): Promise<string | undefined> {
  const entries = await readdir(absDir, { withFileTypes: true }).catch(() => []);
  return entries.find((entry) => entry.isFile() && isFolderPage(entry.name))?.name;
}

// A day (2026-12-24, 20261224) or a month (2026-12), and not a part of a longer number.
const DATE = /^((?:19|20)\d{2})(?:([-_.]?)(\d{2})\2(\d{2})|[-_.](\d{2}))(?!\d)/;

/** The date a name starts with, as YYYY-MM-DD or YYYY-MM. */
export function dateOf(name: string): string | undefined {
  const [, year, , month, day, only] = DATE.exec(name) ?? [];
  if (!year) return undefined;
  const date = [year, month ?? only, day].filter(Boolean).join('-');
  const time = Date.parse(date);
  // 20264512 is a number, not a day.
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(date) ? date : undefined;
}

/**
 * The order of one folder: its folders, then its files, each by name, and hidden
 * ones last. Where most names start with a date it is a log: newest first, after
 * the few that are about all of it.
 */
export function arrange(nodes: KbTreeNode[]): KbTreeNode[] {
  const isHidden = (node: KbTreeNode) => node.name.startsWith('.');
  const byName = (a: KbTreeNode, b: KbTreeNode) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) || (a.name < b.name ? -1 : 1);
  const inOrder = (group: KbTreeNode[]) => {
    const dates = new Map(group.map((node) => [node, dateOf(node.name)]));
    const named = group.filter((node) => !isFolderPage(node.name));
    if (named.filter((node) => dates.get(node)).length <= named.length / 2) return group.sort(byName);
    return group.sort((a, b) => {
      const [on, other] = [dates.get(a), dates.get(b)];
      if (on && other) return other.localeCompare(on) || byName(a, b);
      return on ? 1 : other ? -1 : byName(a, b);
    });
  };
  return [false, true].flatMap((hidden) =>
    (['dir', 'file'] as const).flatMap((type) =>
      inOrder(nodes.filter((node) => isHidden(node) === hidden && node.type === type))));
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

/** The folders above a file, each with the page it opens, outermost first. */
export async function trailOf(root: string, path: string): Promise<KbTreeNode[]> {
  const parts = path.split('/').slice(0, -1);
  return Promise.all(parts.map(async (name, index): Promise<KbTreeNode> => {
    const dir = parts.slice(0, index + 1).join('/');
    const page = await folderPage(join(root, dir));
    return { name, path: dir, type: 'dir', ...(page ? { page: `${dir}/${page}` } : {}) };
  }));
}
