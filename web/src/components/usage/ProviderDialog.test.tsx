import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProviderCliRow } from '@shared/provider-cli';
import type { ProviderConnection, ProviderUsageRow } from '@shared/provider-usage';
import { ProviderDialog } from './ProviderDialog';

afterEach(cleanup);

const management: ProviderCliRow = {
  agents: [],
  installSource: 'claude-native',
  installedVersion: '2.1.284',
  label: 'Claude Code',
  operation: { status: 'idle' },
  provider: 'claude-code',
  state: 'current',
  updateAvailable: false,
  updateMode: 'managed',
};
const connection: ProviderConnection = {
  method: 'api-key',
  credential: 'helper',
  endpoint: 'http://127.0.0.1:18318',
  scope: 'machine-default',
  status: 'configured',
};
function usage(extra: Partial<ProviderUsageRow> = {}): ProviderUsageRow {
  return {
    checkedAt: '2026-10-07T12:00:00Z',
    connection,
    extras: [],
    label: 'Claude Code',
    provider: 'claude-code',
    source: 'private-api',
    status: 'unavailable',
    windows: [],
    ...extra,
  };
}
function show(row: ProviderUsageRow) {
  return render(
    <ProviderDialog
      management={management}
      usage={row}
      login={{
        provider: 'claude-code',
        command: 'claude',
        modes: [{ args: ['auth', 'login'], mode: 'paste' }],
        state: 'signed_out',
        operation: { status: 'idle' },
      }}
      loginBusy={false}
      onLoginStart={() => {}}
      onLoginCancel={() => {}}
      onLoginCode={() => {}}
      updateLocked={false}
      onUpdate={() => {}}
      contextLimitSaving={false}
      onContextLimitChange={() => {}}
      runtimeCommand={{ provider: 'claude-code', command: null, defaultCommand: 'claude', args: [] }}
      runtimeCommandSaving={false}
      onRuntimeCommandSave={() => {}}
      onClose={() => {}}
    />,
  );
}

describe('ProviderDialog', () => {
  it('shows an API key and its endpoint without a sign-in, an invented quota or a claim that it works', () => {
    show(usage());
    expect(screen.getByText('API key')).toBeTruthy();
    expect(screen.getByText('http://127.0.0.1:18318')).toBeTruthy();
    expect(screen.getByText('Through a credential helper')).toBeTruthy();
    expect(screen.queryByText(/Not configured|Not signed in|0%|Connected/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Sign in/ })).toBeNull();
  });
  it('says why a subscription has nothing to show', () => {
    show(
      usage({
        connection: { ...connection, method: 'subscription' },
        error: { type: 'unauthorized', message: 'Stored subscription login expired.' },
      }),
    );
    expect(screen.getByText('Sign-in expired')).toBeTruthy();
    expect(screen.getByText('Stored subscription login expired.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
  });
  it('continues to render old runtime rows without connection metadata', () => {
    show(
      usage({
        connection: undefined,
        error: { type: 'not_configured', message: 'Legacy missing token' },
      }),
    );
    expect(screen.getByText('Not configured')).toBeTruthy();
    expect(screen.getByText('Legacy missing token')).toBeTruthy();
  });
  it('renders backticked CLI commands in usage errors as inline code without literal backticks', () => {
    show(
      usage({
        connection: undefined,
        error: {
          type: 'not_configured',
          message:
            'This Antigravity CLI does not accept `--settings`, which the quota check needs; update it with `agy update`.',
        },
      }),
    );
    const codes = Array.from(document.querySelectorAll('dd code')).map((el) => el.textContent);
    expect(codes).toContain('--settings');
    expect(codes).toContain('agy update');
    expect(document.body.textContent).not.toContain('`');
    expect(document.body.textContent).toContain(
      'This Antigravity CLI does not accept --settings, which the quota check needs; update it with agy update.',
    );
  });
});
