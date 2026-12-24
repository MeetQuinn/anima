import { basename } from 'node:path';

/**
 * Agents name a document by its path, and the list shows its title. So a path
 * finds the document too, in any form one is passed on: whole, from the home
 * folder, a piece of it, in backquotes, with a line number.
 *
 * Undefined when what was typed isn't a path. Otherwise picks the paths it
 * means: `true` for the file or folder itself, `false` for what is inside or
 * only begins like it.
 */
export function pathQuery(root: string, typed: string): ((paths: string[]) => Map<string, boolean>) | undefined {
  if (!typed.includes('/')) return undefined;
  const parts = typed
    .replace(/^[`'"]+|[`'"]+$/g, '')
    .replace(/(\.\w+)(?:#.*|:\d.*)$/, '$1')
    .toLowerCase()
    .split('/')
    .filter((part) => part && !/^(\.{1,2}|~)$/.test(part));
  if (parts.length === 0) return undefined;
  const own = basename(root).toLowerCase();
  // What stands in front is dropped until the rest is found here. One name alone
  // is in too many places, unless it is known to be right under this folder.
  const tails = parts
    .map((_, index) => parts.slice(index).join('/'))
    .filter((tail, index) => index === 0 || tail.includes('/') || parts[index - 1] === own);
  const page = (path: string) => path.replace(/\/readme\.(md|markdown)$/, '');
  return (paths) => {
    for (const tail of tails) {
      const found = paths.filter((path) => `/${path.toLowerCase()}`.includes(`/${tail}`));
      if (found.length > 0) return new Map(found.map((path) => [path, page(path.toLowerCase()) === page(tail)]));
    }
    return new Map();
  };
}
