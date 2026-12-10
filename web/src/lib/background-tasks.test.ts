import { describe, expect, it } from 'vitest';

import type { Activity } from '@shared/activity';
import type { AgentMessageRecord } from '@shared/messages';
import type { ProviderBackgroundTask } from '@shared/snapshot';
import { backgroundTaskActivities, backgroundTaskElapsed, backgroundTaskMessage } from './background-tasks';

const row = (activityId: string, createdAt: string, payload: Record<string, unknown>): Activity => ({
  activityId,
  createdAt,
  payload,
  type: 'tool.call.started',
});

const subagent: ProviderBackgroundTask = {
  description: 'Review',
  id: 'agent-1',
  kind: 'subagent',
  startedAt: '2026-12-10T19:00:00.000Z',
  status: 'running',
  toolCallId: 'toolu_launch',
};

describe('backgroundTaskActivities', () => {
  it('prefers the task stream, oldest first, keeping the latest rows', () => {
    const activities = [
      row('late', '2026-12-10T19:03:00.000Z', { subRunId: 'agent-1' }),
      row('launch', '2026-12-10T19:00:00.000Z', { providerToolId: 'toolu_launch' }),
      row('other', '2026-12-10T19:01:00.000Z', { subRunId: 'agent-2' }),
      row('early', '2026-12-10T19:02:00.000Z', { subRunId: 'agent-1' }),
      row('first', '2026-12-10T19:01:30.000Z', { subRunId: 'agent-1' }),
    ];
    expect(backgroundTaskActivities(subagent, activities, 2).map((a) => a.activityId)).toEqual(['early', 'late']);
  });

  it('falls back to the launching tool call and shows nothing without one', () => {
    const activities = [row('launch', '2026-12-10T19:00:00.000Z', { providerToolId: 'toolu_launch' })];
    expect(backgroundTaskActivities(subagent, activities).map((a) => a.activityId)).toEqual(['launch']);
    expect(backgroundTaskActivities({ ...subagent, toolCallId: undefined }, activities)).toEqual([]);
  });
});

describe('backgroundTaskMessage', () => {
  it('finds the inbound message of the owning item only', () => {
    const message = (id: string, direction: 'in' | 'out', source: AgentMessageRecord['source']): AgentMessageRecord => ({
      direction,
      kind: 'message',
      messageId: id,
      source,
      text: id,
      timestamp: '2026-12-10T19:00:00.000Z',
    });
    const messages = [
      message('reply', 'out', { id: 'item-1', kind: 'activity' }),
      message('other', 'in', { id: 'item-2', kind: 'inbox' }),
      message('start', 'in', { id: 'item-1', kind: 'inbox' }),
    ];
    expect(backgroundTaskMessage({ ...subagent, itemId: 'item-1' }, messages)?.messageId).toBe('start');
    expect(backgroundTaskMessage(subagent, messages)).toBeUndefined();
  });
});

describe('backgroundTaskElapsed', () => {
  it('measures to now while running and to the end once ended', () => {
    const now = new Date('2026-12-10T20:04:30.000Z');
    expect(backgroundTaskElapsed(subagent, now)).toBe('1h 4m');
    expect(backgroundTaskElapsed({ ...subagent, endedAt: '2026-12-10T19:00:45.000Z' }, now)).toBe('45s');
    expect(backgroundTaskElapsed({ ...subagent, startedAt: '2026-12-08T18:00:00.000Z' }, now)).toBe('2d 2h');
    expect(backgroundTaskElapsed({ ...subagent, startedAt: undefined }, now)).toBeUndefined();
  });
});
