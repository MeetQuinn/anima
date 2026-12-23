import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import type { MeetingActivitySummary, ZoomActivity } from '@shared/meeting';
import { buildTimelineByDay, type Step } from '@/lib/activity-timeline';
import { groupZoomActivity, transcriptLabel } from '@/lib/zoom-activity';
import { ZoomActivityGroup } from './ZoomActivityGroup';

vi.mock('@/api/zoom', () => ({
  fetchZoomTranscript: vi.fn(async () => ({
    segments: [{ speaker: 'room', startMs: 10, endMs: 20, text: 'Earlier speaker' }],
  })),
  fetchLiveZoomConversation: vi.fn(async () => ({
    segments: [
      { speaker: 'room', startMs: 10, endMs: 20, text: 'Earlier speaker' },
      { speaker: 'agent', startMs: 30, endMs: 40, text: 'One second.' },
      { speaker: 'room', startMs: 50, endMs: 60, text: '来得及吗？' },
      { speaker: 'agent', startMs: 70, endMs: 80, text: '我去看看。' },
      { speaker: 'room', startMs: 90, endMs: 100, text: '还有一个问题。' },
    ],
  })),
}));

vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
});

const id = 'mtg_' + 'a'.repeat(32);
const requestId = 'req_' + 'b'.repeat(32);
const startedAt = '2026-12-22T05:46:00.000Z';
const createdAt = '2026-12-22T05:47:00.000Z';
const endedAt = '2026-12-22T05:52:00.000Z';
const active: ZoomActivity = {
  id, startedAt, title: 'Design review', state: 'speaking', voiceConnectedAt: startedAt,
  requests: [
    { id: requestId, createdAt, state: 'result', question: '能共享屏幕吗？', reply: '可以发张截图给我。' },
    { id: 'req_' + 'c'.repeat(32), createdAt, state: 'pending', question: '有几个频道？' },
  ],
};
const ended: MeetingActivitySummary = { id, startedAt, endedAt, title: 'Design review', transcript: 'not_saved' };

function step(itemId: string, timestamp = createdAt): Step {
  return {
    kind: 'step', timestamp,
    activity: {
      activityId: itemId, type: 'tool.call.started', createdAt: timestamp,
      payload: { itemId, tool: 'claude.read', providerToolName: 'Read', target: 'notes.md' },
    },
  };
}

it('keeps Slack and unowned steps in place and splits their folds at the Zoom entry', () => {
  const before = step('slack', '2026-12-22T05:45:00.000Z');
  const after = step('slack-followup');
  const unknown = step('zoom:req_' + 'd'.repeat(32));
  const request = step('zoom:' + requestId);
  const joined = step('meeting-joined:' + id);
  const steps = [before, joined, request, after, unknown];
  const { groups, remaining } = groupZoomActivity({ active, meetings: [ended] }, steps);
  expect(remaining).toEqual([before, after, unknown]);
  expect(groups).toHaveLength(1);
  expect(groups[0]!.turns[0]!.steps).toEqual([request]);
  expect(groups[0]!.steps).toEqual([joined]);
  const entries = buildTimelineByDay([], remaining, groups).flatMap(([, items]) => items);
  expect(entries.map(e => e.type)).toEqual(['fold', 'zoom', 'fold']);
  expect(groupZoomActivity(undefined, steps).remaining).toBe(steps);
});

it('keeps each earlier Zoom visit separate and does not infer missing words from runtime output', () => {
  const request = step('zoom:' + requestId);
  const otherVisit = { ...ended, id: 'mtg_' + 'd'.repeat(32), startedAt: '2026-12-22T06:00:00.000Z', endedAt: '2026-12-22T06:05:00.000Z' };
  const grouped = groupZoomActivity({ active: null, meetings: [otherVisit, ended] }, [request]);
  expect(grouped.groups[0]!.turns).toHaveLength(0);
  expect(grouped.groups[1]!.turns[0]!.steps).toEqual([request]);
  expect(grouped.groups[1]!.turns[0]!.request).toBeUndefined();
  expect(groupZoomActivity({ active: null, meetings: [{ ...ended, requests: [] }] }, [request]).remaining).toEqual([request]);
});

it('labels an existing agent note separately from speech and keeps the tools collapsed', () => {
  const tool = step('zoom:' + requestId);
  const note: Step = {
    kind: 'step', timestamp: createdAt, activity: {
      activityId: 'note', type: 'agent.text', createdAt,
      payload: { itemId: 'zoom:' + requestId, text: 'Checked the open channels.' },
    },
  };
  const { groups } = groupZoomActivity({ active: null, meetings: [ended] }, [tool, note]);
  render(<MemoryRouter><ZoomActivityGroup group={groups[0]!} agentId="nora" agentName="Nora" /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: /Design review/ }));
  expect(screen.getByText(/Nora’s work/)).toBeTruthy();
  expect(screen.getByText('Checked the open channels.')).toBeTruthy();
  expect(screen.queryByText('Reply ready')).toBeNull();
  expect(screen.getByText('1 step').closest('details')!.open).toBe(false);
});

it('only shows live transcription after the agent connects', () => {
  expect(transcriptLabel({ ...active, state: 'waiting_room' })).toBeNull();
  expect(transcriptLabel({ ...active, state: 'waiting_permission' })).toBeNull();
  expect(transcriptLabel(active)).toBe('Live transcript');
});

it('previews live speech, keeps work separate and opens the saved transcript after the meeting', async () => {
  const client = new QueryClient();
  const view = (live: ZoomActivity | null) => {
    const { groups } = groupZoomActivity({ active: live, meetings: live ? [] : [{
      ...ended, transcript: 'saved', requests: [active.requests[0]!],
    }] }, [step('zoom:' + requestId)]);
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/agents/nora/activity?team=blue']}>
          <ZoomActivityGroup group={groups[0]!} key={live ? 'live' : 'ended'} agentId="nora" agentName="Nora" />
        </MemoryRouter>
      </QueryClientProvider>
    );
  };
  const { rerender } = render(view(active));
  const meeting = () => screen.getByRole('button', { name: /Design review/ });
  expect(meeting().getAttribute('aria-expanded')).toBe('true');
  expect(await screen.findByText('我去看看。')).toBeTruthy();
  expect(screen.queryByText('Earlier speaker')).toBeNull();
  expect(screen.getAllByText('Nora')).toHaveLength(2);
  expect(screen.getAllByText('Room')).toHaveLength(2);
  expect(screen.getByRole('link', { name: 'Open conversation' }).getAttribute('href'))
    .toBe('/agents/nora/channels?c=zoom%3A' + id + '&team=blue');
  expect(screen.queryByText('Reply ready')).toBeNull();
  fireEvent.click(screen.getByText(/Nora’s work/));
  expect(screen.getByText('能共享屏幕吗？')).toBeTruthy();
  expect(screen.getByText('Working…')).toBeTruthy();
  const steps = screen.getByText('1 step').closest('details')!;
  fireEvent.click(screen.getByText('1 step'));
  expect(steps.open).toBe(true);
  expect(within(steps).getByText('notes.md')).toBeTruthy();
  rerender(view({ ...active }));
  expect(steps.open).toBe(true);
  rerender(view(null));
  expect(meeting().getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(meeting());
  expect(screen.getByText('Left Zoom')).toBeTruthy();
  expect(screen.queryByText('我去看看。')).toBeNull();
  expect(screen.getByText('能共享屏幕吗？')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'View transcript' }));
  expect(await screen.findByText('Earlier speaker')).toBeTruthy();
});
