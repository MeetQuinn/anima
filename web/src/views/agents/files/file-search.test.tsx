import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchAgentHomeDirectory, searchAgentHome } from '@/api/agent-files';
import AgentFiles from './index';

// A home can hold worktrees and node_modules, so searching must not open its
// folders one by one (#643): the search is one request, and the page lists only
// the folders someone opened.

// TreeRow uses ResizeObserver for truncation; jsdom does not ship it.
class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', StubResizeObserver);
window.matchMedia = vi.fn().mockReturnValue({
  matches: false,
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
});

const h = vi.hoisted(() => {
  const rootEntries = [
    { path: 'MEMORY.md', name: 'MEMORY.md', kind: 'file' as const, size: 10 },
    { path: '_worktrees', name: '_worktrees', kind: 'dir' as const },
    { path: 'notes', name: 'notes', kind: 'dir' as const },
  ];
  const notesEntries = [
    { path: 'notes/topic.md', name: 'topic.md', kind: 'file' as const, size: 4 },
  ];
  const worktreesEntries = Array.from({ length: 50 }, (_v, i) => ({
    path: `_worktrees/pkg-${i}`,
    name: `pkg-${i}`,
    kind: 'dir' as const,
  }));
  return { rootEntries, notesEntries, worktreesEntries };
});

vi.mock('@/api/agent-files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/agent-files')>();
  return {
    ...actual,
    fetchAgentHomeDirectory: vi.fn(async (_agentId: string, dir = '') => {
      if (dir === '') {
        return { root: '/tmp/home', dir: '', entries: h.rootEntries, truncated: false };
      }
      if (dir === 'notes') {
        return { root: '/tmp/home', dir: 'notes', entries: h.notesEntries, truncated: false };
      }
      if (dir === '_worktrees') {
        return {
          root: '/tmp/home',
          dir: '_worktrees',
          entries: h.worktreesEntries,
          truncated: false,
        };
      }
      return { root: '/tmp/home', dir, entries: [], truncated: false };
    }),
    searchAgentHome: vi.fn(async (_agentId: string, query: string) => ({
      query,
      matches: [
        { path: '_worktrees/pkg-1/docs/pkg-notes.md', name: 'pkg-notes.md', type: 'file' as const },
      ],
      scanned: 1,
      truncated: false,
    })),
    fetchAgentHomeFile: vi.fn(async () => ({
      path: 'MEMORY.md',
      name: 'MEMORY.md',
      kind: 'markdown' as const,
      size: 10,
      content: '# Memory\n',
    })),
  };
});

function renderFiles() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/agents/juno/files']}>
        <Routes>
          <Route path="/agents/:agentId/files/*" element={<AgentFiles />} />
          <Route path="/agents/:agentId/files" element={<AgentFiles />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('searching an agent home', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('finds a file in a folder nobody opened, without listing that folder', async () => {
    renderFiles();
    await screen.findByText('topic.md');
    const listed = vi.mocked(fetchAgentHomeDirectory).mock.calls.length;

    fireEvent.change(screen.getByLabelText('Search file names'), { target: { value: 'pkg' } });

    // The match is marked, so the name is in pieces; its row holds all of it.
    const row = await waitFor(() => {
      const found = document.querySelector('[data-path="_worktrees/pkg-1/docs/pkg-notes.md"]');
      expect(found).toBeTruthy();
      return found!;
    });
    expect(row.textContent).toBe('pkg-notes.md');
    expect(screen.getByText('_worktrees/pkg-1/docs')).toBeTruthy();
    expect(screen.queryByText('topic.md')).toBeNull();
    expect(vi.mocked(searchAgentHome)).toHaveBeenCalledWith('juno', 'pkg', expect.any(AbortSignal));
    expect(vi.mocked(fetchAgentHomeDirectory).mock.calls.length).toBe(listed);
  });
});
