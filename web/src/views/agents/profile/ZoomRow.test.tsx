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
  saveKeys: vi.fn(),
}));

vi.mock('@/api/zoom', () => ({
  zoomStatusKey: (agentId: string) => ['agent', agentId, 'zoom'],
  fetchZoomStatus: api.status,
  saveZoomSettings: api.save,
  leaveZoomMeeting: api.leave,
  stopZoomSharing: api.stop,
  previewZoomVoice: api.preview,
}));
vi.mock('@/api/api-keys', () => ({ apiKeysKey: ['server', 'api-keys'], fetchApiKeys: vi.fn(), saveApiKeys: api.saveKeys }));
vi.mock('@/api/agents', () => ({ refreshAgentData: api.refresh }));

const disabled: ZoomStatus = {
  enabled: false,
  voice: 'bailin',
  publicUrl: 'https://anima.example.com',
  hasRecallKey: false,
  hasOpenAIKey: false,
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

it('asks once for the keys every agent shares, then only for the voice', async () => {
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Enable Zoom' }));
  const recall = screen.getByLabelText('Recall API key') as HTMLInputElement;
  const openAI = screen.getByLabelText('OpenAI API key') as HTMLInputElement;
  expect([recall.type, recall.value, openAI.type, openAI.value]).toEqual(['password', '', 'password', '']);
  expect(screen.queryByLabelText('Voice')).toBeNull();
  fireEvent.change(recall, { target: { value: 'recall-private-test-key' } });
  fireEvent.change(openAI, { target: { value: 'openai-private-test-key' } });
  fireEvent.change(screen.getByLabelText('Recall region'), { target: { value: 'eu-central-1' } });

  api.saveKeys.mockRejectedValueOnce(new Error('Could not verify the Recall key. Check the region and key.'));
  fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/Could not verify the Recall key/);
  expect(recall.value).toBe('recall-private-test-key');

  api.saveKeys.mockResolvedValue({ recall: { region: 'eu-central-1' }, openAI: true });
  api.status.mockResolvedValue({ ...enabled, enabled: false });
  fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }));
  expect(await screen.findByLabelText('Voice')).toBeTruthy();
  expect(api.saveKeys).toHaveBeenLastCalledWith({
    recall: { key: 'recall-private-test-key', region: 'eu-central-1' },
    openAI: { key: 'openai-private-test-key' },
  });
  expect(screen.queryByLabelText(/API key/)).toBeNull();
  // Consent is the one thing to know before turning it on.
  expect(screen.getByText(/get everyone’s OK: Anima saves a transcript, and sound and video go to Recall and OpenAI\./)).toBeTruthy();
  fireEvent.click(screen.getByRole('dialog').querySelector('button[type="submit"]')!);
  await waitFor(() => expect(api.save).toHaveBeenCalledWith('nora', {
    enabled: true,
    voice: 'bailin',
    receiveScreen: true,
    receiveCamera: true,
  }));
});

it('keeps a live meeting single-purpose and lets the owner leave it', async () => {
  api.status.mockResolvedValue({
    ...enabled,
    meeting: { state: 'speaking', startedAt: new Date(Date.now() - 65_000).toISOString() },
  } satisfies ZoomStatus);
  mount();
  await screen.findByText('In the meeting');
  fireEvent.click(screen.getByRole('button', { name: 'Manage Zoom' }));
  expect(await screen.findByText('Anima is saving a transcript.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
  await waitFor(() => expect(api.leave).toHaveBeenCalledWith('nora'));
});

it('keeps Zoom management focused on settings and directs invitations to the agent', async () => {
  api.status.mockResolvedValue(enabled);
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Manage Zoom' }));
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
  expect(api.preview).toHaveBeenCalledWith('nora', 'marin');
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
  expect(screen.getByText('00:00 of 60 min')).toBeTruthy();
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
