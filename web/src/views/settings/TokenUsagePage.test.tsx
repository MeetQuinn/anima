import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import TokenUsagePage, { commonCoverageStart, formatShare, rankAgents } from './TokenUsagePage';

const api = vi.hoisted(() => ({ fetchAgentTokenUsage: vi.fn() }));

// The panel renders UsageHeatmap, which observes its scroll container so a
// resize cannot strand the reader on the empty oldest weeks. jsdom has no
// ResizeObserver. The behaviour itself is pinned in UsageHeatmap.test.tsx; here
// the stub only needs to exist, so it is inert on purpose — a version that
// fired the callback would be asserting the heatmap's job from the wrong file.
vi.stubGlobal(
  'ResizeObserver',
  class {
    disconnect() {}
    observe() {}
    unobserve() {}
  },
);

function agent(agentId: string, agentName: string, totalTokens: number, extra: Record<string, unknown> = {}) {
  return {
    agentId,
    agentName,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    days:
      totalTokens > 0
        ? [
            {
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
              date: '2026-08-04',
              inputTokens: totalTokens,
              outputTokens: 0,
              reasoningOutputTokens: 0,
              reportedRuns: 2,
              totalTokens,
              unknownRuns: 0,
            },
          ]
        : [],
    inputTokens: totalTokens,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    reportedRuns: totalTokens > 0 ? 2 : 0,
    totalTokens,
    unknownRuns: totalTokens > 0 ? 0 : 1,
    ...extra,
  };
}

function report(agents: ReturnType<typeof agent>[]) {
  return {
    agents,
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 0,
    from: '2025-08-10',
    inputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    reportedRuns: 2,
    through: '2026-08-04',
    timezone: 'Asia/Shanghai',
    totalTokens: agents.reduce((sum, entry) => sum + entry.totalTokens, 0),
    unknownRuns: 1,
  };
}

vi.mock('@/api/token-usage', () => ({
  currentTokenUsageRange: () => ({
    from: '2025-08-10',
    gridThrough: '2026-08-08',
    through: '2026-08-04',
    timezone: 'Asia/Shanghai',
  }),
  fetchAgentTokenUsage: api.fetchAgentTokenUsage,
  localDate: (value: Date) => {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  },
}));

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <TokenUsagePage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('TokenUsagePage', () => {
  it('starts aggregate exact coverage only when every agent is covered', () => {
    expect(commonCoverageStart([
      '2026-08-01T00:00:00.000Z',
      '2026-08-03T00:00:00.000Z',
    ])).toBe('2026-08-03T00:00:00.000Z');
    expect(commonCoverageStart(['2026-08-01T00:00:00.000Z', undefined])).toBeUndefined();
  });

  it('ranks by usage and breaks ties on name so refetches do not reshuffle', () => {
    const order = rankAgents([agent('c', 'Cleo', 10), agent('a', 'Ada', 10), agent('b', 'Bo', 90)]);
    expect(order.map((entry) => entry.agentName)).toEqual(['Bo', 'Ada', 'Cleo']);
  });

  it('keeps a small share readable instead of rounding it to zero', () => {
    expect(formatShare(0.04)).toBe('0.0');
    expect(formatShare(0.9)).toBe('0.9');
    expect(formatShare(0.97)).toBe('1');
    expect(formatShare(54.4)).toBe('54');
  });

  it('shows the total and since when, the busiest day, and every agent that used any', async () => {
    api.fetchAgentTokenUsage.mockResolvedValue(
      report([
        agent('bram', 'Bram', 0),
        ...Array.from({ length: 12 }, (_, index) => agent(`a${index}`, `Agent ${index}`, 100 + index)),
        agent('mira', 'Mira', 350, { avatarUrl: 'https://avatars.example/mira.png' }),
      ]),
    );
    renderPanel();

    const list = within(await screen.findByRole('list', { name: 'Agents' }));
    // The report covers at most 52 weeks, so nothing may claim to be a lifetime total.
    expect(screen.getByText(/^tokens since /)).toBeTruthy();
    expect(screen.getByText(/on the busiest day/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/lifetime|all.time|total ever/i);

    // Most first, nobody cut off, and no row for an agent that used nothing.
    const rows = list.getAllByRole('link');
    expect(rows).toHaveLength(13);
    expect(rows[0]?.textContent).toContain('Mira');
    expect(rows[0]?.getAttribute('href')).toBe('/agents/mira/profile');
    expect(rows[0]?.querySelector('img')?.getAttribute('src')).toBe('https://avatars.example/mira.png');
    expect(list.queryByText('Bram')).toBeNull();

    // Measured usage still reads as measured while exact tracking is incomplete.
    expect(screen.getByLabelText(/tokens · partial tracking/)).toBeTruthy();
  });
});
