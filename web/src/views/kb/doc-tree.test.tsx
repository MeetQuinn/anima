import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DocumentFolderPage } from '@shared/kb';
import type { DocSource } from './doc-source';
import { DocRows } from './DocTree';

// The list is the folder as it is on disk: a name is never replaced by a title.

const folders: Record<string, DocumentFolderPage['entries']> = {
  '': [
    { name: 'rfcs', path: 'rfcs', type: 'dir', page: 'rfcs/README.md' },
    { name: 'sources', path: 'sources', type: 'dir' },
    { name: 'report.pdf', path: 'report.pdf', type: 'file' },
    { name: '.env', path: '.env', type: 'file' },
  ],
  rfcs: [
    { name: 'README.md', path: 'rfcs/README.md', type: 'file', title: 'Proposals: the map' },
    { name: '2026-12-29-logs.md', path: 'rfcs/2026-12-29-logs.md', type: 'file', title: 'Why it needs logs' },
  ],
};
const source = {
  id: 'team',
  keys: { folder: (path: string) => ['folder', path] },
  folder: async (path: string) => ({ path, entries: folders[path] ?? [] }),
} as unknown as DocSource;

function list(expanded: string[], selectedPath: string | null = null) {
  const tree = {
    source,
    expanded: new Set(expanded),
    selectedPath,
    onToggle: vi.fn(),
    onOpen: vi.fn(),
    onOpenFolder: vi.fn(),
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DocRows path="" depth={0} tree={tree} />
    </QueryClientProvider>,
  );
  return tree;
}

const rows = () => Array.from(document.querySelectorAll('[data-tree-row]')).map((row) => row.textContent);

afterEach(cleanup);

describe('the list of a knowledge base', () => {
  it('shows folders and files under their own names, with the title for the pointer', async () => {
    list(['rfcs']);
    const file = await screen.findByText('2026-12-29-logs.md');
    expect(rows()).toEqual(['rfcs', 'README.md', '2026-12-29-logs.md', 'sources', 'report.pdf', '1 hidden']);
    expect(file.title).toBe('Why it needs logs\nrfcs/2026-12-29-logs.md');
  });

  it('opens a folder with its README, and closes it without going anywhere', async () => {
    const closed = list([]);
    fireEvent.click(await screen.findByText('rfcs'));
    expect(closed.onToggle).toHaveBeenCalledWith('rfcs');
    expect(closed.onOpenFolder).toHaveBeenCalledWith('rfcs/README.md');
    fireEvent.click(screen.getByText('sources'));
    expect(closed.onOpenFolder).toHaveBeenCalledTimes(1);

    cleanup();
    const open = list(['rfcs']);
    fireEvent.click(await screen.findByText('rfcs'));
    expect(open.onToggle).toHaveBeenCalledWith('rfcs');
    expect(open.onOpenFolder).not.toHaveBeenCalled();
  });

  it('keeps the document being read when its folder is closed and opened again', async () => {
    const tree = list([], 'rfcs/2026-12-29-logs.md');
    fireEvent.click(await screen.findByText('rfcs'));
    expect(tree.onToggle).toHaveBeenCalledWith('rfcs');
    expect(tree.onOpenFolder).not.toHaveBeenCalled();
  });
});
