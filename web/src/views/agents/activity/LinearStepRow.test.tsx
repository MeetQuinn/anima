import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { buildActivityFeed } from '@/lib/activity-feed';
import { LinearStepRow } from './AuditRows';

vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
});

const row = (type: string, payload: Record<string, unknown>) => {
  const [item] = buildActivityFeed({ events: [{ activityId: 'api', createdAt: '2026-11-04T09:00:00Z', type, payload: {
    tool: 'anima.linear.api', operation: 'mutation', fields: ['issueUpdate'], issueKey: 'ANI-30', query: 'PRIVATE_QUERY', ...payload,
  } }] });
  if (item?.kind !== 'linear-api') throw new Error('expected a Linear step');
  return render(<LinearStepRow item={item} time="09:00" />).container;
};

it('says on the row that a change was not confirmed, and the rest on demand', () => {
  const container = row('tool.call.completed', { outcome: 'request_completed' });
  expect(screen.getByText('Update ANI-30 · Change not confirmed')).toBeTruthy();
  fireEvent.click(screen.getByRole('button'));
  expect(container.textContent).toContain('Request completed; the change was not confirmed');
  expect(container.textContent).not.toContain('PRIVATE_QUERY');
});

it.each([
  ['a confirmed change', 'mutation', { outcome: 'request_completed', summary: { success: true } }, 'Linear confirmed the change'],
  ['a read', 'query', { outcome: 'request_completed' }, 'Read completed'],
])('opens to the operation and outcome of %s', (_, operation, payload, outcome) => {
  const container = row('tool.call.completed', { operation, ...payload });
  expect(container.textContent).not.toContain(outcome);
  fireEvent.click(screen.getByRole('button'));
  expect(container.textContent).toContain(`${operation} issueUpdate`);
  expect(container.textContent).toContain(outcome);
});

it('does not claim an outcome it cannot know', () => {
  row('tool.call.failed', { failure: 'network' });
  expect(screen.getByText('Update ANI-30 · Failed, outcome unknown')).toBeTruthy();
});

it('says when a request was never sent, without a remote outcome', () => {
  const container = row('tool.call.failed', { outcome: 'not_sent', httpStatus: 400, failure: 'network' });
  expect(screen.getByText(/Not sent$/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button'));
  expect(container.textContent).not.toMatch(/HTTP|network|outcome unknown/);
});
