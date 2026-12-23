import { expect, it } from 'vitest';
import type { MeetingActivitySummary, ZoomActivity } from '@shared/meeting';
import type { Step } from './activity-timeline';
import { transcriptLabel, zoomTimelineItems } from './zoom-activity';

const id = 'mtg_' + 'a'.repeat(32);
const asked = 'req_' + 'b'.repeat(32);
const startedAt = '2026-12-22T05:46:00.000Z';
const createdAt = '2026-12-22T05:47:00.000Z';
const active: ZoomActivity = {
  id, startedAt, title: 'Design review', state: 'speaking', voiceConnectedAt: startedAt,
  requests: [
    { id: asked, createdAt, state: 'result', question: 'Can you share your screen?', reply: 'It is on the screen.' },
    { id: 'req_' + 'c'.repeat(32), createdAt: '2026-12-22T05:49:00.000Z', state: 'unanswered', question: 'How many channels?' },
  ],
};
const ended: MeetingActivitySummary = {
  id, startedAt, endedAt: '2026-12-22T05:52:00.000Z', title: 'Design review', transcript: 'saved', requests: active.requests,
};
const step: Step = {
  kind: 'step', timestamp: '2026-12-22T05:48:00.000Z',
  activity: { activityId: 's', type: 'tool.call.started', createdAt: '2026-12-22T05:48:00.000Z', payload: { itemId: 'zoom:' + asked } },
};
const read = (...args: Parameters<typeof zoomTimelineItems>) => zoomTimelineItems(...args)
  .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
  .map((item) => item.kind === 'message-in' ? item.message.text : item.kind === 'message-out' ? item.text : item.kind === 'system-event' ? item.body : item.kind);

it('reads a meeting as coming, questions, answers after the work on them, and going', () => {
  expect(read({ active: null, meetings: [ended] }, [step], 'nora')).toEqual([
    'Joined Design review', 'Can you share your screen?', 'It is on the screen.', 'How many channels?', 'No reply confirmed', 'Left Design review',
  ]);
  const items = zoomTimelineItems({ active: null, meetings: [ended] }, [step], 'nora');
  expect(items.find((item) => item.kind === 'message-out')!.timestamp > step.timestamp).toBe(true);
  expect(items[1]).toMatchObject({ meta: '6 min · Transcript saved', href: `/agents/nora/channels?c=zoom%3A${id}` });
});

it('counts a meeting once while it ends, and says where a join is stuck', () => {
  expect(read({ active, meetings: [ended] }, [], 'nora')).not.toContain('Left Design review');
  expect(read({ active: { ...active, state: 'waiting_room', requests: [] }, meetings: [] }, [], 'nora')).toEqual(['Waiting in the lobby']);
});

it('only shows live transcription after the agent connects', () => {
  expect(transcriptLabel({ ...active, state: 'waiting_room' })).toBeNull();
  expect(transcriptLabel(active)).toBe('Live transcript');
});
