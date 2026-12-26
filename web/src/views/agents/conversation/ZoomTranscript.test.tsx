import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { MeetingSummary } from '@shared/meeting';
import { ZoomTranscript } from './ZoomTranscript';

const api = vi.hoisted(() => ({ transcript: vi.fn(), faces: vi.fn() }));

vi.mock('@/api/zoom', async (original) => ({ ...await original(), fetchZoomTranscript: api.transcript, fetchZoomFaces: api.faces }));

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
  api.faces.mockResolvedValue(new Map([['Alice', 'https://slack.test/alice']]));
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
  expect(screen.queryByRole('region', { name: 'Meeting conversation' })).toBeNull();
  expect(api.transcript).not.toHaveBeenCalled();
});

it('loads saved text, then pages by the returned offset', async () => {
  mount();
  await screen.findByText('Could we ship on Friday?');
  expect(api.transcript).toHaveBeenCalledWith('nora', meeting.id, 0);
  expect(screen.getByText('00:05')).toBeTruthy();
  expect(screen.getByText('Alice')).toBeTruthy();
  expect(api.faces).toHaveBeenCalledWith('nora', ['Alice']);
  await waitFor(() => expect(document.querySelector('img[src="https://slack.test/alice"]')).toBeTruthy());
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

it('uses the agent display name for its own speech', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ZoomTranscript agentId="nora" agentName="Nora" meeting={meeting} /></QueryClientProvider>);
  await screen.findByText('I will check the release plan.');
  expect(screen.getByText('Nora')).toBeTruthy();
});

it('shows chat in the same conversation and keeps links usable', async () => {
  api.transcript.mockResolvedValueOnce({
    meeting,
    segments: [{
      speaker: 'room', speakerId: 'zoom-alice', speakerName: 'Alice', medium: 'chat',
      startMs: 9_000, endMs: 9_000, text: 'The PR is https://github.com/meetquinn/anima/pull/1',
    }],
    totalSegments: 1,
  });
  mount();
  expect(await screen.findByText('Chat')).toBeTruthy();
  const link = screen.getByRole('link', { name: 'https://github.com/meetquinn/anima/pull/1' });
  expect(link.getAttribute('href')).toBe('https://github.com/meetquinn/anima/pull/1');
  expect(link.getAttribute('target')).toBe('_blank');
});

it('labels partial text and makes a failed read retryable', async () => {
  api.transcript.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ meeting, segments: [], totalSegments: 0 });
  mount({ ...meeting, transcript: 'partial' });
  expect(await screen.findByText('Couldn’t load this conversation.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(api.transcript).toHaveBeenCalledTimes(2));
  expect(await screen.findByText('Partial conversation. Some speech or chat may be missing.')).toBeTruthy();
  expect(screen.getByText('No saved conversation was available for this meeting.')).toBeTruthy();
});
