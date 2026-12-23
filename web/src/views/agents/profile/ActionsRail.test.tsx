/**
 * Connected + presentational regression for the Profile Actions rail. These pin:
 *
 *   1. Connected `ProfileActionsRail` (real useAgentActions + useConfirm +
 *      ConfirmModal; only the API/router/directory seams mocked): Rotate and
 *      Restart each open their own dialog and run their own effect, against the
 *      route agent's id.
 *   2. A disabled agent blocks Restart, and `showRestart={false}`
 *      (provider-health suppression) renders no Restart at all.
 *
 * Disable and Remove live in the ⋯ menu: see AgentActionsMenu.test.tsx.
 *
 * Note: this setup registers no jest-dom matchers — use plain DOM assertions.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ActionsRail, ProfileActionsRail } from './ActionsRail';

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

function railButton(name: RegExp): HTMLButtonElement {
  return screen.getByRole('button', { name }) as HTMLButtonElement;
}

async function confirmDialog(dialogName: string, confirmLabel: string) {
  const dialog = await screen.findByRole('dialog', { name: dialogName });
  const confirmButton = Array.from(dialog.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === confirmLabel,
  );
  expect(confirmButton).toBeTruthy();
  fireEvent.click(confirmButton!);
  await waitFor(() => {
    expect(screen.queryByRole('dialog', { name: dialogName })).toBeNull();
  });
}

describe('ProfileActionsRail (connected)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    directory.agents = [{ id: 'agent-1', name: 'Nora' }];
    directory.statuses = [{ agentId: 'agent-1', currentItemId: null }];
  });
  afterEach(cleanup);

  it('maps each button to its own dialog and effect for the route agent', async () => {
    render(<ProfileActionsRail />);

    // Rotate → its dialog → rotateAgentSession only.
    fireEvent.click(railButton(/Rotate session/));
    await confirmDialog('Rotate session?', 'Rotate');
    expect(api.rotateAgentSession.mock.calls).toEqual([['agent-1']]);
    expect(api.restartAgent.mock.calls.length).toBe(0);

    // Restart → its dialog → restartAgent only.
    fireEvent.click(railButton(/Restart agent/));
    await confirmDialog('Restart this agent?', 'Restart');
    expect(api.restartAgent.mock.calls).toEqual([['agent-1']]);

    // One effect per button: totals unchanged elsewhere.
    expect(api.rotateAgentSession.mock.calls.length).toBe(1);
    expect(api.restartAgent.mock.calls.length).toBe(1);
  });

  it('blocks Restart while the agent is disabled', () => {
    directory.agents = [{ id: 'agent-1', name: 'Nora', enabled: false }];
    render(<ProfileActionsRail />);
    expect(railButton(/Restart agent/).disabled).toBe(true);
    expect(railButton(/Rotate session/).disabled).toBe(false);
  });
});

describe('ActionsRail (presentational gating matrix)', () => {
  afterEach(cleanup);

  it('leaves Restart out under provider-health suppression', () => {
    render(<ActionsRail enabled showRestart={false} onRotateSession={() => {}} onRestart={() => {}} />);
    expect(screen.queryByRole('button', { name: /Restart agent/ })).toBeNull();
    expect(railButton(/Rotate session/)).toBeTruthy();
  });
});
