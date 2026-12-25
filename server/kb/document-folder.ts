import { lstat, readdir, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';

import type { DocumentFolderPage, DocumentSearch, KbDocument, KbTreeNode } from '../../shared/kb.js';
import { agentFolders } from './agent-folders.js';
import {
  arrange,
  describeEntry,
  documentTitle,
  folderPage,
  isAsideFolder,
  isDocument,
  isFolderPage,
  trailOf,
  walkDocuments,
  type WalkedDocument,
} from './documents.js';
import { searchFileNames } from './file-name-search.js';
import { KbError } from './kb.helper.js';
import { pathQuery } from './path-search.js';

// One folder of documents, read the same way whether it is a Knowledge base or
// an agent's home. The caller has already checked that the path is inside it.

const PAGE_SIZE = 250;
const SEARCH_LIMIT = 60;
// Titles read at a time, the first time a folder is searched.
const TITLE_BATCH = 128;
const RECENT_DAYS = 14;
const RECENT_LIMIT = 600;

// Not written by the team, and enough of them to use up a whole search.
const UNSEARCHED_DIRS = new Set(['.git', '.venv', 'node_modules']);

export interface FolderOptions {
  isVisible?: (path: string) => boolean;
  /** The document the folder itself opens, when that is not its README. */
  home?: string;
  /** Whether a link to a folder is listed as a folder. */
  linkedFolders?: boolean;
}

export async function listFolder(
  root: string,
  path: string,
  cursor: string | undefined,
  { isVisible = () => true, home, linkedFolders }: FolderOptions = {},
): Promise<DocumentFolderPage> {
  const offset = cursorOffset(cursor);
  const dirPath = path ? join(root, path) : root;
  const inside = (name: string) => (path ? `${path}/${name}` : name);
  const dirEntries = await readdir(dirPath, { withFileTypes: true });
  const hasHome = !path && dirEntries.some((entry) => entry.isFile() && entry.name === home);
  const pageName = hasHome ? home : (await folderPage(dirPath))?.name;
  const agents = await agentFolders(root);

  const nodes = await Promise.all(dirEntries.map(async (entry): Promise<KbTreeNode | undefined> => {
    if (entry.name === pageName) return undefined;
    const isLink = entry.isSymbolicLink();
    if (!isLink && !entry.isDirectory() && !entry.isFile()) return undefined;
    const node = { name: entry.name, path: inside(entry.name) };
    if (!isVisible(node.path)) return undefined;
    // A link can lead outside the root, so nothing is read through it here.
    if (isLink && linkedFolders && (await stat(join(dirPath, entry.name)).catch(() => undefined))?.isDirectory()) {
      return { ...node, type: 'dir', other: true };
    }
    if (entry.isDirectory()) {
      return {
        ...node,
        type: 'dir',
        ...(await describeEntry(root, { ...node, type: 'dir' })),
        ...(agents.has(join(root, node.path)) ? { agents: true } : {}),
      };
    }
    const info = await lstat(join(dirPath, entry.name)).catch(() => undefined);
    return {
      ...node,
      type: 'file',
      ...(info ? { mtime: new Date(info.mtimeMs).toISOString() } : {}),
      ...(await describeEntry(root, { ...node, type: 'file' }, isLink ? undefined : info?.mtimeMs)),
    };
  }));
  const { entries, byDate } = arrange(nodes.filter((node) => node !== undefined));
  const next = offset + PAGE_SIZE;
  return {
    path,
    ...(pageName ? { page: inside(pageName) } : {}),
    ...(byDate ? { byDate } : {}),
    entries: entries.slice(offset, next),
    ...(next < entries.length ? { nextCursor: Buffer.from(String(next)).toString('base64url') } : {}),
  };
}

function cursorOffset(cursor: string | undefined): number {
  if (!cursor) return 0;
  const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  if (!/^\d+$/.test(decoded) || !Number.isSafeInteger(Number(decoded))) throw new KbError(400, 'bad_cursor');
  return Number(decoded);
}

/** The documents changed in the last two weeks, newest first. Agents' notes to themselves are left out. */
export async function recentDocuments(root: string): Promise<KbDocument[]> {
  const since = Date.now() - RECENT_DAYS * 86_400_000;
  const { documents } = await walkDocuments(root, { skip: await agentFolders(root) });
  const changed = documents.filter((doc) => doc.mtimeMs > since);
  changed.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return withTitles(root, changed.slice(0, RECENT_LIMIT));
}

async function withTitles(root: string, docs: WalkedDocument[]): Promise<KbDocument[]> {
  return Promise.all(docs.map(async (doc): Promise<KbDocument> => {
    const title = await documentTitle(join(root, doc.path), doc.mtimeMs);
    return {
      name: doc.name,
      path: doc.path,
      type: 'file',
      mtime: new Date(doc.mtimeMs).toISOString(),
      ...(title ? { title } : {}),
      trail: await trailOf(root, doc.path),
    };
  }));
}

/** Documents by title, name or path, nearest first, then other files by name or path. */
export async function searchFolder(
  root: string,
  rawQuery: string,
  { isVisible = () => true }: Pick<FolderOptions, 'isVisible'> = {},
  shouldStop: () => boolean = () => false,
): Promise<DocumentSearch> {
  const query = rawQuery.trim();
  if (!query) return { query, matches: [], scanned: 0, truncated: false };
  const lowered = query.toLocaleLowerCase();
  const typedPath = pathQuery(root, query);
  const { documents, truncated: walkTruncated } = await walkDocuments(root, { shouldStop });
  let scanned = documents.length;
  let truncated = walkTruncated;

  const findFiles = async (alsoAside: boolean) => {
    const found = await searchFileNames(
      root,
      (name, path) => (typedPath ? typedPath.dropped(path) : name.toLocaleLowerCase().includes(lowered) ? 0 : undefined),
      (path) => {
        const name = path.slice(path.lastIndexOf('/') + 1);
        return isVisible(path) && !UNSEARCHED_DIRS.has(name) && (alsoAside || !isAsideFolder(name));
      },
      shouldStop,
    );
    scanned += found.scanned;
    truncated ||= found.truncated;
    return found;
  };

  // A path means the files that match the most of it, of all there are, so that
  // is known before any is listed: a scratch copy typed in full comes before a
  // document whose path only ends the same way.
  let files: KbTreeNode[] = [];
  let distance = Infinity;
  if (typedPath) {
    const visible = await findFiles(false);
    distance = documents.reduce((least, doc) => Math.min(least, typedPath.dropped(doc.path) ?? Infinity), visible.distance);
    if (visible.distance === distance) files = visible.matches;
    const there = await typedPath.lookUp(distance);
    if (there && isVisible(there.path)) {
      distance = there.dropped;
      files = [{ name: there.path.slice(there.path.lastIndexOf('/') + 1), path: there.path, type: 'file' }];
    }
    if (distance > 0) {
      const aside = await findFiles(true);
      if (aside.distance < distance) ({ distance, matches: files } = aside);
    }
  }

  const agents = [...(await agentFolders(root))].map((folder) => folder + sep);
  const ranked: Array<{ doc: WalkedDocument; rank: number; length: number }> = [];
  const titles: Array<string | undefined> = [];
  for (let at = 0; at < documents.length && !shouldStop(); at += TITLE_BATCH) {
    const batch = documents.slice(at, at + TITLE_BATCH);
    titles.push(...(await Promise.all(batch.map((doc) => documentTitle(join(root, doc.path), doc.mtimeMs)))));
  }
  for (const [index, doc] of documents.slice(0, titles.length).entries()) {
    const absPath = join(root, doc.path);
    const title = (titles[index] ?? '').toLocaleLowerCase();
    const name = (isFolderPage(doc.name) ? (doc.path.split('/').at(-2) ?? '') : doc.name).toLocaleLowerCase();
    const byPath = typedPath?.dropped(doc.path) === distance;
    const rank = byPath ? (typedPath?.isItself(doc.path) ? 0 : 4) : matchRank(lowered, title, name);
    if (rank === undefined) continue;
    // An agent's notes to itself come after what was written for everyone.
    const byAgent = agents.some((folder) => absPath.startsWith(folder)) ? 10 : 0;
    // Among titles that match alike, the one with less besides the query is nearer.
    ranked.push({ doc, rank: rank + byAgent, length: Math.floor((title || name).length / 16) });
  }
  ranked.sort((a, b) => a.rank - b.rank || a.length - b.length || b.doc.mtimeMs - a.doc.mtimeMs);
  const matches: DocumentSearch['matches'] = await withTitles(root, ranked.slice(0, SEARCH_LIMIT).map((item) => item.doc));
  truncated ||= ranked.length > SEARCH_LIMIT;

  const addFiles = async (found: KbTreeNode[]) => {
    for (const file of found) {
      if (matches.some((match) => match.path === file.path)) continue;
      if (matches.length >= SEARCH_LIMIT) {
        truncated = true;
        break;
      }
      matches.push({ ...file, ...(isDocument(file.name) ? {} : { other: true }), trail: await trailOf(root, file.path) });
    }
  };
  if (typedPath) await addFiles(files);
  else {
    if (matches.length < SEARCH_LIMIT) await addFiles((await findFiles(false)).matches);
    // Hidden and scratch folders are looked through only when nothing else answers.
    if (matches.length === 0) await addFiles((await findFiles(true)).matches);
  }
  return { query, matches, scanned, truncated };
}

function matchRank(query: string, title: string, name: string): number | undefined {
  if (title === query || name === query) return 0;
  const at = title.indexOf(query);
  if (at === 0) return 1;
  if (at > 0) return /[\p{L}\p{N}]/u.test(title[at - 1]!) ? 3 : 2;
  return name.includes(query) ? 4 : undefined;
}

/** What the page needs to know about an open file besides its content. */
export async function aboutFile(
  root: string,
  path: string,
  absPath: string,
): Promise<{ mtime: string; title?: string; trail: KbTreeNode[] }> {
  const { mtimeMs } = await lstat(absPath);
  const title = isDocument(path.slice(path.lastIndexOf('/') + 1)) ? await documentTitle(absPath, mtimeMs) : undefined;
  return { mtime: new Date(mtimeMs).toISOString(), ...(title ? { title } : {}), trail: await trailOf(root, path) };
}
