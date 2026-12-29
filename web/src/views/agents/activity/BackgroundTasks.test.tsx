import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { Activity } from '@shared/activity';
import type { AgentMessageRecord } from '@shared/messages';
import type { AgentStatusSummary, ProviderBackgroundTask } from '@shared/snapshot';
import { clockHM } from '@/lib/format';
import { ActivityStatusSummary } from './index';

// Step rows measure truncation with ResizeObserver; jsdom does not ship it.
class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', StubResizeObserver);

const now = new Date('2026-12-10T19:30:00.000Z');
const itemId = 'slack:T1:D1:1796927390.798609';

function statusWith(tasks: ProviderBackgroundTask[] | undefined): AgentStatusSummary {
  return {
    agentId: 'milo',
    health: {
      runtime: {
        providerChildExpected: false,
        providerWork: {
          backgroundTaskCount: 2,
          ...(tasks ? { backgroundTasks: tasks } : {}),
          state: 'background',
        },
      },
      state: 'healthy',
      updatedAt: now.toISOString(),
    },
    itemCount: 1,
    queueDepth: 0,
  };
}

const tasks: ProviderBackgroundTask[] = [
  {
    agentType: 'general-purpose',
    description: 'Review the console diff',
    id: 'agent-1',
    itemId,
    kind: 'subagent',
    startedAt: '2026-12-10T19:07:00.000Z',
    status: 'running',
    toolCallId: 'toolu_parent',
  },
  {
    description: 'pnpm test',
    id: 'shell-1',
    itemId,
    kind: 'shell',
    startedAt: '2026-12-10T19:28:15.000Z',
    status: 'running',
    toolCallId: 'toolu_shell',
  },
  {
    description: 'pnpm lint',
    endedAt: '2026-12-10T19:29:00.000Z',
    id: 'shell-2',
    kind: 'shell',
    startedAt: '2026-12-10T19:28:15.000Z',
    status: 'failed',
  },
  {
    description: 'Check the copy',
    endedAt: '2026-12-10T19:27:00.000Z',
    id: 'agent-2',
    kind: 'subagent',
    startedAt: '2026-12-10T19:20:00.000Z',
    status: 'completed',
  },
];

const step = (
  activityId: string, createdAt: string, subRunId: string, payload: Record<string, unknown>, type = 'tool.call.started',
): Activity => ({
  activityId,
  createdAt,
  payload: { itemId, provider: 'claude-code', subRunId, ...payload },
  type,
});
const bash = { providerToolName: 'Bash', tool: 'claude.Bash' };

const activities: Activity[] = [
  step('a1', '2026-12-10T19:15:00.000Z', 'agent-1', {
    ...bash, command: 'pnpm test --run', providerToolId: 'toolu_shell', target: 'pnpm test',
  }),
  step('a2', '2026-12-10T19:20:00.000Z', 'agent-1', {
    ...bash, command: 'cat agent-work-state.ts', providerToolId: 'toolu_child', target: 'Read the work state',
  }),
  step('b1', '2026-12-10T19:25:00.000Z', 'agent-2', {
    ...bash, command: 'open /design', providerToolId: 'toolu_other', target: 'Open the page',
  }),
  step('b2', '2026-12-10T19:27:00.000Z', 'agent-2', { text: 'Two words were wrong.' }, 'agent.text'),
];

const messages: AgentMessageRecord[] = [
  {
    actorHandle: 'andrew',
    channelId: 'D1',
    direction: 'in',
    kind: 'message',
    messageId: 'm1',
    platform: 'slack',
    source: { id: itemId, kind: 'inbox' },
    text: 'Inspect the subagents',
    timestamp: '2026-12-10T19:06:00.000Z',
  },
];

describe('ActivityStatusSummary background work', () => {
  it('keeps the plain label when the provider sends no task detail', () => {
    render(<ActivityStatusSummary latestActivity={undefined} now={now} status={statusWith(undefined)} />);
    expect(screen.getByText('Background (2)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Background/ })).toBeNull();
  });

  it('lists running work by who started it, with the latest step, and opens a task in place', () => {
    render(
      <ActivityStatusSummary
        backgroundTaskSources={{ activities, messages }}
        latestActivity={undefined}
        now={now}
        status={statusWith(tasks)}
      />,
    );
    const toggle = screen.getByRole('button', { name: /Background \(2\)/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('region', { name: 'Background work' })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const panel = screen.getByRole('region', { name: 'Background work' });
    // The command the subagent started stands under it, inside its list item.
    const subagent = within(panel).getByRole('button', { name: /Review the console diff/ });
    const command = within(panel).getByRole('button', { name: /pnpm test/ });
    expect(subagent.closest('li')!.contains(command)).toBe(true);
    expect(subagent.textContent).toContain('Read the work state · 10 min ago');
    expect(subagent.textContent).toContain('23m');

    fireEvent.click(subagent);
    expect(subagent.getAttribute('aria-expanded')).toBe('true');
    expect(within(panel).getByText('@andrew')).toBeTruthy();
    expect(within(panel).getByText(/Inspect the subagents/)).toBeTruthy();
    expect(within(panel).getByText('Read the work state')).toBeTruthy();

    fireEvent.click(command);
    expect(within(panel).getByText('pnpm test --run')).toBeTruthy();
  });

  it('folds what has ended, names a failure on the fold, and opens a subagent on its report', () => {
    render(
      <ActivityStatusSummary
        backgroundTaskSources={{ activities, messages }}
        latestActivity={undefined}
        now={now}
        status={statusWith(tasks)}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Background \(2\)/ }));
    const panel = screen.getByRole('region', { name: 'Background work' });
    expect(within(panel).queryByText('pnpm lint')).toBeNull();
    fireEvent.click(within(panel).getByRole('button', { name: /2 ended.*1 failed/ }));
    expect(within(panel).getByRole('button', { name: /pnpm lint/ }).textContent)
      .toContain(`Failed ${clockHM('2026-12-10T19:29:00.000Z')}`);
    fireEvent.click(within(panel).getByRole('button', { name: /Check the copy/ }));
    expect(within(panel).getByText('Two words were wrong.')).toBeTruthy();
    expect(within(panel).queryByText('Open the page')).toBeNull();
  });

  it('says how many running tasks the list leaves out', () => {
    const status = statusWith([tasks[0]!]);
    status.health!.runtime!.providerWork = {
      ...status.health!.runtime!.providerWork!,
      backgroundTaskCount: 40,
      backgroundTasksTruncated: true,
    };
    render(<ActivityStatusSummary latestActivity={undefined} now={now} status={status} />);
    fireEvent.click(screen.getByRole('button', { name: /Background \(40\)/ }));
    expect(screen.getByText('39 more running')).toBeTruthy();
  });
});
