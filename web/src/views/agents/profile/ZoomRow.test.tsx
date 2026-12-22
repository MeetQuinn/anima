import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ZoomStatus } from '@shared/zoom';
import { ZoomMeetingHeader, ZoomRow } from './ZoomRow';

const api = vi.hoisted(() => ({
  status: vi.fn(),
  save: vi.fn(),
  join: vi.fn(),
  leave: vi.fn(),
  preview: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('@/api/zoom', () => ({
  zoomStatusKey: (agentId: string) => ['agent', agentId, 'zoom'],
  fetchZoomStatus: api.status,
  saveZoomSettings: api.save,
  joinZoomMeeting: api.join,
  leaveZoomMeeting: api.leave,
  previewZoomVoice: api.preview,
}));
vi.mock('@/api/agents', () => ({ refreshAgentData: api.refresh }));

const disabled: ZoomStatus = {
  enabled: false,
  voice: 'bailin',
  publicUrl: 'https://anima.example.com',
  hasRecallKey: false,
  hasOpenAIKey: false,
  region: 'ap-northeast-1',
  meeting: null,
  lastError: null,
};
const enabled: ZoomStatus = { ...disabled, enabled: true, hasRecallKey: true, hasOpenAIKey: true };

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ZoomRow agentId="nora" agentName="Nora" /></QueryClientProvider>);
}

function mountHeader() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ZoomMeetingHeader agentId="nora" agentName="Nora" /></QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  api.status.mockResolvedValue(disabled);
  api.save.mockResolvedValue(disabled);
  api.join.mockResolvedValue(enabled);
  api.leave.mockResolvedValue(enabled);
});

it('enables Zoom with blank, shared-key inputs and an explicit region', async () => {
  mount();
  await screen.findByText('Not enabled');
  fireEvent.click(screen.getByRole('button', { name: 'Enable Zoom' }));
  expect((screen.getByLabelText(/Recall API key/) as HTMLInputElement).value).toBe('');
  expect((screen.getByLabelText(/OpenAI project API key/) as HTMLInputElement).value).toBe('');
  fireEvent.change(screen.getByLabelText(/Recall API key/), { target: { value: 'recall-private-test-key' } });
  fireEvent.change(screen.getByLabelText(/OpenAI project API key/), { target: { value: 'openai-private-test-key' } });
  fireEvent.change(screen.getByLabelText('Recall region'), { target: { value: 'eu-central-1' } });
  fireEvent.click(screen.getByRole('dialog').querySelector('button[type="submit"]')!);
  await waitFor(() => expect(api.save).toHaveBeenCalledWith('nora', {
    enabled: true,
    voice: 'bailin',
    region: 'eu-central-1',
    recallKey: 'recall-private-test-key',
    openAIKey: 'openai-private-test-key',
  }));
  expect(screen.getByText(/Recall processes meeting media in memory/)).toBeTruthy();
});

it('keeps a live meeting single-purpose and lets the owner leave it', async () => {
  api.status.mockResolvedValue({
    ...enabled,
    meeting: { state: 'speaking', startedAt: new Date(Date.now() - 65_000).toISOString() },
  } satisfies ZoomStatus);
  mount();
  await screen.findByText('In the meeting');
  fireEvent.click(screen.getByRole('button', { name: 'Manage Zoom' }));
  expect(await screen.findByText(/cannot join another until it leaves/i)).toBeTruthy();
  expect(screen.queryByText('Test a meeting')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
  await waitFor(() => expect(api.leave).toHaveBeenCalledWith('nora'));
});

it('requires an explicit test invitation before joining', async () => {
  api.status.mockResolvedValue(enabled);
  mount();
  await screen.findByText('Enabled');
  fireEvent.click(screen.getByRole('button', { name: 'Manage Zoom' }));
  expect(await screen.findByText('Test a meeting')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Zoom meeting link'), { target: { value: 'https://zoom.us/j/123456789' } });
  fireEvent.click(screen.getByRole('button', { name: 'Invite Nora' }));
  await waitFor(() => expect(api.join).toHaveBeenCalledWith('nora', 'https://zoom.us/j/123456789'));
});

it('sends optional meeting context and an explicit transcript consent only for this invite', async () => {
  api.status.mockResolvedValue(enabled);
  mount();
  await screen.findByText('Enabled');
  fireEvent.click(screen.getByRole('button', { name: 'Manage Zoom' }));
  fireEvent.change(await screen.findByLabelText('Zoom meeting link'), { target: { value: 'https://zoom.us/j/987654321' } });
  fireEvent.click(screen.getByText('Optional meeting details'));
  fireEvent.change(screen.getByLabelText('Meeting title'), { target: { value: 'Design review' } });
  fireEvent.change(screen.getByLabelText('Context for Nora'), { target: { value: 'Focus on the mobile flow.' } });
  const consent = screen.getByRole('checkbox', { name: /All participants have consented/i }) as HTMLInputElement;
  expect(consent.checked).toBe(false);
  fireEvent.click(consent);
  expect(screen.getByText(/Optional meeting details · Save transcript/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Zoom meeting link'), { target: { value: 'https://zoom.us/j/555555555' } });
  expect(consent.checked).toBe(false);
  fireEvent.click(consent);
  fireEvent.click(screen.getByRole('button', { name: 'Invite Nora' }));
  await waitFor(() => expect(api.join).toHaveBeenCalledWith('nora', 'https://zoom.us/j/555555555', {
    title: 'Design review', context: 'Focus on the mobile flow.', saveTranscript: true,
  }));
  await waitFor(() => expect(consent.checked).toBe(false));
});

it('shows a join failure without carrying transcript consent into a retry', async () => {
  api.status.mockResolvedValue(enabled);
  api.join.mockRejectedValueOnce(new Error('This meeting link is unavailable.'));
  mount();
  await screen.findByText('Enabled');
  fireEvent.click(screen.getByRole('button', { name: 'Manage Zoom' }));
  fireEvent.change(await screen.findByLabelText('Zoom meeting link'), { target: { value: 'https://zoom.us/j/444444444' } });
  fireEvent.click(screen.getByText('Optional meeting details'));
  const consent = screen.getByRole('checkbox', { name: /All participants have consented/i }) as HTMLInputElement;
  fireEvent.click(consent);
  fireEvent.click(screen.getByRole('button', { name: 'Invite Nora' }));
  expect((await screen.findByRole('alert')).textContent).toContain('This meeting link is unavailable.');
  expect(consent.checked).toBe(false);
});

it('shows the host action and clamps clock skew while waiting for approval', async () => {
  api.status.mockResolvedValue({
    ...enabled,
    meeting: { state: 'waiting_permission', startedAt: new Date(Date.now() + 2000).toISOString() },
  } satisfies ZoomStatus);
  mount();
  await screen.findByText('Waiting for host permission');
  fireEvent.click(screen.getByRole('button', { name: 'Manage Zoom' }));
  expect(await screen.findByText(/Ask the host to approve/)).toBeTruthy();
  expect(screen.getByText('00:00 elapsed')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Preview' })).toBeNull();
});

it('opens active meeting details from the masthead presence control', async () => {
  api.status.mockResolvedValue({
    ...enabled,
    meeting: { state: 'waiting_room', startedAt: new Date(Date.now() - 65_000).toISOString() },
  } satisfies ZoomStatus);
  mountHeader();
  const presence = await screen.findByRole('button', { name: /On Zoom/ });
  expect(presence.textContent).toContain('On Zoom');
  fireEvent.click(presence);
  expect(await screen.findByText('Waiting in the lobby')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
  await waitFor(() => expect(api.leave).toHaveBeenCalledWith('nora'));
});
