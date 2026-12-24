/**
 * Connected regression for the ⋯ overflow menu's Disable wiring (PR #688 gate).
 * Exists because the shared-seam claim was unpinned: Milo's gate mutation
 * rewired the menu's running Disable click from `requestDisable()` back to
 * `toggleEnabled(false)` — the forbidden mid-run disable — and the full suite
 * stayed green. The menu is the only place these actions live now:
 *
 *   - running + Disable click → the "Agent is running" notice (single OK),
 *     zero disableAgent / refreshDashboardData calls;
 *   - idle + Disable click → immediate disableAgent + refresh, no dialog;
 *   - disabled + Enable click → immediate enableAgent + refresh.
 *
 * Real useAgentActions + useConfirm + ConfirmModal; only the API/router/
 * directory seams are mocked, mirroring ActionsRail.test.tsx.
 * Note: this setup registers no jest-dom matchers — use plain DOM assertions.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import AgentActionsMenu from './AgentActionsMenu';

const api = vi.hoisted(() => ({
  disableAgent: vi.fn(async () => {}),
  enableAgent: vi.fn(async () => {}),
  fetchAgentDiagnostics: vi.fn(async () => ({})),
  removeAgent: vi.fn(async () => {}),
  restartAgent: vi.fn(async () => {}),
  rotateAgentSession: vi.fn(async () => {}),
  refreshDashboardData: vi.fn(),
}));
vi.mock('@/api/agents', () => api);

const navigateMock = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', () => ({
  useParams: () => ({ agentId: 'agent-1' }),
  useNavigate: () => navigateMock,
}));

const directory = vi.hoisted(() => ({
  agents: [{ id: 'agent-1', name: 'Nora' }] as unknown[],
  statuses: [{ agentId: 'agent-1', currentItemId: null }] as unknown[],
}));
vi.mock('@/hooks/useAgentDirectory', () => ({
  useAgents: () => ({ data: directory.agents }),
  useAgentStatuses: () => ({ data: directory.statuses }),
}));

function openMenuAndClickDisable() {
  fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
  const disable = screen.getByRole('menuitem', { name: 'Disable' });
  expect(disable.getAttribute('aria-disabled')).not.toBe('true');
  fireEvent.click(disable);
}

describe('AgentActionsMenu Disable wiring (connected)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    directory.agents = [{ id: 'agent-1', name: 'Nora' }];
    directory.statuses = [{ agentId: 'agent-1', currentItemId: null }];
  });
  afterEach(cleanup);

  it('shows the running notice instead of disabling, from the menu surface', async () => {
    directory.statuses = [{ agentId: 'agent-1', currentItemId: 'item-9' }];
    render(<AgentActionsMenu />);

    openMenuAndClickDisable();

    const dialog = await screen.findByRole('dialog', { name: 'Agent is running' });
    // Notice, not a decision: exactly one button (OK), no Cancel.
    const buttons = Array.from(dialog.querySelectorAll('button'));
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['OK']);
    expect(dialog.textContent).toContain('Wait for the current work to finish, or stop it first, before disabling.');

    fireEvent.click(buttons[0]!);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Agent is running' })).toBeNull();
    });
    // The click only explained — nothing was disabled or refreshed.
    expect(api.disableAgent.mock.calls.length).toBe(0);
    expect(api.refreshDashboardData.mock.calls.length).toBe(0);
  });

  it('gives focus back to the menu button when a dialog opened from the menu closes', async () => {
    render(<AgentActionsMenu />);
    const button = screen.getByRole('button', { name: 'More actions' });
    fireEvent.click(button);
    const item = screen.getByRole('menuitem', { name: 'Rotate session' });
    item.focus();
    fireEvent.click(item);
    const dialog = await screen.findByRole('dialog', { name: 'Rotate session?' });
    await waitFor(() => expect(item.isConnected).toBe(false));

    fireEvent.click(Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Cancel')!);
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('disables immediately from the menu when the agent is idle', async () => {
    render(<AgentActionsMenu />);

    openMenuAndClickDisable();

    expect(screen.queryByRole('dialog')).toBeNull(); // immediate, not confirmed
    await waitFor(() => {
      expect(api.disableAgent.mock.calls).toEqual([['agent-1']]);
      expect(api.refreshDashboardData.mock.calls.length).toBe(1);
    });
    expect(api.enableAgent.mock.calls.length).toBe(0);
  });

  it('enables immediately from the menu when the agent is disabled', async () => {
    directory.agents = [{ id: 'agent-1', name: 'Nora', enabled: false }];
    render(<AgentActionsMenu />);

    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Enable' }));
    await waitFor(() => {
      expect(api.enableAgent.mock.calls).toEqual([['agent-1']]);
      expect(api.refreshDashboardData.mock.calls.length).toBe(1);
    });
    expect(api.disableAgent.mock.calls.length).toBe(0);
  });

  it('removes the agent only after its own confirmation, then leaves its page', async () => {
    render(<AgentActionsMenu />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove agent' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove this agent?' });
    expect(api.removeAgent.mock.calls.length).toBe(0);
    fireEvent.click(Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Remove')!);
    await waitFor(() => expect(navigateMock.mock.calls).toEqual([['/']]));
    expect(api.removeAgent.mock.calls).toEqual([['agent-1']]);
    expect(api.restartAgent.mock.calls.length).toBe(0);
    expect(api.rotateAgentSession.mock.calls.length).toBe(0);
  });

  it('routes Open Providers to Settings -> Providers with return state for Codex auth failure', () => {
    const previousUrl = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState({}, '', '/agents/agent-1/activity?team=core');
    sessionStorage.clear();
    try {
      directory.agents = [
        { id: 'agent-1', name: 'Nora', provider: { kind: 'codex-cli', model: 'gpt-6.2-astra' } },
      ];
      directory.statuses = [
        {
          agentId: 'agent-1',
          currentItemId: null,
          health: {
            state: 'unhealthy',
            reason: 'provider_auth_failed',
            updatedAt: '2026-11-27T00:00:00.000Z',
          },
        },
      ];
      render(<AgentActionsMenu />);

      fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
      expect(screen.queryByText('Restart agent')).toBeNull();
      const openProviders = screen.getByRole('menuitem', { name: /Open Providers/ });
      expect(openProviders.textContent).toContain("Provider sign-in or credentials aren't working.");

      fireEvent.click(openProviders);
      expect(navigateMock).toHaveBeenCalledWith('/settings/providers', {
        state: { from: '/agents/agent-1/activity?team=core' },
      });
    } finally {
      window.history.replaceState({}, '', previousUrl || '/');
      sessionStorage.clear();
    }
  });

  // Kimi Code has no dashboard sign-in, so its auth failure points at the agent's own runtime settings.
  it('routes Check runtime settings to the agent profile for Kimi Code auth failure', () => {
    directory.agents = [
      { id: 'agent-1', name: 'Nora', provider: { kind: 'kimi-cli', model: 'kimi-for-coding' } },
    ];
    directory.statuses = [
      {
        agentId: 'agent-1',
        currentItemId: null,
        health: {
          state: 'unhealthy',
          reason: 'provider_auth_failed',
          updatedAt: '2026-11-27T00:00:00.000Z',
        },
      },
    ];
    render(<AgentActionsMenu />);

    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.queryByText('Restart agent')).toBeNull();
    const checkRuntime = screen.getByRole('menuitem', { name: /Check runtime settings/ });
    expect(checkRuntime.textContent).toContain("Provider sign-in or credentials aren't working.");

    fireEvent.click(checkRuntime);
    expect(navigateMock).toHaveBeenCalledWith('/agents/agent-1/profile');
  });
});
