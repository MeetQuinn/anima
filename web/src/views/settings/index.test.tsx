import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider, createMemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RuntimeUpgradeStatusResponse } from '@shared/runtime-upgrade';

import SettingsLayout from './index';

// The settings shell: a standalone surface at /settings/:page with the list on
// the left, the page on the right, and Back to wherever the user came from.
//
// The four pages are stubbed to markers. Their own tests cover their content;
// here the question is whether the shell puts the right one on screen — and
// the real Providers page fetches on mount, which no shell test should trigger.

vi.mock('./ServerPage', () => ({ default: () => <div>server-page-body</div> }));
vi.mock('./ProvidersPage', () => ({ default: () => <div>providers-page-body</div> }));
vi.mock('./TokenUsagePage', () => ({ default: () => <div>token-usage-page-body</div> }));
vi.mock('./OutreachLimitsPage', () => ({ default: () => <div>outreach-limits-page-body</div> }));

const api = vi.hoisted(() => ({
  fetchRuntimeUpgrade: vi.fn(),
  fetchProviderCliStatus: vi.fn(),
}));
vi.mock('@/api/system', () => ({
  fetchRuntimeUpgrade: api.fetchRuntimeUpgrade,
  fetchProviderCliStatus: api.fetchProviderCliStatus,
}));

function upgradeStatus(
  state: RuntimeUpgradeStatusResponse['state'],
  extra: Partial<RuntimeUpgradeStatusResponse> = {},
): RuntimeUpgradeStatusResponse {
  return {
    checkedAt: '2026-09-13T00:00:00.000Z',
    currentVersion: '0.1.1-canary.75.1.80810fb',
    gate: { blockers: [], state: 'idle' },
    latestOnTrack: state === 'available' ? '0.1.1-canary.76.1.9c2d4ee' : undefined,
    operation: { status: 'idle' },
    releaseTrack: 'canary',
    state,
    updateAvailable: state === 'available',
    ...extra,
  };
}

function providerCli(updateAvailable: boolean) {
  return {
    operation: { status: 'idle' },
    upgradeLocked: false,
    providers: [
      {
        agents: [],
        installSource: 'npm',
        label: 'Claude Code',
        operation: { status: 'idle' },
        provider: 'claude-code',
        state: updateAvailable ? 'available' : 'current',
        updateAvailable,
        updateMode: 'managed',
      },
    ],
  };
}

/** A stand-in for the page the user came from, so Back has a real target. */
function Elsewhere() {
  const location = useLocation();
  return <div>elsewhere at {location.pathname + location.search}</div>;
}

function renderAt(path: string, state?: unknown) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      { path: '/settings/:page?', element: <SettingsLayout /> },
      { path: '/agents/:agentId/*', element: <Elsewhere /> },
      { path: '/', element: <Elsewhere /> },
    ],
    { initialEntries: [{ pathname: path, state }] },
  );
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...view, router };
}

function setViewportWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
}

beforeEach(() => {
  api.fetchRuntimeUpgrade.mockResolvedValue(upgradeStatus('current'));
  api.fetchProviderCliStatus.mockResolvedValue(providerCli(false));
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  setViewportWidth(1280);
  sessionStorage.clear();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('settings shell (desktop)', () => {
  it('renders the requested page beside the list and marks it current', async () => {
    renderAt('/settings/providers');

    expect(await screen.findByText('providers-page-body')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Providers' })).toBeTruthy();
    expect(screen.queryByText('server-page-body')).toBeNull();

    const list = screen.getByRole('navigation', { name: 'Settings' });
    const current = within(list).getByRole('button', { name: 'Providers' });
    expect(current.getAttribute('aria-current')).toBe('page');
    expect(within(list).getByRole('button', { name: 'Server' }).getAttribute('aria-current')).toBeNull();
    // No agents sidebar anywhere on this surface.
    expect(screen.queryByRole('button', { name: /new agent/i })).toBeNull();
  });

  it('opens the first page for the bare path and for an unknown page', async () => {
    const first = renderAt('/settings');
    expect(await screen.findByText('server-page-body')).toBeTruthy();
    expect(first.router.state.location.pathname).toBe('/settings/server');

    first.unmount();
    const second = renderAt('/settings/not-a-page');
    await waitFor(() => expect(second.router.state.location.pathname).toBe('/settings/server'));
  });

  it('switches pages from the list and hands focus to the new title', async () => {
    const { router } = renderAt('/settings/server');
    expect(await screen.findByText('server-page-body')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Token usage' }));

    expect(await screen.findByText('token-usage-page-body')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/settings/token-usage');
    const title = screen.getByRole('heading', { level: 1, name: 'Token usage' });
    expect(document.activeElement).toBe(title);
    expect(screen.queryByText('server-page-body')).toBeNull();
  });

  it('Back returns to the page the user came from, query included', async () => {
    renderAt('/settings/server', { from: '/agents/nora/activity?team=core' });
    expect(await screen.findByText('server-page-body')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));

    expect(await screen.findByText('elsewhere at /agents/nora/activity?team=core')).toBeTruthy();
  });

  it('Back falls back to the root when nothing was recorded', async () => {
    renderAt('/settings/server');
    expect(await screen.findByText('server-page-body')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText('elsewhere at /')).toBeTruthy();
  });

  it('says "Update" beside the page that has one, and nowhere else', async () => {
    api.fetchProviderCliStatus.mockResolvedValue(providerCli(true));
    const first = renderAt('/settings/token-usage');
    const list = screen.getByRole('navigation', { name: 'Settings' });
    const row = (name: RegExp) => within(within(list).getByRole('button', { name }));
    await waitFor(() => expect(row(/Providers/).getByText('Update')).toBeTruthy());
    expect(row(/Server/).queryByText('Update')).toBeNull();

    first.unmount();
    api.fetchProviderCliStatus.mockResolvedValue(providerCli(false));
    api.fetchRuntimeUpgrade.mockResolvedValue(upgradeStatus('available'));
    renderAt('/settings/token-usage');
    expect(await screen.findByRole('button', { name: /^Server\s*Update$/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Providers' })).toBeTruthy();
  });
});

describe('settings shell (mobile)', () => {
  beforeEach(() => {
    setViewportWidth(375);
  });

  it('is two-level: the bare path is the list, a page has its own bar with Settings as the way back', async () => {
    const { router } = renderAt('/settings', { from: '/agents/nora/activity' });

    // Level 1: list only, no page body, four rows.
    const list = await screen.findByRole('navigation', { name: 'Settings' });
    expect(within(list).getAllByRole('button')).toHaveLength(4);
    expect(screen.queryByText('server-page-body')).toBeNull();
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy();

    // Level 2.
    fireEvent.click(within(list).getByRole('button', { name: /Token usage/ }));
    expect(await screen.findByText('token-usage-page-body')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/settings/token-usage');
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Token usage']);
    expect(screen.queryByRole('navigation', { name: 'Settings' })).toBeNull();

    // `‹ Settings` goes to the list, not to the opener.
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(await screen.findByRole('navigation', { name: 'Settings' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/settings');

    // And Back from the list goes to the opener.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText('elsewhere at /agents/nora/activity')).toBeTruthy();
  });

  it('flags the Server row while an update is available', async () => {
    api.fetchRuntimeUpgrade.mockResolvedValue(upgradeStatus('available'));
    renderAt('/settings');
    const list = await screen.findByRole('navigation', { name: 'Settings' });
    const server = within(list).getByRole('button', { name: /Server/ });
    await waitFor(() => expect(within(server).getByText('Update')).toBeTruthy());
  });
});
