import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/query-keys';
import { queryClient } from '@/query-client';
import { OnboardingPage } from './index';

// An agent has one team chat, and there is no taking one away in the dashboard. So the
// flow must never leave a chat connecting behind a page that still offers the other.
const api = vi.hoisted(() => ({
  fetchAgent: vi.fn(),
  fetchAgents: vi.fn(),
  connectSlack: vi.fn(),
}));

vi.mock('@/api/agents', async (importOriginal) => {
  const waiting = { registrationId: 'r1', state: 'waiting', verificationUrl: 'https://feishu.example/confirm' };
  return {
    ...(await importOriginal<typeof import('@/api/agents')>()),
    createAgent: vi.fn(async () => ({ id: 'kai' })),
    fetchAgent: api.fetchAgent,
    fetchAgents: api.fetchAgents,
    connectAgentSlack: api.connectSlack,
    fetchAgentSlackUsers: vi.fn(async () => []),
    startAgentFeishuAppRegistration: vi.fn(async () => waiting),
    fetchAgentFeishuAppRegistration: vi.fn(async () => waiting),
    fetchAgentFeishuScopeStatus: vi.fn(() => new Promise(() => {})),
    validateAgentSlackTokens: vi.fn(async (_id: string, { appToken, botToken }: { appToken?: string; botToken?: string }) => ({
      ...(appToken ? { app: { valid: true, expected: 'app', workspaceName: 'Demo' } } : {}),
      ...(botToken ? { bot: { valid: true, expected: 'bot', botName: 'kai', workspaceName: 'Demo' } } : {}),
      connection: appToken && botToken ? { valid: true, workspaceName: 'Demo' } : { valid: false, reason: 'incomplete' },
    })),
  };
});
vi.mock('@/api/system', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/system')>()),
  fetchWorkspacePlatform: vi.fn(async () => 'slack'),
  saveWorkspacePlatform: vi.fn(async (platform: string) => platform),
}));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('./RuntimePicker', () => ({ RuntimePicker: () => null }));
vi.mock('./useRuntimePick', () => ({ useRuntimePick: () => ({ ready: true, value: { kind: 'codex-cli', model: 'x' } }) }));

const kai = (chat: { slack?: boolean; feishu?: boolean } = {}) => ({
  id: 'kai',
  slack: { connected: Boolean(chat.slack) },
  feishu: { connected: Boolean(chat.feishu) },
});

async function createKai() {
  const router = createMemoryRouter(
    [
      { path: '/onboarding', element: <OnboardingPage /> },
      { path: '*', element: <p>Left the flow</p> },
    ],
    { initialEntries: ['/onboarding'] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  fireEvent.change(await screen.findByLabelText('Name', {}, { timeout: 4_000 }), { target: { value: 'Kai' } });
  fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'Engineer' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create agent' }));
  await screen.findByText('Where will you talk to Kai?');
}

function paste(field: string, token: string) {
  const input = screen.getByLabelText(field);
  fireEvent.change(input, { target: { value: token } });
  fireEvent.blur(input);
}

beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  api.fetchAgents.mockResolvedValue([]);
  api.fetchAgent.mockResolvedValue(kai());
});

it('has no way back while Slack connects', async () => {
  let connected = () => {};
  api.connectSlack.mockReturnValue(new Promise<void>((resolve) => (connected = resolve)));
  await createKai();
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Slack' }));
  const back = await screen.findByRole('button', { name: 'Back' });
  expect(back.matches(':disabled')).toBe(false);

  fireEvent.click(screen.getByRole('button', { name: 'Use an existing app' }));
  paste('App-Level Token', 'xapp-1-A0SYNTHETIC-1234567890-abcdef');
  await screen.findByLabelText('Bot User OAuth Token');
  paste('Bot User OAuth Token', 'xoxb-1234567890-1234567890-synthetic');
  await waitFor(() => expect(back.matches(':disabled')).toBe(true));
  await waitFor(() => expect(api.connectSlack).toHaveBeenCalled());
  expect(back.matches(':disabled')).toBe(true);

  await act(async () => connected());
  await screen.findByText('Who does Kai work for?');
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
});

it('goes on in Feishu when its code is confirmed after going back', async () => {
  await createKai();
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Feishu' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Create Feishu app' }));
  await screen.findByText('Scan with Feishu to confirm it.');
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Slack' }));
  await screen.findByRole('button', { name: 'Create app in Slack' });

  api.fetchAgent.mockResolvedValue(kai({ feishu: true }));
  await screen.findByRole('heading', { name: /^Step 1, done:\s*Create its app in Feishu$/ }, { timeout: 4_000 });
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  expect(screen.queryByText(/Slack/)).toBeNull();
}, 10_000);

it('stays in the flow when the agent list could not be read before', async () => {
  api.fetchAgents.mockRejectedValue(new Error('down'));
  await createKai();
  api.fetchAgents.mockResolvedValue([kai()]);
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: queryKeys.agents() });
    // The page hears about it a tick later.
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(screen.getByText('Where will you talk to Kai?')).toBeTruthy();
}, 10_000);
