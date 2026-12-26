import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { AgentChannelListResponse } from '@shared/messages';
import type { MeetingSummary, ZoomConversation } from '@shared/meeting';
import { fetchAgentChannels, fetchAgentMessages, fetchAgents } from '@/api/agents';
import Channels from './index';

const api = vi.hoisted(() => ({
  conversations: vi.fn(),
  live: vi.fn(),
  transcript: vi.fn(),
}));

vi.mock('@/api/agents', () => ({
  fetchAgentChannels: vi.fn(),
  fetchAgentMessages: vi.fn(),
  fetchAgents: vi.fn(),
}));

vi.mock('@/api/zoom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/zoom')>();
  return {
    ...actual,
    fetchZoomConversations: api.conversations,
    fetchLiveZoomConversation: api.live,
    fetchZoomTranscript: api.transcript,
  };
});

const mockedChannels = vi.mocked(fetchAgentChannels);
const mockedMessages = vi.mocked(fetchAgentMessages);
const mockedAgents = vi.mocked(fetchAgents);

const active: Exclude<ZoomConversation, MeetingSummary> = {
  id: 'mtg_11111111111111111111111111111111',
  startedAt: '2026-12-21T10:00:00.000Z',
  state: 'speaking',
  title: 'Live design review',
};

const saved: MeetingSummary = {
  id: 'mtg_22222222222222222222222222222222',
  title: 'Saved planning session',
  startedAt: '2026-12-20T10:00:00.000Z',
  endedAt: '2026-12-20T10:30:00.000Z',
  transcript: 'saved',
};

const unsaved: MeetingSummary = {
  id: 'mtg_33333333333333333333333333333333',
  title: 'Private check-in',
  startedAt: '2026-12-19T10:00:00.000Z',
  endedAt: '2026-12-19T10:10:00.000Z',
  transcript: 'not_saved',
};

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function zoomEnabled(enabled = true) {
  mockedAgents.mockResolvedValue([{
    id: 'nora',
    profile: { displayName: 'Nora' },
    zoom: { enabled, voice: 'bailin' },
  }] as never);
}

function renderAt(entry: string, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes><Route path="/agents/:agentId/channels" element={<Channels />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', StubResizeObserver);
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  mockedChannels.mockResolvedValue({
    channels: [{ id: 'C-product', name: 'product', platform: 'slack', kind: 'channel', status: 'following' }],
  } satisfies AgentChannelListResponse);
  mockedMessages.mockResolvedValue({ entries: [] });
  zoomEnabled();
  api.conversations.mockResolvedValue([active, saved, unsaved]);
  api.live.mockResolvedValue({
    meetingId: active.id,
    segments: [{ speaker: 'room', startMs: 3_000, endMs: 4_000, text: 'Could we ship this Friday?' }],
    totalSegments: 1,
  });
  api.transcript.mockResolvedValue({
    meeting: saved,
    segments: [
      { speaker: 'room', startMs: 2_000, endMs: 3_000, text: 'What is the decision?' },
      { speaker: 'agent', startMs: 4_000, endMs: 5_000, text: 'I will share the plan.' },
    ],
    totalSegments: 2,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('does not request Zoom data for an agent with Zoom disabled', async () => {
  zoomEnabled(false);
  renderAt('/agents/nora/channels');
  await screen.findByText('product');
  expect(api.conversations).not.toHaveBeenCalled();
  expect(api.live).not.toHaveBeenCalled();
  expect(api.transcript).not.toHaveBeenCalled();
});

it('lists active, saved and unsaved meetings among ordinary conversations', async () => {
  renderAt('/agents/nora/channels');
  await screen.findByText('product');
  expect(await screen.findByText(active.title!)).toBeTruthy();
  expect(screen.getByText(saved.title)).toBeTruthy();
  expect(screen.getByText(unsaved.title)).toBeTruthy();
});

it('opens a live meeting without loading Slack messages', async () => {
  renderAt('/agents/nora/channels');
  fireEvent.click(await screen.findByText(active.title!));
  expect(await screen.findByText('Could we ship this Friday?')).toBeTruthy();
  expect(mockedMessages).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Back to channel list' })).toBeTruthy();
});

it('opens the saved transcript in place when the live call ends', async () => {
  const client = renderAt(`/agents/nora/channels?c=zoom:${active.id}`);
  expect(await screen.findByText('Could we ship this Friday?')).toBeTruthy();
  expect(screen.getByText('Live conversation')).toBeTruthy();

  api.conversations.mockResolvedValueOnce([{ ...saved, id: active.id, title: active.title }]);
  await client.invalidateQueries({ queryKey: ['agent', 'nora', 'zoom', 'conversations'] });
  await waitFor(() => expect(screen.queryByText('Could we ship this Friday?')).toBeNull());
  expect(await screen.findByText('I will share the plan.')).toBeTruthy();
  expect(screen.getByText('Conversation saved')).toBeTruthy();
  expect(api.transcript).toHaveBeenCalledWith('nora', active.id, 0);
});

it('opens the saved dialogue directly on a meeting deep link', async () => {
  renderAt(`/agents/nora/channels?c=zoom:${saved.id}`);
  expect(await screen.findByText('What is the decision?')).toBeTruthy();
  expect(api.transcript).toHaveBeenCalledWith('nora', saved.id, 0);
  expect(screen.getByText('Room')).toBeTruthy();
  expect(screen.getByText('Nora')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Back to channel list' })).toBeTruthy();
});

it('pins the active call, keeps Slack in time order and returns from an earlier unavailable transcript to the list', async () => {
  mockedChannels.mockResolvedValue({ channels: [{
    id: 'C-product', name: 'product', platform: 'slack', kind: 'channel', status: 'following',
    lastActivityAt: '2026-12-20T12:00:00.000Z',
  }] });
  renderAt('/agents/nora/channels?team=default');
  await screen.findByText(active.title!);
  const buttons = screen.getAllByRole('button');
  expect(buttons.slice(0, 4).map(b => b.textContent)).toEqual([
    `${active.title}On Zoom`, ...['product', saved.title, unsaved.title].map(name => expect.stringContaining(name!) as string),
  ]);
  fireEvent.click(screen.getByText(unsaved.title));
  expect(await screen.findByText('Nora was on Zoom for 10 min')).toBeTruthy();
  expect(screen.getByText('This earlier meeting did not retain its conversation.')).toBeTruthy();
  expect(api.transcript).not.toHaveBeenCalled();
  expect(api.live).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Back to channel list' }));
  expect(screen.queryByRole('heading', { name: unsaved.title })).toBeNull();
  expect(screen.getByText('product')).toBeTruthy();
});
