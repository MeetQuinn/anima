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
  expect(items[1]).toMatchObject({ meta: '6 min · Conversation saved', href: `/agents/nora/channels?c=zoom%3A${id}` });
});

it('gives a request to whoever asked, with the talk before it, and says nothing about a closed one', () => {
  const said = (speakerName: string | undefined, text: string) => ({ speaker: 'room' as const, speakerName, text, startMs: 0, endMs: 1 });
  const items = zoomTimelineItems({ active: null, meetings: [{ ...ended, requests: [
    { id: asked, createdAt, state: 'result', heard: [said('Alice', 'Hi.'), said(undefined, 'Hello'), said('Bob', 'So,'), said('Bob', 'is it ready?')], reply: 'It is.', repliedAt: '2026-12-22T05:47:30.000Z' },
    { id: 'req_' + 'c'.repeat(32), createdAt: '2026-12-22T05:49:00.000Z', state: 'cancel', heard: [said(undefined, 'Never mind')] },
  ] }] }, [step], 'nora').slice(2);
  expect(items.map((item) => item.kind === 'message-in'
    ? [item.message.actorDisplayName, item.message.text, item.before?.map((turn) => turn.name)] : [item.kind, item.timestamp])).toEqual([
    ['Bob', 'So, is it ready?', ['Alice', 'Room']], ['message-out', '2026-12-22T05:47:30.000Z'], ['Room', 'Never mind', []],
  ]);
});

it('shows a noted discussion without inventing an answer or reporting a missed reply', () => {
  const meeting = { ...ended, requests: [{ id: asked, createdAt, state: 'result' as const,
    heard: [{ speaker: 'room' as const, text: 'We could try a pilot.', startMs: 0, endMs: 1 }],
  }] };
  expect(read({ active: null, meetings: [meeting] }, [], 'nora')).toEqual([
    'Joined Design review', 'We could try a pilot.', 'Left Design review',
  ]);
});

it('keeps pasted chat messages distinct from the same person’s speech', () => {
  const said = (medium: 'chat' | undefined, text: string) => ({ speaker: 'room' as const, speakerName: 'Alice', medium, text, startMs: 0, endMs: 1 });
  const items = zoomTimelineItems({ active: null, meetings: [{ ...ended, requests: [{
    id: asked, createdAt, state: 'result', heard: [
      said(undefined, 'I will paste it.'), said('chat', 'https://example.com/preview'), said('chat', 'Please review this.'),
    ], reply: 'I am checking it.',
  }] }] }, [], 'nora');
  const request = items.find((item) => item.kind === 'message-in');
  expect(request?.kind === 'message-in' && request.before).toEqual([
    { name: 'Alice', text: 'I will paste it.' },
    { name: 'Alice', medium: 'chat', text: 'https://example.com/preview' },
  ]);
  expect(request?.kind === 'message-in' && request.medium).toBe('chat');
  expect(request?.kind === 'message-in' && request.message.text).toBe('Please review this.');
});

it('labels a reply sent to Zoom chat', () => {
  const items = zoomTimelineItems({ active: null, meetings: [{ ...ended, requests: [{
    id: asked, createdAt, state: 'result', question: 'Please post the link.', reply: 'https://example.com/preview', replyMedium: 'chat',
  }] }] }, [], 'nora');
  expect(items.find((item) => item.kind === 'message-out')).toMatchObject({ medium: 'chat' });
});

it('counts a meeting once while it ends, and says where a join is stuck', () => {
  expect(read({ active, meetings: [ended] }, [], 'nora')).not.toContain('Left Design review');
  expect(read({ active: { ...active, state: 'waiting_room', requests: [] }, meetings: [] }, [], 'nora')).toEqual(['Waiting in the lobby']);
});

it('only shows live transcription after the agent connects', () => {
  expect(transcriptLabel({ ...active, state: 'waiting_room' })).toBeNull();
  expect(transcriptLabel(active)).toBe('Live conversation');
});
