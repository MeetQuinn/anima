import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import {
  applyProviderCliUpdate,
  cancelProviderLogin,
  checkProviderClis,
  fetchProviderContextLimits,
  fetchProviderRuntimeCommands,
  fetchProviderUsage,
  refreshProviderUsage,
  saveProviderContextLimit,
  saveProviderRuntimeCommand,
  startProviderLogin,
  submitProviderLoginCode,
} from '@/api/system';
import { queryKeys } from '@/lib/query-keys';
import { cancelThenSetQueryData } from '@/lib/query-write';
import { useNow } from '@/hooks/useNow';
import { useConfirm } from '@/hooks/useConfirm';
import { useProviderCliStatus } from '@/hooks/useProviderCliStatus';
import { useProviderLogin } from '@/hooks/useProviderLogin';
import type { ProviderLoginMode } from '@shared/provider-login';
import type { ProviderCliRow } from '@shared/provider-cli';
import type { ProviderContextLimitProvider } from '@shared/provider-context-limits';
import type { ProviderUsageKind } from '@shared/provider-usage';
import { providerCatalogEntry } from '@shared/provider-catalog';
import { ProviderDialog } from '@/components/usage/ProviderDialog';
import { ProviderRow } from '@/components/usage/ProviderRow';
import { formatAgo } from '@/components/usage/format';
import { PageAction } from './PageParts';

/** Every provider on this computer, one row each. Whatever is behind a row opens in its dialog. */
export default function ProvidersPage() {
  const queryClient = useQueryClient();
  const { confirm, modal } = useConfirm();
  const [openProvider, setOpenProvider] = useState<ProviderUsageKind>();
  const [savingContextProvider, setSavingContextProvider] = useState<ProviderUsageKind>();
  const [contextLimitFailure, setContextLimitFailure] = useState<{
    message: string;
    provider: ProviderUsageKind;
  }>();
  const [savingRuntimeCommandProvider, setSavingRuntimeCommandProvider] =
    useState<ProviderUsageKind>();
  const [runtimeCommandFailure, setRuntimeCommandFailure] = useState<{
    message: string;
    provider: ProviderUsageKind;
  }>();
  const { data: cliData, isLoading: cliLoading, isFetching: cliFetching } = useProviderCliStatus();
  const { data: loginData, isFetching: loginFetching, refetch: refetchLogin } = useProviderLogin();
  const [loginBusyProvider, setLoginBusyProvider] = useState<ProviderUsageKind>();
  const [loginFailure, setLoginFailure] = useState<{ message: string; provider: ProviderUsageKind }>();

  const {
    data: usageData,
    isLoading: usageLoading,
    isFetching: usageFetching,
  } = useQuery({
    queryKey: queryKeys.providerUsage(),
    queryFn: fetchProviderUsage,
    staleTime: 60_000,
  });
  const {
    data: runtimeCommands,
    isFetching: runtimeCommandsFetching,
    refetch: refetchRuntimeCommands,
  } = useQuery({
    queryKey: queryKeys.providerRuntimeCommands(),
    queryFn: fetchProviderRuntimeCommands,
    staleTime: 30_000,
  });
  const {
    data: contextLimits,
    isFetching: contextLimitsFetching,
    refetch: refetchContextLimits,
  } = useQuery({
    queryKey: queryKeys.providerContextLimits(),
    queryFn: fetchProviderContextLimits,
    staleTime: 30_000,
  });

  // A finished sign-in changes what the usage card can read (credential, plan,
  // quota), so re-read usage once when a sign-in this page was following ends
  // signed in. Without this the card keeps its pre-sign-in "no credential" row
  // until the operator presses refresh.
  const followedLogins = useRef(new Set<ProviderUsageKind>());
  useEffect(() => {
    let signedIn = false;
    for (const row of loginData?.providers ?? []) {
      if (row.operation.status === 'running') followedLogins.current.add(row.provider);
      else if (followedLogins.current.delete(row.provider)) {
        signedIn ||= row.operation.status === 'succeeded' || row.state === 'signed_in';
      }
    }
    if (!signedIn) return;
    void refreshProviderUsage().then(
      (usage) => queryClient.setQueryData(queryKeys.providerUsage(), usage),
      () => undefined, // the refresh button still works; the sign-in itself succeeded
    );
  }, [loginData, queryClient]);

  // Ticks every minute — keeps reset countdowns and "updated X ago" current.
  const now = useNow();

  async function refreshAll(): Promise<void> {
    const [usage, , , status] = await Promise.all([
      refreshProviderUsage(),
      refetchContextLimits(),
      refetchRuntimeCommands(),
      checkProviderClis(),
      refetchLogin(),
    ]);
    queryClient.setQueryData(queryKeys.providerUsage(), usage);
    await cancelThenSetQueryData(queryClient, queryKeys.providerCliStatus(), status);
  }

  async function changeContextLimit(provider: ProviderContextLimitProvider, maxTokens: number | null): Promise<void> {
    setSavingContextProvider(provider);
    setContextLimitFailure(undefined);
    try {
      const next = await saveProviderContextLimit(provider, maxTokens);
      queryClient.setQueryData(queryKeys.providerContextLimits(), next);
    } catch (error) {
      setContextLimitFailure({
        message: error instanceof Error ? error.message : 'Could not save context limit',
        provider,
      });
    } finally {
      setSavingContextProvider(undefined);
    }
  }

  async function changeRuntimeCommand(
    provider: ProviderUsageKind,
    command: string | null,
    args: string[],
  ): Promise<void> {
    setSavingRuntimeCommandProvider(provider);
    setRuntimeCommandFailure(undefined);
    try {
      const next = await saveProviderRuntimeCommand(provider, command, args);
      queryClient.setQueryData(queryKeys.providerRuntimeCommands(), next);
    } catch (error) {
      setRuntimeCommandFailure({
        message:
          error instanceof Error
            ? error.message
            : 'Could not save command',
        provider,
      });
    } finally {
      setSavingRuntimeCommandProvider(undefined);
    }
  }

  async function runProviderLogin(
    provider: ProviderUsageKind,
    action: 'cancel' | ProviderLoginMode | { code: string },
  ): Promise<void> {
    setLoginBusyProvider(provider);
    setLoginFailure(undefined);
    try {
      const next =
        action === 'cancel'
          ? await cancelProviderLogin(provider)
          : typeof action === 'object'
            ? await submitProviderLoginCode(provider, action.code)
            : await startProviderLogin(provider, action);
      await cancelThenSetQueryData(queryClient, queryKeys.providerLogin(), next);
    } catch (error) {
      setLoginFailure({
        message:
          error instanceof Error
            ? error.message
            : action === 'cancel'
              ? 'Could not cancel sign-in'
              : typeof action === 'object'
                ? 'Could not send the code'
                : 'Could not start sign-in',
        provider,
      });
    } finally {
      setLoginBusyProvider(undefined);
    }
  }

  // An update that has to be run by hand, or can't start now, is explained in the dialog.
  function requestUpdate(row: ProviderCliRow): void {
    if (row.updateMode === 'managed' && !cliData?.upgradeLocked) requestApply(row);
    else setOpenProvider(row.provider);
  }

  function requestApply(row: ProviderCliRow): void {
    const enabledAgents = row.agents.filter((agent) => agent.enabled);
    confirm({
      title: `Update ${row.label}?`,
      description: (
        <div className="space-y-2">
          <p>
            Update {row.label} on this machine from v{row.installedVersion} to v{row.latestVersion}.
            {enabledAgents.length > 0
              ? ` Used by ${enabledAgents.length} ${enabledAgents.length === 1 ? 'agent' : 'agents'}: ${enabledAgents.map((agent) => agent.name).join(', ')}.`
              : ''}
          </p>
          <p>
            Running sessions continue uninterrupted and use the new version on next restart. Sign-in
            and settings won’t change.
          </p>
        </div>
      ),
      confirmLabel: 'Update provider',
      busyLabel: 'Installing…',
      onConfirm: async () => {
        await applyProviderCliUpdate(row.provider);
        await queryClient.invalidateQueries({ queryKey: queryKeys.providerCliStatus() });
      },
    });
  }

  const usageOf = (provider: ProviderUsageKind) => usageData?.providers.find((row) => row.provider === provider);
  const loginOf = (provider: ProviderUsageKind) => loginData?.providers.find((row) => row.provider === provider);
  // A provider whose binary genuinely isn't on this machine has nothing to show
  // or act on, so it isn't listed. 'unknown' (there, but its version couldn't be
  // read) is: its dialog says "Version unknown".
  const visible = (cliData?.providers ?? []).filter((row) => row.state !== 'not_installed');
  const opened = visible.find((row) => row.provider === openProvider);
  const openedLimit = contextLimits?.providers.find((row) => row.provider === openProvider);
  const checkedAt = [...(usageData?.providers ?? []), ...visible]
    .map((row) => row.checkedAt)
    .filter((value): value is string => Boolean(value))
    .sort()
    .at(-1);
  const fetching =
    usageFetching || cliFetching || contextLimitsFetching || runtimeCommandsFetching || loginFetching;

  return (
    <>
      <PageAction>
        <div className="flex items-center gap-2">
          {checkedAt && !fetching && (
            <span className="hidden font-sans text-[13px] text-text-subtle md:inline">
              Checked {formatAgo(checkedAt, now)}
            </span>
          )}
          {fetching && <span className="hidden font-sans text-[13px] text-text-subtle md:inline">Checking…</span>}
          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={fetching}
            className="flex size-11 items-center justify-center rounded-md text-text-muted outline-none transition-colors hover:bg-surface-elevated hover:text-text focus-visible:outline focus-visible:outline-accent md:-mr-2 md:size-8"
            aria-label="Refresh providers"
            title="Refresh"
          >
            <RefreshCw className={`size-4 ${fetching ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
        </div>
      </PageAction>

      {cliLoading ? (
        <ul aria-hidden className="-mt-2 divide-y divide-border-soft/60">
          {[0, 1, 2, 3].map((row) => (
            <li key={row} className="flex animate-pulse items-center gap-4 py-4">
              <span className="size-11 rounded-[11px] bg-surface-hover" />
              <span className="space-y-2">
                <span className="block h-4 w-28 rounded-sm bg-surface-hover" />
                <span className="block h-3 w-44 rounded-sm bg-surface-hover" />
              </span>
            </li>
          ))}
        </ul>
      ) : visible.length > 0 ? (
        <ul className="-mt-2 divide-y divide-border-soft/60">
          {visible.map((row) => (
            <ProviderRow
              key={row.provider}
              management={row}
              usage={usageOf(row.provider)}
              usageLoading={usageLoading}
              login={loginOf(row.provider)}
              now={now}
              onOpen={() => setOpenProvider(row.provider)}
              onUpdate={() => requestUpdate(row)}
            />
          ))}
        </ul>
      ) : (
        <p className="font-sans text-[14px] leading-6 text-text-muted">No installed providers found.</p>
      )}

      {opened && (
        <ProviderDialog
          key={opened.provider}
          management={opened}
          usage={usageOf(opened.provider)}
          login={loginOf(opened.provider)}
          loginBusy={loginBusyProvider === opened.provider}
          loginError={loginFailure?.provider === opened.provider ? loginFailure.message : undefined}
          onLoginStart={(mode) => void runProviderLogin(opened.provider, mode)}
          onLoginCancel={() => void runProviderLogin(opened.provider, 'cancel')}
          onLoginCode={(code) => void runProviderLogin(opened.provider, { code })}
          updateLocked={Boolean(cliData?.upgradeLocked)}
          onUpdate={() => requestApply(opened)}
          contextLimit={openedLimit}
          contextLimitError={
            contextLimitFailure?.provider === opened.provider ? contextLimitFailure.message : undefined
          }
          contextLimitSaving={savingContextProvider === opened.provider}
          onContextLimitChange={(maxTokens) => openedLimit && void changeContextLimit(openedLimit.provider, maxTokens)}
          runtimeCommand={
            runtimeCommands?.providers.find((row) => row.provider === opened.provider) ?? {
              args: [],
              command: null,
              defaultCommand: providerCatalogEntry(opened.provider)?.command ?? opened.provider,
              provider: opened.provider,
            }
          }
          runtimeCommandError={
            runtimeCommandFailure?.provider === opened.provider ? runtimeCommandFailure.message : undefined
          }
          runtimeCommandSaving={savingRuntimeCommandProvider === opened.provider}
          onRuntimeCommandSave={(command, args) => void changeRuntimeCommand(opened.provider, command, args)}
          onClose={() => setOpenProvider(undefined)}
        />
      )}
      {modal}
    </>
  );
}
