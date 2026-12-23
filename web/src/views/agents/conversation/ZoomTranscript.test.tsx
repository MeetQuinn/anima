import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { MeetingSummary } from '@shared/meeting';
import { ZoomTranscript } from './ZoomTranscript';

const api = vi.hoisted(() => ({ transcript: vi.fn() }));

vi.mock('@/api/zoom', () => ({ fetchZoomTranscript: api.transcript }));

const meeting: MeetingSummary = {
  id: 'mtg_0123456789abcdef0123456789abcdef',
  title: 'Design review',
  startedAt: '2026-12-21T09:00:00.000Z',
  endedAt: '2026-12-21T09:30:00.000Z',
  transcript: 'saved',
};

function mount(summary = meeting) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ZoomTranscript agentId="nora" meeting={summary} /></QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  api.transcript.mockResolvedValue({
    meeting,
    segments: [
      { speaker: 'room', speakerId: 'zoom-alice', speakerName: 'Alice', startMs: 5_000, endMs: 6_000, text: 'Could we ship on Friday?' },
      { speaker: 'agent', startMs: 7_000, endMs: 8_000, text: 'I will check the release plan.' },
    ],
    totalSegments: 3,
    nextOffset: 2,
  });
});

it('does not render or request a transcript that was not saved', () => {
  mount({ ...meeting, transcript: 'not_saved' });
  expect(screen.queryByRole('button', { name: /transcript/i })).toBeNull();
  expect(api.transcript).not.toHaveBeenCalled();
});

it('loads saved text only after the reader opens it, then pages by the returned offset', async () => {
  mount();
  expect(api.transcript).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'View transcript' }));
  await screen.findByText('Could we ship on Friday?');
  expect(api.transcript).toHaveBeenCalledWith('nora', meeting.id, 0);
  expect(screen.getByText('00:05')).toBeTruthy();
  expect(screen.getByText('Alice')).toBeTruthy();
  expect(screen.getByText('Anima')).toBeTruthy();

  api.transcript.mockResolvedValueOnce({
    meeting,
    segments: [{ speaker: 'room', startMs: 12_000, endMs: 13_000, text: 'Thank you.' }],
    totalSegments: 3,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await screen.findByText('Thank you.');
  expect(api.transcript).toHaveBeenLastCalledWith('nora', meeting.id, 2);
});

it('can collapse a loaded transcript and uses the agent display name for its own speech', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ZoomTranscript agentId="nora" agentName="Nora" meeting={meeting} /></QueryClientProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'View transcript' }));
  await screen.findByText('I will check the release plan.');
  expect(screen.getByText('Nora')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Transcript' }));
  expect(screen.queryByText('I will check the release plan.')).toBeNull();
  expect(api.transcript).toHaveBeenCalledTimes(1);
});

it('labels partial text and makes a failed read retryable', async () => {
  api.transcript.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ meeting, segments: [], totalSegments: 0 });
  mount({ ...meeting, transcript: 'partial' });
  fireEvent.click(screen.getByRole('button', { name: 'View partial transcript' }));
  expect(await screen.findByText('Couldn’t load this transcript.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(api.transcript).toHaveBeenCalledTimes(2));
  expect(await screen.findByText('Partial transcript. Some speech may be missing.')).toBeTruthy();
  expect(screen.getByText('No saved speech was available for this meeting.')).toBeTruthy();
});
