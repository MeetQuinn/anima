import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/query-keys';
import { queryClient } from '@/query-client';
import Profile from './index';

const scout = {
  id: 'scout',
  homePath: '/tmp/scout',
  provider: { kind: 'codex-cli' },
  profile: { displayName: 'Scout' },
  slack: { connected: false },
  feishu: { connected: false },
  linear: { connected: true },
};

vi.mock('@/api/agents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/agents')>()),
  fetchAgent: vi.fn(async () => scout),
  fetchAgents: vi.fn(async () => []),
  fetchAgentSession: vi.fn(() => new Promise(() => {})),
}));
vi.mock('@/api/linear', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/linear')>()),
  fetchLinearStatus: vi.fn(async () => ({
    state: 'connected', signatureFailures: 0, workspaceName: 'Demo workspace', lastSignedWebhookAt: '2026-12-01T00:00:00Z',
  })),
  fetchLinearSetup: vi.fn(async () => ({ publicUrl: 'https://agents.example.com' })),
}));
vi.mock('@/api/zoom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/zoom')>()),
  fetchZoomStatus: vi.fn(async () => ({ enabled: false, meeting: null, lastError: null })),
}));
vi.mock('@/api/system', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/system')>()),
  fetchWorkspacePlatform: vi.fn(async () => 'slack'),
  fetchProviderAvailability: vi.fn(async () => null),
}));
vi.mock('./ProfileHero', () => ({ ProfileHero: () => null }));
vi.mock('./RuntimeField', () => ({ RuntimeRow: () => null }));
vi.mock('./AgentFields', () => ({ HomeRow: () => null, TeamRow: () => null }));
vi.mock('./SessionStats', () => ({ SessionSection: () => null }));
vi.mock('./SkillsSection', () => ({ SkillsSection: () => null }));
vi.mock('./ActionsRail', () => ({ ProfileActionsRail: () => null }));
vi.mock('./SlackRow', () => ({ SlackRow: () => <li>In Slack</li> }));
vi.mock('@/components/token-usage/AgentUsageSection', () => ({ AgentUsageSection: () => null }));

it('does not open Linear again when a chat is connected after coming back from it', async () => {
  const router = createMemoryRouter([{ path: '/agents/:agentId/profile', element: <Profile /> }], {
    initialEntries: ['/agents/scout/profile?linear=connected'],
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('dialog', { name: 'Linear' });
  fireEvent.click(screen.getByRole('button', { name: 'Close Linear' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  act(() => queryClient.setQueryData(queryKeys.agent('scout'), { ...scout, slack: { connected: true } }));
  await screen.findByText('In Slack');
  expect(screen.queryByRole('dialog')).toBeNull();
});
