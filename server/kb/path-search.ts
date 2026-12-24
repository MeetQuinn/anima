import { lstat, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, sep } from 'node:path';

export interface PathQuery {
  /**
   * How much of what stood in front had to be dropped for a file to match: 0
   * when all of what was typed is in its path. Undefined when it doesn't match.
   * Only the files with the least are meant, wherever they were found.
   */
  dropped(path: string): number | undefined;
  /** The file right where the path says, when there is one with less than this dropped. */
  lookUp(before: number): Promise<{ path: string; dropped: number } | undefined>;
  /** Whether it is the file or folder itself, not something inside it or longer than it. */
  isItself(path: string): boolean;
}

const page = (path: string) => path.replace(/\/readme\.(md|markdown)$/, '');

/**
 * Agents name a document by its path, and the list shows its title. So a path
 * finds the document too, in any form one is passed on: whole, from the home
 * folder, a piece of it, in backquotes, with a line number or a full stop after
 * it. Undefined when what was typed isn't a path.
 */
export function pathQuery(root: string, typed: string): PathQuery | undefined {
  if (!typed.includes('/')) return undefined;
  const written = typed
    .replace(/^[`'"(（「]+|[`'")）」.,;:!?，。；：！？]+$/g, '')
    .replace(/(\.\w+)(?:#.*|:\d.*)$/, '$1')
    .replace(/^~(?=\/)/, homedir());
  const parts = (written.startsWith(`${root}/`) ? written.slice(root.length) : written)
    .split('/')
    .filter((part) => part && !/^\.{1,2}$/.test(part));
  if (parts.length === 0) return undefined;
  const own = basename(root).toLowerCase();
  // One name alone is in too many places, unless it is known to be right under this folder.
  const tails = parts
    .map((_, index) => ({ index, tail: parts.slice(index).join('/') }))
    .filter(({ index, tail }) => index === 0 || tail.includes('/') || parts[index - 1]!.toLowerCase() === own);
  const lowered = tails.map(({ index, tail }) => ({ index, tail: tail.toLowerCase() }));
  const match = (path: string) => lowered.find(({ tail }) => `/${path.toLowerCase()}`.includes(`/${tail}`));
  return {
    dropped: (path) => match(path)?.index,
    lookUp: async (before) => {
      for (const { index, tail } of tails) {
        if (index >= before) break;
        if (await isFileInside(root, tail)) return { path: tail, dropped: index };
      }
      return undefined;
    },
    isItself: (path) => {
      const found = match(path);
      return found !== undefined && page(path.toLowerCase()) === page(found.tail);
    },
  };
}

/** A file of this folder. One reached through a link that leads out of it is not. */
async function isFileInside(root: string, path: string): Promise<boolean> {
  try {
    const absPath = join(root, path);
    return (await lstat(absPath)).isFile() && (await realpath(absPath)).startsWith((await realpath(root)) + sep);
  } catch {
    return false;
  }
}
