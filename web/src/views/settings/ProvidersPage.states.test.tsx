import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProviderLoginRow } from '@shared/provider-login';

import { refreshProviderUsage } from '@/api/system';

import ProvidersPage from './ProvidersPage';

const contextApi = vi.hoisted(() => ({
  save: vi.fn(),
}));
const runtimeCommandApi = vi.hoisted(() => ({
  save: vi.fn(),
}));
const loginApi = vi.hoisted(() => ({
  cancel: vi.fn(),
  code: vi.fn(),
  fetch: vi.fn(async () => ({
    providers: [
      { command: 'claude', modes: [], operation: { status: 'idle' as const }, provider: 'claude-code' as const, state: 'unsupported' as const },
      {
        checkedAt: '2026-07-13T04:00:00.000Z',
        command: 'mkimi',
        modes: [{ args: ['login'], mode: 'browser' as const }, { args: ['login', '--device-auth'], mode: 'device' as const }],
        detail: 'Not logged in',
        operation: { status: 'idle' as const },
        provider: 'kimi-cli' as const,
        state: 'signed_out' as ProviderLoginRow['state'],
      },
    ],
  })),
  start: vi.fn(),
}));

// Version-slot honesty regression (#520 gate, Milo). The server has a
// distinct reachable shape for "binary present but version unverified":
// provider-inspection returns binaryPath + realPath + updateMode 'manual'
// and NO installedVersion when the executable resolves but `--version`
// fails, and providerRow() emits state 'unknown' - not 'not_installed'.
// The redesigned header must not collapse that shape into `not installed`
// (a false top-level fact, made stronger because the correcting context
// now lives inside the collapsed Details disclosure). `not installed` is
// reserved for state === 'not_installed'; anything else without a parsed
// version says `version unknown`.
//
// Runs in CI (`pnpm --dir web test`) and locally the same way.

vi.mock('@/api/system', () => ({
  applyProviderCliUpdate: vi.fn(),
  checkProviderClis: vi.fn(),
  fetchProviderCliStatus: vi.fn(async () => ({
    operation: { status: 'idle' as const },
    providers: [
      {
        // Milo's replay shape: resolvable binary, --version failed. A real
        // failure also loses install-source detection, so the server reports
        // installSource 'unknown' (gate fixture-fidelity note, #520).
        agents: [],
        binaryPath: '/Users/op/.local/bin/claude',
        installSource: 'unknown' as const,
        label: 'Claude Code',
        operation: { status: 'idle' as const },
        provider: 'claude-code' as const,
        realPath: '/Users/op/.local/share/claude/claude',
        sourceDetail: 'The active claude version could not be verified.',
        state: 'unknown' as const,
        updateAvailable: false,
        updateMode: 'manual' as const,
      },
      {
        // Installed provider with a context limit — carries the Settings disclosure.
        // Has an update available: that must NOT auto-expand the accordion.
        agents: [],
        installedVersion: '1.0.0',
        installSource: 'kimi-native' as const,
        label: 'Kimi Code',
        latestVersion: '1.1.0',
        operation: { status: 'idle' as const },
        provider: 'kimi-cli' as const,
        state: 'ready' as const,
        updateAvailable: true,
        updateMode: 'manual' as const,
      },
      {
        // Genuinely absent binary: the provider is hidden from the panel entirely.
        agents: [],
        installSource: 'unknown' as const,
        label: 'Grok CLI',
        operation: { status: 'idle' as const },
        provider: 'grok-cli' as const,
        state: 'not_installed' as const,
        updateAvailable: false,
        updateMode: 'unavailable' as const,
      },
    ],
    upgradeLocked: false,
  })),
  cancelProviderLogin: loginApi.cancel,
  fetchProviderLogin: loginApi.fetch,
  fetchProviderContextLimits: vi.fn(async () => ({
    providers: [
      {
        maxTokens: null,
        presets: [131072, 262144],
        provider: 'kimi-cli' as const,
        recommended: 262144,
      },
    ],
  })),
  fetchProviderRuntimeCommands: vi.fn(async () => ({
    providers: [
      { args: [], command: null, defaultCommand: 'claude', provider: 'claude-code' as const },
      { args: [], command: null, defaultCommand: 'kimi', provider: 'kimi-cli' as const },
      { args: [], command: null, defaultCommand: 'grok', provider: 'grok-cli' as const },
    ],
  })),
  fetchProviderUsage: vi.fn(async () => ({
    providers: [
      {
        // Live usage alongside the unverified version - the exact combo
        // from the gate replay (account + meters next to a version claim).
        account: 'op@example.com',
        checkedAt: '2026-07-13T04:00:00.000Z',
        extras: [],
        label: 'Claude Code',
        provider: 'claude-code' as const,
        source: 'private-api' as const,
        stale: true,
        status: 'available' as const,
        windows: [
          {
            label: '5h',
            remainingPercent: 80,
            resetsAt: '2026-07-13T09:00:00.000Z',
            usedPercent: 20,
          },
        ],
      },
    ],
  })),
  refreshProviderUsage: vi.fn(async () => ({ providers: [] })),
  saveProviderContextLimit: contextApi.save,
  saveProviderRuntimeCommand: runtimeCommandApi.save,
  startProviderLogin: loginApi.start,
  submitProviderLoginCode: loginApi.code,
}));

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ProvidersPage />
    </QueryClientProvider>,
  );
}

describe('ProvidersPage version slot', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('says "Version unknown" for an unverified binary and hides not-installed providers entirely', async () => {
    renderPanel();

    // Collapsed rows surface version honesty without expanding.
    expect(await screen.findByText('Version unknown')).toBeTruthy();
    // A provider whose binary isn't on this machine renders nothing at all
    // (totoday 08-02) — no row, no `Not installed` claim.
    expect(screen.queryByText('Grok CLI')).toBeNull();
    expect(screen.queryByText('Not installed')).toBeNull();
    // An available update alone must not auto-expand a provider (totoday 08-02).
    const kimiToggle = screen.getByRole('button', { name: /Kimi Code/i });
    expect(kimiToggle.getAttribute('aria-expanded')).toBe('false');

    // Expand Claude to confirm meters still sit next to the unverified binary.
    fireEvent.click(screen.getByRole('button', { name: /Claude Code/i }));
    expect(await screen.findByText('op@example.com')).toBeTruthy();
    expect(screen.getByText('80%')).toBeTruthy();
    expect(screen.getByText('· cached')).toBeTruthy();
    // Version/binary rows stay gone. Runtime command makes Settings available.
    expect(screen.queryByText('Binary')).toBeNull();
    expect(screen.queryByRole('button', { name: /Add account/i })).toBeNull();
    fireEvent.click(screen.getByText(/Settings/i));
    const command = screen.getByRole('textbox', { name: 'Claude Code command' });
    expect((command as HTMLInputElement).value).toBe('');
    expect(command.getAttribute('placeholder')).toBe('claude');

    // Manually expanding a collapsed provider must still surface its update
    // offer (#615 gate blocker: the offer block was guarded by needsAttention).
    fireEvent.click(kimiToggle);
    expect(await screen.findByText(/Update available/)).toBeTruthy();
  });

  it('offers the provider sign-in for a supported provider and starts the device flow', async () => {
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: /Kimi Code/i }));
    expect(await screen.findByText('Not signed in')).toBeTruthy();
    // Plain-text button tooltips must not contain literal Markdown backticks.
    const browserButton = screen.getByRole('button', { name: 'Sign in on this machine' });
    const deviceButton = screen.getByRole('button', { name: 'Sign in with a code' });
    expect(browserButton.getAttribute('title')).toBe(
      'Runs mkimi login and opens the sign-in page in a browser on this machine',
    );
    expect(deviceButton.getAttribute('title')).toBe(
      'Runs mkimi login --device-auth to sign in on any device with a one-time code',
    );
    expect(browserButton.getAttribute('title')).not.toContain('`');
    expect(deviceButton.getAttribute('title')).not.toContain('`');
    // Unsupported providers never render the block.
    fireEvent.click(await screen.findByRole('button', { name: /Claude Code/i }));
    expect(screen.queryByTestId('provider-sign-in-claude-code')).toBeNull();

    loginApi.start.mockRejectedValueOnce('network');
    fireEvent.click(deviceButton);
    expect(await screen.findByText('Could not start sign-in')).toBeTruthy();

    loginApi.start.mockResolvedValueOnce({
      providers: [
        {
          checkedAt: '2026-07-13T04:00:00.000Z',
          command: 'mkimi',
          modes: [{ args: ['login'], mode: 'browser' as const }, { args: ['login', '--device-auth'], mode: 'device' as const }],
          operation: {
            code: 'ABCD-EFGH1',
            expiresAt: '2026-07-13T04:15:00.000Z',
            mode: 'device' as const,
            startedAt: '2026-07-13T04:00:00.000Z',
            status: 'running' as const,
            url: 'https://example.test/device',
          },
          provider: 'kimi-cli' as const,
          state: 'signed_out' as const,
        },
      ],
    });
    fireEvent.click(deviceButton);
    await waitFor(() => expect(loginApi.start).toHaveBeenCalledWith('kimi-cli', 'device'));
    expect((await screen.findByLabelText('Kimi Code one-time code')).textContent).toBe('ABCD-EFGH1');
    expect(screen.getByRole('link', { name: /example\.test\/device/ }).getAttribute('href')).toBe(
      'https://example.test/device',
    );
    loginApi.cancel.mockRejectedValueOnce('network');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel sign-in' }));
    await waitFor(() => expect(loginApi.cancel).toHaveBeenCalledWith('kimi-cli'));
    expect(await screen.findByText('Could not cancel sign-in')).toBeTruthy();
  });

  it('signs Claude Code in with its link and the code pasted back from the sign-in page', async () => {
    const claude = (operation: ProviderLoginRow['operation']) => ({
      providers: [
        {
          checkedAt: '2026-07-13T04:00:00.000Z',
          command: 'claude',
          modes: [{ args: ['auth', 'login'], mode: 'paste' as const }],
          operation,
          provider: 'claude-code' as const,
          state: 'signed_out' as const,
        },
      ],
    });
    const running = {
      expiresAt: '2026-07-13T04:15:00.000Z',
      mode: 'paste' as const,
      startedAt: '2026-07-13T04:00:00.000Z',
      status: 'running' as const,
      url: 'https://example.test/oauth/authorize?code=true',
    };
    // The shared fetch mock is typed by its default rows, which have no supported Claude Code row.
    loginApi.fetch.mockResolvedValueOnce(
      claude({ status: 'idle' }) as unknown as Awaited<ReturnType<typeof loginApi.fetch>>,
    );
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: /Claude Code/i }));
    const block = within(await screen.findByTestId('provider-sign-in-claude-code'));
    // One sign-in, named after what it runs; the Codex-shaped pair is not offered.
    const signIn = block.getByRole('button', { name: 'Sign in' });
    expect(signIn.getAttribute('title')).toBe(
      'Runs claude auth login and shows its sign-in link; you paste back the code the page gives you',
    );
    expect(block.queryByRole('button', { name: 'Sign in on this machine' })).toBeNull();
    expect(block.queryByRole('button', { name: 'Sign in with a code' })).toBeNull();
    expect(block.getByText('claude auth login')).toBeTruthy();

    loginApi.start.mockResolvedValueOnce(claude(running));
    fireEvent.click(signIn);
    await waitFor(() => expect(loginApi.start).toHaveBeenCalledWith('claude-code', 'paste'));
    expect((await block.findByRole('link', { name: /example\.test\/oauth/ })).getAttribute('href')).toBe(running.url);
    const input = block.getByLabelText('Claude Code sign-in code') as HTMLInputElement;
    const submit = block.getByRole('button', { name: 'Submit code' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    // A send that fails keeps what was typed, so it can be sent again.
    fireEvent.change(input, { target: { value: '  page-code#state ' } });
    loginApi.code.mockRejectedValueOnce('network');
    fireEvent.click(submit);
    expect(await block.findByText('Could not send the code')).toBeTruthy();
    expect(input.value).toBe('  page-code#state ');

    loginApi.code.mockResolvedValueOnce(claude({ ...running, codeSubmittedAt: '2026-07-13T04:01:00.000Z' }));
    fireEvent.click(submit);
    await waitFor(() => expect(loginApi.code).toHaveBeenLastCalledWith('claude-code', 'page-code#state'));
    expect(await block.findByText('Code sent. Waiting for Claude Code to finish…')).toBeTruthy();
    expect(block.queryByLabelText('Claude Code sign-in code')).toBeNull();
  });

  it('re-reads usage once when a sign-in it was following ends signed in', async () => {
    const kimi = (operation: ProviderLoginRow['operation'], state: ProviderLoginRow['state']) => ({
      providers: [
        {
          checkedAt: '2026-07-13T04:00:00.000Z',
          command: 'mkimi',
          modes: [{ args: ['login', '--device-auth'], mode: 'device' as const }],
          operation,
          provider: 'kimi-cli' as const,
          state,
        },
      ],
    });
    const running = {
      code: 'ABCD-EFGH1',
      expiresAt: '2026-07-13T04:15:00.000Z',
      mode: 'device' as const,
      startedAt: '2026-07-13T04:00:00.000Z',
      status: 'running' as const,
      url: 'https://example.test/device',
    };
    type Rows = Awaited<ReturnType<typeof loginApi.fetch>>;
    const refresh = vi.mocked(refreshProviderUsage);
    refresh.mockClear();
    // A sign-in that had already finished before the page opened is old news.
    loginApi.fetch.mockResolvedValueOnce(
      kimi({ completedAt: '2026-07-13T03:00:00.000Z', mode: 'device', startedAt: '2026-07-13T02:59:00.000Z', status: 'succeeded' }, 'signed_out') as unknown as Rows,
    );
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: /Kimi Code/i }));
    const signIn = await screen.findByRole('button', { name: 'Sign in with a code' });
    expect(refresh).not.toHaveBeenCalled();

    loginApi.start.mockResolvedValueOnce(kimi(running, 'signed_out'));
    // The page polls while the sign-in runs; the next read says it finished.
    loginApi.fetch.mockResolvedValueOnce(
      kimi({ completedAt: '2026-07-13T04:02:00.000Z', mode: 'device', startedAt: running.startedAt, status: 'succeeded' }, 'signed_in') as unknown as Rows,
    );
    fireEvent.click(signIn);
    expect(await screen.findByLabelText('Kimi Code one-time code')).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
    expect(await screen.findByText('Signed in', undefined, { timeout: 5_000 })).toBeTruthy();
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  });

  it('hides the sign-in controls entirely when the provider is already signed in', async () => {
    loginApi.fetch.mockResolvedValueOnce({
      providers: [
        {
          checkedAt: '2026-07-13T04:00:00.000Z',
          command: 'mkimi',
          modes: [{ args: ['login'], mode: 'browser' as const }, { args: ['login', '--device-auth'], mode: 'device' as const }],
          detail: 'Logged in using ChatGPT',
          operation: { status: 'idle' as const },
          provider: 'kimi-cli' as const,
          state: 'signed_in' as const,
        },
      ],
    });
    renderPanel();
    fireEvent.click(await screen.findByRole('button', { name: /Kimi Code/i }));
    expect(await screen.findByText('Signed in')).toBeTruthy();
    // No sign-in buttons and no command footer while signed in (totoday
    // 08-29): the status line is the whole block. When the credential
    // expires the CLI reports signed_out and the controls come back.
    expect(screen.queryByRole('button', { name: 'Sign in with a code' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign in on this machine' })).toBeNull();
    expect(screen.queryByText(/stores your credentials/)).toBeNull();
  });

  it('shows the global Kimi context limit and saves the recommended cap', async () => {
    contextApi.save.mockResolvedValueOnce({
      providers: [
        {
          maxTokens: 262144,
          presets: [131072, 262144],
          provider: 'kimi-cli',
          recommended: 262144,
        },
      ],
    });
    runtimeCommandApi.save.mockResolvedValueOnce({
      providers: [
        { args: ['--profile', 'team one'], command: 'kimi-wrapper', defaultCommand: 'kimi', provider: 'kimi-cli' },
      ],
    });
    renderPanel();

    // Runtime command is global for all providers; context limit remains beside
    // it only for providers that support the managed cap.
    fireEvent.click(await screen.findByRole('button', { name: /Kimi Code/i }));
    fireEvent.click(screen.getByText(/Settings/i));

    const command = screen.getByRole('textbox', { name: 'Kimi Code command' });
    expect(command.getAttribute('placeholder')).toBe('kimi');
    fireEvent.change(command, { target: { value: 'kimi-wrapper' } });
    const args = screen.getByRole('textbox', { name: 'Kimi Code arguments' });
    fireEvent.change(args, { target: { value: '--profile\nteam one\n' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(runtimeCommandApi.save).toHaveBeenCalledWith(
        'kimi-cli',
        'kimi-wrapper',
        ['--profile', 'team one'],
      ),
    );

    const select = await screen.findByRole('combobox', { name: 'Kimi Code context limit' });
    expect((select as HTMLSelectElement).value).toBe('no-anima-limit');
    expect(screen.getByRole('option', { name: 'No Anima limit' })).toBeTruthy();
    expect(
      screen.getByText('Applies to all agents using this provider on their next session.'),
    ).toBeTruthy();
    fireEvent.change(select, { target: { value: '262144' } });
    await waitFor(() => expect(contextApi.save).toHaveBeenCalledWith('kimi-cli', 262144));
  });
});
