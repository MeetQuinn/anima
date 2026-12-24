import { open } from 'node:fs/promises';
import { join, sep } from 'node:path';

import type { DocumentSearch } from '../../shared/kb.js';
import { agentFolders } from './agent-folders.js';
import { documentTitle, isFolderPage, plainText, trailOf, walkDocuments, type WalkedDocument } from './documents.js';
import { pathQuery } from './path-search.js';

// Search in what documents say, for the ones their titles do not give away. It
// reads the files as they are now: a few thousand take well under a second, so
// there is no index to keep right.

const LIMIT = 30;
const BATCH = 128;
const TIME_LIMIT_MS = 4_000;
const READ_BYTES = 1024 * 1024;
// About two lines of the list. What was looked for has to be in the first of them.
const SNIPPET_WIDTH = 150;
const LEAD_WIDTH = 34;
const NEAR = SNIPPET_WIDTH / 3;
// A line or paragraph this long is data, not prose. It is shown as written: reading
// its marks could take seconds, and nothing else is served meanwhile.
const LONG = 5_000;

interface Block {
  text: string;
  heading: boolean;
}

/** A document as its reader sees it: one block for a paragraph, heading, list item, table row or line of code. */
export function textBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  const add = (text: string, heading = false) => {
    if (text) blocks.push({ text, heading });
  };
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) add(readable(joinLines(paragraph)));
    paragraph = [];
  };
  const lines = withoutComments(markdown.replace(/^\ufeff/, '')).split(/\r\n|\r|\n/);
  let index = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
    if (end > 0) index = end + 1;
  }
  let fence = '';
  for (const line of lines.slice(index)) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (mark && (!fence || mark === fence)) {
      flush();
      fence = fence ? '' : mark;
      continue;
    }
    if (fence) {
      add(line.trim());
      continue;
    }
    if (line.length > LONG) {
      flush();
      add(oneSpaced(line));
      continue;
    }
    // A run of spaces reads as one, and costs the patterns below its length squared.
    const inner = line.replace(/^\s*(?:>\s?)+/, '').replace(/(\S)\s{2,}/g, '$1 ');
    const heading = /^\s{0,3}#{1,6}\s+(.+?)(?:\s+#+)?\s*$/.exec(inner)?.[1];
    if (heading) {
      flush();
      add(readable(heading), true);
    } else if (/^\s*\|/.test(inner)) {
      flush();
      if (!/^[\s|:-]+$/.test(inner)) {
        add(inner.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(readable).filter(Boolean).join(' · '));
      }
    } else if (!inner.trim() || /^\s*([-*_=])(\s*\1){2,}\s*$/.test(inner)) {
      flush();
    } else {
      const item = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(inner)?.[1];
      if (item !== undefined) flush();
      paragraph.push((item ?? inner).trim());
    }
  }
  flush();
  return blocks;
}

const WIDE = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;

/** Lines wrapped by hand are one line to the reader; Chinese has no space where they meet. */
function joinLines(lines: string[]): string {
  const meets = (before: string | undefined, line: string) => WIDE.test(before?.at(-1) ?? '') && WIDE.test(line[0] ?? '');
  return lines.map((line, index) => (index === 0 || meets(lines[index - 1], line) ? line : ` ${line}`)).join('');
}

/** A comment that never ends is text, so nothing is looked for past the last end. */
function withoutComments(markdown: string): string {
  const end = markdown.lastIndexOf('-->') + 3;
  return end < 3 ? markdown : markdown.slice(0, end).replace(/<!--[\s\S]*?-->/g, '') + markdown.slice(end);
}

const oneSpaced = (text: string) => text.replace(/\s+/g, ' ').trim();

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** What is left of Markdown on the page: no tags, no footnote marks, and `&amp;` is "&", except in code. */
function readable(markdown: string): string {
  if (markdown.length > LONG) return oneSpaced(markdown);
  const shown = markdown.replace(
    /(`+)(.*?)\1|<(https?:[^>\s]+)>|<\/?[a-z][^>]*>|\[\^[^\]\s]+\]:?|&(amp|lt|gt|quot|apos|nbsp);/gi,
    (written: string, tick: string | undefined, _inner: unknown, url: string | undefined, entity: string | undefined) =>
      tick ? written : (url ?? ENTITIES[entity?.toLowerCase() ?? ''] ?? ''),
  );
  return oneSpaced(plainText(shown).replace(/\\([!-/:-@[-`{-~])/g, '$1'));
}

interface Hit {
  block: Block;
  at: number;
}

interface Query {
  /** What was typed, with the words together however the document wraps them. */
  phrase: RegExp;
  inHeading: RegExp;
  /** Its words, each from the start of a word: "one" is not in "phone". The longest is first, with the fewest places to look in. */
  words: RegExp[];
}

// Matched on the text as written, never on a lowercased copy: "İ" is two characters in lower case, and every place after it moves.
function queryOf(typed: string): Query {
  const parts = typed.split(/\s+/);
  const exact = (part: string) => part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  const phrase = parts.map(exact).join('\\s+');
  return {
    phrase: new RegExp(phrase, 'i'),
    inHeading: new RegExp(`^\\s{0,3}#{1,6}\\s.*${phrase}`, 'im'),
    words: [...new Set(parts)]
      .sort((a, b) => b.length - a.length)
      .map((part) => new RegExp(/^[a-z0-9]/i.test(part) ? `(?<![a-z0-9])${exact(part)}` : exact(part), 'gi')),
  };
}

const placeOf = (word: RegExp, text: string) => text.search(word);

const APART = 3;

/** How well a document answers, from its text as written: 0 in a heading, 1 in the text, 2 with its words in one line, 3 with them apart. */
function quickRank(raw: string, { phrase, inHeading, words }: Query): number | undefined {
  if (phrase.test(raw)) return inHeading.test(raw) ? 0 : 1;
  if (words.length === 1 || words.some((word) => placeOf(word, raw) < 0)) return undefined;
  // The longest word first: most lines are done with after one look.
  if (raw.split('\n').some((line) => words.every((word) => placeOf(word, line) >= 0))) return 2;
  return APART;
}

/** Where the most of the words are near each other. */
function closest(words: RegExp[], text: string): number {
  const places = words
    .flatMap((word, which) => [...text.matchAll(word)].map(({ index }) => ({ index, which })))
    .sort((a, b) => a.index - b.index);
  const lastOf = words.map(() => -Infinity);
  let best = 0;
  let most = 0;
  for (const { index, which } of places) {
    lastOf[which] = index;
    const near = lastOf.filter((last) => index - last < NEAR);
    if (near.length <= most) continue;
    most = near.length;
    best = Math.min(...near);
  }
  return best;
}

/** Where a reader sees it: the words together, in a heading before the text, or the first block that has the most of them. */
function findIn(markdown: string, { phrase, words }: Query): Hit | undefined {
  const blocks = textBlocks(markdown);
  const together = blocks.filter(({ text }) => phrase.test(text));
  const first = together.find(({ heading }) => heading) ?? together[0];
  if (first) return { block: first, at: first.text.search(phrase) };
  let best: Hit | undefined;
  let most = 0;
  const seen = new Set<RegExp>();
  for (const block of blocks) {
    const here = words.filter((word) => placeOf(word, block.text) >= 0);
    for (const word of here) seen.add(word);
    if (here.length <= most) continue;
    most = here.length;
    best = { block, at: closest(here, block.text) };
  }
  return seen.size === words.length ? best : undefined;
}

const widthOf = (text: string) => [...text].reduce((width, char) => width + (WIDE.test(char) ? 2 : 1), 0);

/** The text around a place in it, from the start of a sentence if one is near. */
export function snippetAt(text: string, at: number): string {
  let start = 0;
  if (widthOf(text.slice(Math.max(0, at - 2 * LEAD_WIDTH), at)) > LEAD_WIDTH) {
    let from = at;
    for (let width = 0; from > 0 && width < LEAD_WIDTH; from -= 1) width += widthOf(text[from - 1]!);
    const lead = text.slice(from, at);
    const starts = (pattern: RegExp) => [...lead.matchAll(pattern)].at(0);
    const found = starts(/[。！？；]\s*|[.!?;]\s+/g) ?? starts(/[，、：]\s*|[,:]\s+| [·—–-] /g) ?? starts(/\s/g);
    start = found ? from + found.index + found[0].length : from;
  }
  let end = start;
  for (let width = 0; end < text.length && width < SNIPPET_WIDTH; end += 1) width += widthOf(text[end]!);
  const cut = start > 0 && !/[。！？；.!?;]\s*$/.test(text.slice(Math.max(0, start - 4), start));
  return `${cut ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

/** Documents that say it, with the words around it. The ones already found by title or path are left out. */
export async function searchText(
  root: string,
  rawQuery: string,
  shouldStop: () => boolean = () => false,
): Promise<DocumentSearch> {
  const typed = rawQuery.trim();
  if (typed.length < 2) return { query: typed, matches: [], scanned: 0, truncated: false };
  const query = queryOf(typed);
  const deadline = Date.now() + TIME_LIMIT_MS;
  const { documents, truncated: walkTruncated } = await walkDocuments(root, { shouldStop });
  const agents = [...(await agentFolders(root))].map((folder) => folder + sep);
  let ranked: Array<{ doc: WalkedDocument; rank: number; own: boolean }> = [];
  let scanned = 0;
  while (scanned < documents.length && Date.now() < deadline && !shouldStop()) {
    const batch = documents.slice(scanned, scanned + BATCH);
    await Promise.all(batch.map(async (doc) => {
      const absPath = join(root, doc.path);
      const rank = quickRank(await readStart(absPath), query);
      if (rank !== undefined) ranked.push({ doc, rank, own: agents.some((folder) => absPath.startsWith(folder)) });
    }));
    scanned += batch.length;
  }
  // Words that are only somewhere in the same document are an answer when there is no better one.
  if (ranked.some(({ rank }) => rank < APART)) ranked = ranked.filter(({ rank }) => rank < APART);
  // An agent's notes to itself come after what was written for everyone.
  ranked.sort((a, b) => Number(a.own) - Number(b.own) || a.rank - b.rank || b.doc.mtimeMs - a.doc.mtimeMs);

  // Only the ones to show are read as their reader sees them. What is in a link's address or a comment is not there.
  const matches: DocumentSearch['matches'] = [];
  let next = 0;
  while (matches.length < LIMIT && next < ranked.length && !shouldStop()) {
    const batch = ranked.slice(next, next + LIMIT - matches.length);
    next += batch.length;
    const shown = await Promise.all(batch.map(({ doc }) => matchIn(root, doc, typed, query)));
    matches.push(...shown.filter((match) => match !== undefined));
  }
  return { query: typed, matches, scanned, truncated: walkTruncated || scanned < documents.length || next < ranked.length };
}

async function matchIn(root: string, doc: WalkedDocument, typed: string, query: Query): Promise<DocumentSearch['matches'][number] | undefined> {
  const absPath = join(root, doc.path);
  const title = await documentTitle(absPath, doc.mtimeMs);
  const name = isFolderPage(doc.name) ? (doc.path.split('/').at(-2) ?? '') : doc.name;
  if ([title, name].some((text) => text?.toLowerCase().includes(typed.toLowerCase()))) return undefined;
  const typedPath = pathQuery(root, typed);
  if (typedPath?.dropped(doc.path) === 0 && typedPath.isItself(doc.path)) return undefined;
  const hit = findIn(await readStart(absPath), query);
  if (!hit) return undefined;
  return {
    name: doc.name,
    path: doc.path,
    type: 'file',
    mtime: new Date(doc.mtimeMs).toISOString(),
    ...(title ? { title } : {}),
    trail: await trailOf(root, doc.path),
    snippet: snippetAt(hit.block.text, hit.at),
  };
}

async function readStart(absPath: string): Promise<string> {
  const handle = await open(absPath, 'r').catch(() => undefined);
  if (!handle) return '';
  try {
    const { size } = await handle.stat();
    const buffer = Buffer.allocUnsafe(Math.min(size, READ_BYTES));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    await handle.close();
  }
}
