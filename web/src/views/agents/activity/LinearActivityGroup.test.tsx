import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { ActivityFeedItem } from '@/lib/activity-feed';
import { buildMessageFeed } from '@/lib/activity-feed';
import type { MessageGroup } from '@/lib/message-model';
import { LinearActivityGroup } from './LinearActivityGroup';

const timestamp = '2026-11-04T09:00:00Z';
const surface = { kind: 'channel' as const, platform: 'linear', issueKey: 'ANI-30', issueTitle: 'Clear activity', label: 'ANI-30', href: 'https://linear.app/example/issue/ANI-30' };
const group = (items: ActivityFeedItem[]): MessageGroup => ({
  author: { key: 'agent', name: 'Ada', initial: 'A', isAgent: true }, surfaceKey: 'linear:ANI-30', surface, startTs: timestamp,
  items: items.map((item, index) => ({ item, key: String(index) })),
});

it('separates progress from a result using recorded types', () => {
  const items = buildMessageFeed({ entries: ['thought', 'response'].map((linearKind, index) => ({
    direction: 'out' as const, kind: 'message' as const, messageId: String(index), text: index ? 'The result' : 'The body says Done but this is progress',
    linearKind: linearKind as 'thought' | 'response', platform: 'linear', issueKey: 'ANI-30', issueTitle: 'Clear activity', timestamp,
    source: { kind: 'activity' as const, id: String(index) },
  })) });
  render(<LinearActivityGroup group={group(items)} agentId="ada" agentName="Ada" />);
  expect(screen.getByText('shared a progress update')).toBeTruthy();
  expect(screen.getByText('sent a result')).toBeTruthy();
  expect(screen.getByText('The body says Done but this is progress')).toBeTruthy();
});

it('uses agentName for mentions and full verb phrases for session messages', () => {
  const items = buildMessageFeed({ entries: [
    {
      direction: 'in' as const, kind: 'message' as const, messageId: 'm1', text: 'Ping',
      linearKind: 'mention', platform: 'linear', issueKey: 'ANI-30', timestamp,
      source: { kind: 'inbox' as const, id: 'm1' },
    },
    {
      direction: 'in' as const, kind: 'message' as const, messageId: 'm2', text: 'Hello',
      linearKind: 'session', platform: 'linear', issueKey: 'ANI-30', timestamp,
      source: { kind: 'inbox' as const, id: 'm2' },
    },
  ] });
  const { rerender } = render(<LinearActivityGroup group={group(items)} agentId="ada" agentName="Ada" />);
  expect(screen.getByText('mentioned Ada')).toBeTruthy();
  expect(screen.getByText('sent a session message')).toBeTruthy();
  rerender(<LinearActivityGroup group={group(items)} agentId="ada" />);
  expect(screen.getByText('mentioned the agent')).toBeTruthy();
});

it('keeps missing semantic information generic rather than deriving it from the body', () => {
  const item: ActivityFeedItem = { kind: 'message-out', text: 'Done', platform: 'linear', timestamp, surface, isEdit: false };
  render(<LinearActivityGroup group={group([item])} agentId="ada" />);
  expect(screen.getByText('replied')).toBeTruthy();
  expect(screen.queryByText('sent a result')).toBeNull();
});
