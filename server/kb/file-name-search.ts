import { opendir } from 'node:fs/promises';
import { join } from 'node:path';

import type { KbTreeNode } from '../../shared/kb.js';

const MATCH_LIMIT = 200;
const SCAN_LIMIT = 50_000;
const TIME_LIMIT_MS = 1_500;

export interface FileNameSearch {
  matches: KbTreeNode[]; // the nearest matches only, flat, sorted by path
  distance: number; // how far they are from what was looked for; Infinity when there are none
  scanned: number;
  truncated: boolean;
}

// Finds files by name, or by path, under a folder, for the Knowledge base and an agent's
// Files page. It is bounded, and walks level by level, so when a limit cuts it
// short the files near the top have been seen and only deep ones are missing.
export async function searchFileNames(
  root: string,
  distanceOf: (name: string, relPath: string) => number | undefined,
  isVisible: (relPath: string, isDirectory: boolean) => boolean,
  shouldStop: () => boolean = () => false,
): Promise<FileNameSearch> {
  const deadline = Date.now() + TIME_LIMIT_MS;
  const dirs = [''];
  const matches: KbTreeNode[] = [];
  let distance = Infinity;
  let scanned = 0;
  let truncated = false;

  search: for (const dirRelPath of dirs) {
    const dir = await opendir(dirRelPath ? join(root, dirRelPath) : root).catch((error: unknown) => {
      if (!dirRelPath) throw error;
      return undefined;
    });
    if (!dir) continue;
    for await (const entry of dir) {
      const relPath = dirRelPath ? `${dirRelPath}/${entry.name}` : entry.name;
      const isDirectory = entry.isDirectory();
      const isFile = entry.isFile() || entry.isSymbolicLink();
      if ((!isDirectory && !isFile) || !isVisible(relPath, isDirectory)) continue;
      scanned += 1;
      if (scanned > SCAN_LIMIT || Date.now() > deadline || shouldStop()) {
        truncated = true;
        break search;
      }
      if (isDirectory) {
        dirs.push(relPath);
        continue;
      }
      const away = distanceOf(entry.name, relPath);
      if (away === undefined || away > distance) continue;
      if (away < distance) {
        distance = away;
        matches.length = 0;
      }
      matches.push({ name: entry.name, path: relPath, type: 'file' });
      // Far ones never fill it up: a nearer one may come.
      if (matches.length >= MATCH_LIMIT && distance === 0) {
        truncated = true;
        break search;
      }
    }
  }
  matches.sort((a, b) => a.path.toLocaleLowerCase().localeCompare(b.path.toLocaleLowerCase()));
  return { matches, distance, scanned, truncated };
}
