import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ZoomStatus } from '@shared/zoom';
import { ZoomMeetingHeader, ZoomRow } from './ZoomRow';

const api = vi.hoisted(() => ({
  status: vi.fn(),
  save: vi.fn(),
  leave: vi.fn(),
  stop: vi.fn(),
  preview: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('@/api/zoom', () => ({
  zoomStatusKey: (agentId: string) => ['agent', agentId, 'zoom'],
  fetchZoomStatus: api.status,
  saveZoomSettings: api.save,
  leaveZoomMeeting: api.leave,
  stopZoomSharing: api.stop,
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
  return client;
}

function mountHeader() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ZoomMeetingHeader agentId="nora" agentName="Nora" /></QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  api.status.mockResolvedValue(disabled);
  api.save.mockResolvedValue(disabled);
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
    receiveScreen: true,
    receiveCamera: true,
    recallKey: 'recall-private-test-key',
    openAIKey: 'openai-private-test-key',
  }));
  expect(screen.getByText(/Recall processes meeting media in memory/)).toBeTruthy();
  expect(screen.getByText(/stores the meeting’s text transcript locally/)).toBeTruthy();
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
  fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
  await waitFor(() => expect(api.leave).toHaveBeenCalledWith('nora'));
});

it('keeps Zoom management focused on settings and directs invitations to the agent', async () => {
  api.status.mockResolvedValue(enabled);
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Manage Zoom' }));
  expect(screen.getByText(/Before you ask Nora to join a meeting, tell everyone.*get their consent/)).toBeTruthy();
  expect(screen.getByText(/saves a searchable text transcript locally/)).toBeTruthy();
  expect(screen.getByLabelText('Voice')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Disable Zoom' })).toBeTruthy();
  expect(screen.queryByText('Test a meeting')).toBeNull();
  expect(screen.queryByLabelText('Zoom meeting link')).toBeNull();
  expect(screen.queryByRole('button', { name: /Invite Nora/ })).toBeNull();
});

it('groups every built-in GPT-Live voice and saves the agent’s own choice', async () => {
  api.status.mockResolvedValue(enabled);
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Manage Zoom' }));

  const voice = screen.getByLabelText('Voice') as HTMLSelectElement;
  expect(voice.querySelectorAll('option')).toHaveLength(48);
  expect(screen.getByRole('group', { name: 'Mandarin Chinese' })).toBeTruthy();
  expect(screen.getByRole('group', { name: 'English' })).toBeTruthy();
  expect(screen.getByRole('option', { name: 'Pearl · Australian · feminine' })).toBeTruthy();
  expect(screen.getByRole('option', { name: 'Sandeul · masculine' })).toBeTruthy();
  expect(screen.getByRole('option', { name: 'Marin' })).toBeTruthy();

  api.status.mockResolvedValue({ ...enabled, voice: 'sandeul' });
  fireEvent.change(voice, { target: { value: 'sandeul' } });
  await waitFor(() => expect(api.save).toHaveBeenCalledWith('nora', { enabled: true, voice: 'sandeul' }));
  expect(api.preview).not.toHaveBeenCalled();
});

it('follows a voice changed by the agent while Manage is open and previews only on request', async () => {
  api.status.mockResolvedValue(enabled);
  const client = mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Manage Zoom' }));
  const picker = screen.getByLabelText('Voice') as HTMLSelectElement;
  expect(picker.value).toBe('bailin');
  api.status.mockResolvedValue({ ...enabled, voice: 'marin' });
  await client.refetchQueries();
  await waitFor(() => expect(picker.value).toBe('marin'));
  expect(api.save).not.toHaveBeenCalled();
  expect(api.preview).not.toHaveBeenCalled();
  api.preview.mockRejectedValueOnce(new Error('test'));
  fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
  expect(api.preview).toHaveBeenCalledWith('nora', 'marin', undefined);
  expect(await screen.findByRole('alert')).toBeTruthy();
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

it('chooses meeting video independently of local presentation, including legacy screen settings', async () => {
  api.status.mockResolvedValue({ ...enabled, receiveScreen: true });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Manage Zoom' }));
  const video = screen.getByRole('combobox', { name: 'Meeting video' }) as HTMLSelectElement;
  const output = screen.getByRole('combobox', { name: /Present from this Mac/ }) as HTMLSelectElement;
  expect(video.value).toBe('screens');
  expect(output.value).toBe('off');
  fireEvent.change(video, { target: { value: 'off' } });
  await waitFor(() => expect(api.save).toHaveBeenCalledWith('nora', {
    enabled: true, receiveScreen: false, receiveCamera: false,
  }));
  await waitFor(() => expect(output.closest('fieldset')!.disabled).toBe(false));
  fireEvent.change(video, { target: { value: 'screens-and-cameras' } });
  await waitFor(() => expect(api.save).toHaveBeenCalledWith('nora', {
    enabled: true, receiveScreen: true, receiveCamera: true,
  }));
  await waitFor(() => expect(output.closest('fieldset')!.disabled).toBe(false));
  fireEvent.change(output, { target: { value: 'windows' } });
  await waitFor(() => expect(api.save).toHaveBeenCalledWith('nora', { enabled: true, localPresentation: 'windows' }));
});

it('describes the active meeting video setting without implying a specific image was seen', async () => {
  api.status.mockResolvedValue({
    ...enabled,
    receiveScreen: true,
    receiveCamera: true,
    meeting: { state: 'speaking', startedAt: new Date().toISOString() },
  } satisfies ZoomStatus);
  mount();
  await screen.findByText('In the meeting');
  fireEvent.click(screen.getByRole('button', { name: 'Manage Zoom' }));
  expect(await screen.findByText(/Meeting video is available to this agent: shared screens and participant cameras/)).toBeTruthy();
});

it('stops the current presentation from the header without leaving the call', async () => {
  api.status.mockResolvedValue({
    ...enabled,
    meeting: { id: 'meeting-1', state: 'speaking', startedAt: new Date().toISOString(),
      presentation: { state: 'sharing', source: 'window', id: 42 } },
  } satisfies ZoomStatus);
  mountHeader();
  fireEvent.click(await screen.findByRole('button', { name: /On Zoom/ }));
  expect(await screen.findByText(/window 42/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Stop sharing' }));
  await waitFor(() => expect(api.stop).toHaveBeenCalledWith('nora', 'meeting-1'));
  expect(api.leave).not.toHaveBeenCalled();
});
