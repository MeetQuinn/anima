import { useState } from 'react';
import { ArrowUp, Check, ChevronDown, Copy } from 'lucide-react';

import type { ProviderCliRow } from '@shared/provider-cli';
import type { ProviderContextLimitRow } from '@shared/provider-context-limits';
import type { ProviderLoginMode, ProviderLoginRow } from '@shared/provider-login';
import type { ProviderRuntimeCommandRow } from '@shared/provider-runtime-commands';
import type { ProviderUsageRow } from '@shared/provider-usage';
import { renderInlineCode } from '@/lib/inline-code';
import { BrandIcon } from './BrandIcon';
import { ProviderSignIn } from './ProviderSignIn';
import { WindowRow } from './WindowRow';
import { extraValue, formatContextTokens, providerCollapsedSummary, providerConnectionSummary, providerUsageErrorMessage, splitExtras } from './format';

// ---------------------------------------------------------------------------
// Provider unit
// ---------------------------------------------------------------------------

// Refreshing is a panel-level act, not a per-row one: the header's "Refresh
// providers" re-reads every provider at once. The row is identity + usage for
// the single native credential; multi-account add/switch lives outside Anima.
export function ProviderUnit({
  expanded,
  globallyLocked = false,
  management,
  now,
  onApply,
  onCopyCommand,
  onToggleExpanded,
  usages,
  contextLimit,
  contextLimitError,
  contextLimitSaving = false,
  onContextLimitChange,
  runtimeCommand,
  runtimeCommandError,
  runtimeCommandSaving = false,
  onRuntimeCommandSave,
  login,
  loginBusy = false,
  loginError,
  onLoginStart,
  onLoginCancel,
  onLoginCode,
}: {
  expanded: boolean;
  globallyLocked?: boolean;
  management: ProviderCliRow;
  now: Date;
  onApply: () => void;
  onCopyCommand: () => void | Promise<void>;
  onToggleExpanded: () => void;
  usages: ProviderUsageRow[];
  contextLimit?: ProviderContextLimitRow;
  contextLimitError?: string;
  contextLimitSaving?: boolean;
  onContextLimitChange: (maxTokens: number | null) => void;
  runtimeCommand: ProviderRuntimeCommandRow;
  runtimeCommandError?: string;
  runtimeCommandSaving?: boolean;
  onRuntimeCommandSave: (command: string | null, args: string[]) => void;
  login?: ProviderLoginRow;
  loginBusy?: boolean;
  loginError?: string;
  onLoginStart?: (mode: ProviderLoginMode) => void;
  onLoginCancel?: () => void;
  onLoginCode?: (code: string) => void;
}) {
  const [commandCopy, setCommandCopy] = useState<{ command: string; status: 'copied' | 'failed' }>();
  const copyStatus = commandCopy?.command === management.manualCommand ? commandCopy?.status : undefined;

  async function copyCommand(): Promise<void> {
    const command = management.manualCommand!;
    setCommandCopy(undefined);
    try {
      await onCopyCommand();
      setCommandCopy({ command, status: 'copied' });
    } catch {
      setCommandCopy({ command, status: 'failed' });
    }
  }

  const storedRuntimeCommand = runtimeCommand.command ?? '';
  const storedRuntimeArgs = runtimeCommand.args.join('\n');
  const [runtimeCommandEdit, setRuntimeCommandEdit] = useState({
    source: storedRuntimeCommand,
    value: storedRuntimeCommand,
  });
  const runtimeCommandDraft =
    runtimeCommandEdit.source === storedRuntimeCommand
      ? runtimeCommandEdit.value
      : storedRuntimeCommand;
  const [runtimeArgsEdit, setRuntimeArgsEdit] = useState({
    source: storedRuntimeArgs,
    value: storedRuntimeArgs,
  });
  const runtimeArgsDraft =
    runtimeArgsEdit.source === storedRuntimeArgs
      ? runtimeArgsEdit.value
      : storedRuntimeArgs;
  const usage = usages[0];
  const operation = management.operation.provider === management.provider ? management.operation : undefined;
  const runningAgents = management.agents.filter((agent) => agent.runningVersion);
  const canApply = management.updateAvailable && management.updateMode === 'managed';
  const updateLocked = globallyLocked || management.operation.status === 'running';
  const installing = operation?.status === 'running';
  const manualUpdate = !installing && management.updateAvailable && management.updateMode === 'manual';
  const updateOffer = !installing && management.updateAvailable && (canApply || manualUpdate);
  const staleSessions =
    operation?.status === 'succeeded' &&
    runningAgents.some((agent) => agent.runningVersion !== management.installedVersion);
  // Errors and in-flight operations force open so they are never trapped
  // behind a fold. A mere update offer does NOT auto-expand — it renders when
  // the user opens the provider, and the footer dot still signals it globally.
  const signInActive = login?.operation.status === 'running' || login?.operation.status === 'failed';
  const needsAttention = installing
    || operation?.status === 'failed'
    || staleSessions
    || signInActive;
  const open = expanded || needsAttention;
  const collapsedSummary = providerCollapsedSummary(usage ? [usage] : []);
  const normalizedRuntimeCommand = runtimeCommandDraft.trim();
  const normalizedRuntimeArgs = runtimeArgsFromEditor(runtimeArgsDraft);
  const runtimeCommandChanged =
    normalizedRuntimeCommand !== storedRuntimeCommand ||
    JSON.stringify(normalizedRuntimeArgs) !== JSON.stringify(runtimeCommand.args);

  return (
    <div>
      <button
        type="button"
        onClick={onToggleExpanded}
        aria-expanded={open}
        className="-mx-1 flex w-[calc(100%+0.5rem)] items-center gap-2.5 rounded-md px-1 py-1.5 text-left hover:bg-surface-elevated/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
      >
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-text-subtle transition-transform ${open ? 'rotate-0' : '-rotate-90'}`}
          aria-hidden
        />
        <BrandIcon provider={management.provider} label={management.label} />
        <span className="min-w-0 flex-1 truncate font-serif text-[16px] font-semibold text-text">
          {management.label}
        </span>
        {!open && (
          <span className="max-w-[18rem] shrink-0 text-right font-sans text-[12px] leading-snug text-text-muted">
            {needsAttention ? (
              <span className="text-health-warn">Needs attention</span>
            ) : !management.installedVersion ? (
              management.state === 'not_installed' ? 'Not installed' : 'Version unknown'
            ) : (
              collapsedSummary
            )}
          </span>
        )}
        {open && !management.installedVersion && (
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-text-subtle">
            {management.state === 'not_installed' ? 'Not installed' : 'Version unknown'}
          </span>
        )}
      </button>

      {open && (
        <div className="mt-2 space-y-3 md:pl-[58px]">
          {(needsAttention || updateOffer) && (
            <div className="space-y-1.5">
              {installing && <p className="font-sans text-[11px] text-text-muted">Installing…</p>}
              {operation?.status === 'failed' && (
                <p className="font-sans text-[11px] leading-relaxed text-health-error">
                  {operation.error ?? 'Update failed'}
                </p>
              )}
              {updateOffer && (
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="shrink-0 font-sans text-[11px] text-health-warn">
                    Update available{management.latestVersion ? ` · v${management.latestVersion}` : ''}
                  </span>
                  {canApply ? (
                    <button
                      type="button"
                      onClick={onApply}
                      disabled={updateLocked}
                      title={management.latestVersion ? `Update to v${management.latestVersion}` : 'Update'}
                      className="flex h-[44px] shrink-0 items-center gap-1 rounded-sm bg-accent px-3 font-sans text-[10px] font-semibold text-white hover:bg-accent/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40 md:h-6 md:px-2"
                    >
                      <ArrowUp className="h-3 w-3" />
                      Update
                    </button>
                  ) : (
                    management.manualCommand && (
                      <button
                        type="button"
                        onClick={() => void copyCommand()}
                        className="flex h-[44px] shrink-0 items-center gap-1 rounded-sm bg-accent px-3 font-sans text-[10px] font-semibold text-white hover:bg-accent/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent md:h-6 md:px-2"
                        title="Copy update command"
                      >
                        {copyStatus === 'copied' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        {copyStatus === 'copied' ? 'Copied' : 'Copy update command'}
                      </button>
                    )
                  )}
                </div>
              )}
              {manualUpdate && management.manualCommand && (
                <div className="space-y-1 font-sans text-[11px] leading-relaxed text-text-muted">
                  <p>
                    Run <code className="break-all font-mono text-text select-text">{management.manualCommand}</code> on this machine to update.
                  </p>
                  {management.sourceDetail && <p className="text-text-subtle">{management.sourceDetail}</p>}
                  {copyStatus === 'failed' && (
                    <p role="alert" className="text-health-error">Could not copy. Select the command and copy it manually.</p>
                  )}
                  {copyStatus === 'copied' && <p role="status" className="sr-only">Command copied.</p>}
                </div>
              )}
              {staleSessions && (
                <p className="font-sans text-[11px] leading-relaxed text-text-muted">
                  New sessions use v{management.installedVersion}. Existing sessions keep their current version until
                  restart.
                </p>
              )}
            </div>
          )}

          {usage ? (
            <UsageCard now={now} usage={usage} />
          ) : (
            <div className="space-y-0.5 opacity-60">
              <span className="font-sans text-[12px] text-text-muted">Not configured</span>
            </div>
          )}

          {login && login.state !== 'unsupported' && usage?.connection?.method !== 'api-key' && usage?.connection?.method !== 'cloud' && onLoginStart && onLoginCancel && onLoginCode && (
            <ProviderSignIn
              busy={loginBusy}
              error={loginError}
              label={management.label}
              login={login}
              onCancel={onLoginCancel}
              onStart={onLoginStart}
              onSubmitCode={onLoginCode}
            />
          )}

          <details className="group">
            <summary className="flex cursor-pointer list-none items-center gap-1 font-sans text-[10px] uppercase tracking-[0.08em] text-text-subtle hover:text-text-muted">
              <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" />
              Settings
            </summary>
            <div className="mt-2 space-y-4 border-l border-border-soft pl-3">
              <form
                className="space-y-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  onRuntimeCommandSave(
                    normalizedRuntimeCommand || null,
                    normalizedRuntimeArgs,
                  );
                }}
              >
                <label className="block font-sans text-[10px] font-medium uppercase tracking-[0.08em] text-text-subtle">
                  Command
                  <input
                    aria-label={`${management.label} command`}
                    autoCapitalize="off"
                    autoComplete="off"
                    className="mt-1.5 block min-h-[44px] w-full rounded-sm border border-border-soft bg-surface-elevated px-3 font-mono text-[12px] text-text placeholder:text-text-subtle focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-wait disabled:opacity-60"
                    disabled={runtimeCommandSaving}
                    onChange={(event) =>
                      setRuntimeCommandEdit({
                        source: storedRuntimeCommand,
                        value: event.currentTarget.value,
                      })
                    }
                    placeholder={runtimeCommand.defaultCommand}
                    spellCheck={false}
                    value={runtimeCommandDraft}
                  />
                </label>
                <label className="block font-sans text-[10px] font-medium uppercase tracking-[0.08em] text-text-subtle">
                  Arguments
                  <textarea
                    aria-label={`${management.label} arguments`}
                    autoCapitalize="off"
                    autoComplete="off"
                    className="mt-1.5 block min-h-[88px] w-full resize-y rounded-sm border border-border-soft bg-surface-elevated px-3 py-2.5 font-mono text-[12px] leading-relaxed text-text placeholder:text-text-subtle focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-wait disabled:opacity-60"
                    disabled={runtimeCommandSaving}
                    onChange={(event) =>
                      setRuntimeArgsEdit({
                        source: storedRuntimeArgs,
                        value: event.currentTarget.value,
                      })
                    }
                    placeholder={management.provider === 'claude-code' ? '--chrome' : '--flag'}
                    rows={3}
                    spellCheck={false}
                    value={runtimeArgsDraft}
                  />
                </label>
                <div className="flex items-start justify-between gap-3">
                  <p className="font-sans text-[10px] leading-relaxed text-text-subtle">
                    Applies to agents using this provider that don’t set their own command. Command: a name or full path. Arguments: one per line, passed as-is (no shell).
                  </p>
                  <button
                    type="submit"
                    className="min-h-[44px] md:min-h-[36px] shrink-0 rounded-sm border border-border-soft px-3 font-sans text-[11px] font-medium text-text-muted hover:border-border hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40"
                    disabled={!runtimeCommandChanged || runtimeCommandSaving}
                  >
                    {runtimeCommandSaving ? 'Saving…' : 'Save'}
                  </button>
                </div>
                {runtimeCommandError && (
                  <p className="font-sans text-[10px] leading-relaxed text-health-error">
                    {runtimeCommandError}
                  </p>
                )}
              </form>

              {contextLimit && (
                <div className="space-y-1.5">
                  <label className="block font-sans text-[10px] font-medium uppercase tracking-[0.08em] text-text-subtle">
                    Context limit
                    <select
                      aria-label={`${management.label} context limit`}
                      className="mt-1.5 block min-h-[44px] w-full rounded-sm border border-border-soft bg-surface-elevated px-3 font-sans text-[12px] text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-wait disabled:opacity-60"
                      disabled={contextLimitSaving}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        onContextLimitChange(value === 'no-anima-limit' ? null : Number(value));
                      }}
                      value={contextLimit.maxTokens ?? 'no-anima-limit'}
                    >
                      <option value="no-anima-limit">No Anima limit</option>
                      {contextLimit.presets.map((preset) => (
                        <option key={preset} value={preset}>
                          {formatContextTokens(preset)}
                          {preset === contextLimit.recommended ? ' · recommended' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="font-sans text-[10px] leading-relaxed text-text-subtle">
                    Applies to all agents using this provider on their next session.
                  </p>
                  {contextLimitError && (
                    <p className="font-sans text-[10px] leading-relaxed text-health-error">
                      {contextLimitError}
                    </p>
                  )}
                </div>
              )}
            </div>
          </details>
        </div>
      )}
    </div>
  );
}

function UsageCard({ now, usage }: { now: Date; usage: ProviderUsageRow }) {
  const isAvailable = usage.status === 'available';
  const errorMessage = providerUsageErrorMessage(usage);
  const { plan: usagePlan, rest } = splitExtras(usage.extras);
  const name = usage.account;
  const connection = usage.connection;
  const plan = connection?.method === 'subscription' && usagePlan === 'Subscription' ? null : usagePlan;

  return (
    <div className="rounded-md border border-border-soft bg-surface-raised px-3.5 py-3 shadow-lift">
      {connection && (
        <div className="mb-3 space-y-1">
          <p className="font-sans text-[12px] text-text">{providerConnectionSummary(connection)}</p>
          {connection.endpoint && <p className="break-all font-mono text-[11px] text-text-muted">{connection.endpoint}</p>}
          {connection.credential === 'helper' && <p className="font-sans text-[11px] text-text-subtle">Credential helper configured</p>}
        </div>
      )}
      {(name || plan || usage.stale) && (
        <div className="flex min-w-0 items-baseline gap-2">
          {name && (
            <span className="min-w-0 truncate font-mono text-[12px] text-text" title={name}>
              {name}
            </span>
          )}
          {plan && (
            <span className="shrink-0 font-sans text-[11px] text-text-subtle">{plan}</span>
          )}
          {usage.stale && (
            <span className="shrink-0 font-sans text-[10px] text-text-subtle">· cached</span>
          )}
        </div>
      )}
      {connection && connection.method !== 'subscription' ? (
        <p className="font-sans text-[11px] leading-relaxed text-text-muted">
          {connection.method === 'api-key'
            ? 'Usage is managed by your API provider or gateway.'
            : connection.method === 'cloud'
              ? 'Usage and authentication are managed by your cloud provider.'
              : 'Subscription usage is not available for this configuration.'}
        </p>
      ) : isAvailable ? (
        <div className={name || plan ? 'mt-3 space-y-2' : 'space-y-2'}>
          {usage.windows.map((w, i) => (
            <WindowRow key={i} w={w} now={now} />
          ))}
          {rest.length > 0 && (
            <div className="flex flex-wrap gap-x-4 gap-y-0.5">
              {rest.map((e, i) => (
                <div key={i} className="flex items-baseline gap-1.5">
                  <span className="font-sans text-[11px] text-text-subtle">{e.label}</span>
                  <span className="font-mono text-[12px] tabular-nums text-text-muted">{extraValue(e)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="mt-2 space-y-1">
          <span className="font-sans text-[12px] text-text-muted">
            {usage.error?.type === 'not_configured'
              ? 'Not configured'
              : usage.error?.type === 'unauthorized'
                ? 'Sign-in expired'
                : usage.error?.type === 'network_error'
                  ? 'Unreachable'
                  : 'Unavailable'}
          </span>
          {errorMessage && <p className="font-sans text-[11px] leading-relaxed text-text-muted">{renderInlineCode(errorMessage)}</p>}
        </div>
      )}
    </div>
  );
}

export function runtimeArgsFromEditor(value: string): string[] {
  return value
    .replaceAll('\r\n', '\n')
    .split('\n')
    .filter((line) => line.trim().length > 0);
}
