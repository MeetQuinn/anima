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
    endedAt: '2026-12-10T19:29:00.000Z',
    id: 'shell-1',
    kind: 'shell',
    startedAt: '2026-12-10T19:28:15.000Z',
    status: 'failed',
  },
];

const activities: Activity[] = [
  {
    activityId: 'a1',
    createdAt: '2026-12-10T19:20:00.000Z',
    payload: {
      itemId,
      parentToolCallId: 'toolu_parent',
      subRunId: 'agent-1',
      provider: 'claude-code',
      providerToolId: 'toolu_child',
      providerToolName: 'Read',
      target: '/repo/web/src/lib/agent-work-state.ts',
      tool: 'claude.Read',
    },
    type: 'tool.call.started',
  },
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

  it('opens the task list from the background label and shows a task in read-only detail', () => {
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
    expect(within(panel).getByText('1 running · 1 ended')).toBeTruthy();
    expect(within(panel).getByText('Subagent')).toBeTruthy();
    // The start time renders on the viewer's local clock.
    const started = clockHM(tasks[0]!.startedAt!);
    expect(within(panel).getByText(`general-purpose · Running · started ${started} · running 23m`, { exact: false })).toBeTruthy();
    expect(within(panel).getByText('Shell')).toBeTruthy();
    expect(within(panel).getByText(/Failed · started .* · ran 45s/)).toBeTruthy();

    const subagent = within(panel).getByRole('button', { name: /Review the console diff/ });
    fireEvent.click(subagent);
    expect(subagent.getAttribute('aria-expanded')).toBe('true');
    expect(within(panel).getByText('@andrew')).toBeTruthy();
    expect(within(panel).getByText(/Inspect the subagents/)).toBeTruthy();
    expect(within(panel).getByText('agent-1')).toBeTruthy();
    expect(within(panel).getByText(/agent-work-state\.ts/)).toBeTruthy();

    fireEvent.click(within(panel).getByRole('button', { name: /pnpm test/ }));
    expect(within(panel).getByText('No steps for this task in the loaded activity.')).toBeTruthy();
    expect(within(panel).getByText('Unknown')).toBeTruthy();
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
    expect(screen.getByText('1 of 40 running shown')).toBeTruthy();
  });
});
