import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderCliRow } from '@shared/provider-cli';
import type { ProviderRuntimeCommandRow } from '@shared/provider-runtime-commands';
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
const noCommand: ProviderRuntimeCommandRow = { provider: 'claude-code', command: null, defaultCommand: 'claude', args: [] };
function dialog(
  row: ProviderUsageRow,
  launch: { runtimeCommand?: ProviderRuntimeCommandRow; runtimeCommandError?: string; onRuntimeCommandSave?: () => void } = { runtimeCommand: noCommand },
) {
  return (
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
      runtimeCommandSaving={false}
      onRuntimeCommandSave={() => {}}
      onClose={() => {}}
      {...launch}
    />
  );
}
const show = (row: ProviderUsageRow) => render(dialog(row));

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

  it('offers no launch command to edit until the saved one is known, then shows that one', () => {
    const onRuntimeCommandSave = vi.fn();
    const { rerender } = render(dialog(usage(), { onRuntimeCommandSave }));
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    expect(screen.getByLabelText('Loading')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();

    const stored = { ...noCommand, command: 'my-claude', args: ['--chrome'] };
    rerender(dialog(usage(), { runtimeCommand: stored, onRuntimeCommandSave }));
    const command = screen.getByRole('textbox', { name: 'Claude Code command' }) as HTMLInputElement;
    const args = screen.getByRole('textbox', { name: 'Claude Code arguments' }) as HTMLTextAreaElement;
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect([command.value, args.value, save.disabled]).toEqual(['my-claude', '--chrome', true]);

    // Editing one keeps the other.
    fireEvent.change(args, { target: { value: '--chrome\n--verbose' } });
    fireEvent.click(save);
    expect(onRuntimeCommandSave).toHaveBeenCalledExactlyOnceWith('my-claude', ['--chrome', '--verbose']);

    // Changed elsewhere meanwhile: the fields follow what is saved now.
    rerender(dialog(usage(), { runtimeCommand: { ...stored, command: 'other-claude' }, onRuntimeCommandSave }));
    expect([command.value, args.value, save.disabled]).toEqual(['other-claude', '--chrome', true]);
  });

  it('says so when the saved launch command could not be loaded, with nothing to overwrite it', () => {
    render(dialog(usage(), { runtimeCommandError: 'Couldn’t load the launch command. Refresh to try again.' }));
    fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
    expect(screen.getByText('Couldn’t load the launch command. Refresh to try again.')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
