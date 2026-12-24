import { type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { checkRuntimeUpgrade } from '@/api/system';
import { BusyConfirmModal, ProgressOverlay, restartEcho, resumedText } from '@/components/restart-shared';
import { useRuntimeUpgradeAction } from '@/hooks/useRuntimeUpgradeAction';
import { queryKeys } from '@/lib/query-keys';
import { cancelThenSetQueryData } from '@/lib/query-write';
import { queryClient } from '@/query-client';
import type { RuntimeUpgradeOperation } from '@shared/runtime-upgrade';
import { Button } from '@/components/ui/button';
import { RowButton, RowNote, SettingRow } from './PageParts';

// The server keeps the last result until the next update, so a failure is news for
// an hour; after that the offer itself is the way to try again.
const RECENT_FAILURE_MS = 60 * 60_000;

/**
 * The version this computer runs, and the one place an update starts: a line
 * under the version says how it stands, and the button is there only when there
 * is something to do. The version is written once.
 *
 * Agents at work don't block an update: a confirm names them, and they pause and
 * pick up again after the restart.
 */
export default function VersionRow({ version }: { version?: string }) {
  const {
    status,
    isLoading,
    phase,
    applyError,
    runningNames,
    availableTarget,
    inProgressTarget,
    inProgress,
    requestUpgrade,
    performUpgrade,
    cancelConfirm,
  } = useRuntimeUpgradeAction();
  const check = useMutation({
    mutationFn: checkRuntimeUpgrade,
    onSuccess: (next) => cancelThenSetQueryData(queryClient, queryKeys.runtimeUpgrade(), next),
  });

  const checkAgain = (
    <button
      type="button"
      onClick={() => check.mutate()}
      disabled={check.isPending}
      aria-label={check.isPending ? 'Checking for updates' : 'Check for updates'}
      title={check.isPending ? 'Checking for updates…' : 'Check for updates'}
      className="-my-3 inline-flex size-11 items-center justify-center rounded-md text-text-subtle outline-none transition-colors hover:text-text focus-visible:outline focus-visible:outline-accent disabled:cursor-default md:my-0 md:size-6"
    >
      <RefreshCw aria-hidden className={`size-3.5 ${check.isPending ? 'animate-spin' : ''}`} />
    </button>
  );

  let note: ReactNode;
  let action: ReactNode = null;
  if (!status) {
    // An empty answer that isn't loading is a passing fetch error: say nothing.
    note = isLoading ? 'Checking for updates…' : null;
  } else if (inProgress) {
    note = (
      <span className="inline-flex items-center gap-2">
        <RefreshCw aria-hidden className="size-3.5 animate-spin text-accent" />
        {inProgressTarget ? `Updating to ${inProgressTarget}…` : 'Updating…'}
      </span>
    );
  } else if (status.operation.status === 'failed' && isFailureFresh(status.operation.completedAt)) {
    note = <UpdateFailed currentVersion={status.currentVersion} operation={status.operation} />;
    action = <RowButton onClick={requestUpgrade}>Try again</RowButton>;
  } else if (status.state === 'unsupported') {
    note = <span title={status.unsupportedReason}>Managed updates unavailable</span>;
  } else if (status.state === 'available' && availableTarget) {
    note = (
      <>
        <span className="break-all">{availableTarget}</span> is available.
        {status.releaseNotesUrl && (
          <>
            {' '}
            <a
              href={status.releaseNotesUrl}
              target="_blank"
              rel="noreferrer"
              className="underline decoration-text-subtle/40 underline-offset-2 hover:text-text"
            >
              Release notes
            </a>
          </>
        )}
      </>
    );
    action = (
      <Button onClick={requestUpgrade} className="h-11 rounded-md px-3 md:h-8">
        Update &amp; restart
      </Button>
    );
  } else {
    // How many picked their work up again after an update, while that is news.
    const echo = restartEcho(echoSignal(status.operation));
    note = (
      <span className="inline-flex flex-wrap items-center gap-x-1.5">
        {status.state === 'error' ? (
          <span title={status.checkError?.message}>Update check unavailable</span>
        ) : (
          <span>Up to date</span>
        )}
        {status.state !== 'error' && echo?.kind === 'resumed' && <span>· {resumedText(echo.count)}</span>}
        {checkAgain}
      </span>
    );
  }

  return (
    <>
      <SettingRow label="Version" action={action}>
        <span className="break-all">{version ?? status?.currentVersion ?? '—'}</span>
        {note && <RowNote>{note}</RowNote>}
        {check.isError && <RowNote>Update check failed. Showing last result.</RowNote>}
        {applyError && (
          <p role="alert" className="font-sans text-[13px] leading-5 text-health-error">
            {applyError}
          </p>
        )}
      </SettingRow>
      {phase === 'confirming' && availableTarget && (
        <BusyConfirmModal
          kind="upgrade"
          runningNames={runningNames}
          target={availableTarget}
          onCancel={cancelConfirm}
          onConfirm={() => void performUpgrade()}
        />
      )}
      {phase === 'applying' && (
        <ProgressOverlay
          above
          title={availableTarget ? `Installing ${availableTarget}…` : 'Installing update…'}
          body="Anima keeps running while the update installs, then asks working agents to pause and restarts. The dashboard reloads automatically when Anima is back."
        />
      )}
    </>
  );
}

/**
 * The dashboard is answering, so nothing is bricked. The one alarming case is a
 * failed rollback: the running version is no longer certain, so don't name it.
 */
function UpdateFailed({ currentVersion, operation }: { currentVersion: string; operation: RuntimeUpgradeOperation }) {
  return (
    <div role="alert" className="space-y-0.5">
      <p className="text-health-error">
        {operation.rollback === 'failed'
          ? 'Update failed and rollback didn’t finish. The server may need attention.'
          : `Update failed. Still on ${currentVersion}.`}
      </p>
      {operation.error && <p className="break-words">{operation.error}</p>}
      {operation.logPath && <p className="break-all text-text-subtle">Log: {operation.logPath}</p>}
    </div>
  );
}

function isFailureFresh(completedAt: string | undefined): boolean {
  return !completedAt || Date.now() - Date.parse(completedAt) < RECENT_FAILURE_MS;
}

function echoSignal(op: RuntimeUpgradeOperation) {
  return {
    completedAt: op.completedAt,
    fallbackToIdle: op.restart?.fallbackToIdle,
    interruptedCount: op.restart?.interruptedCount,
    mode: op.restart?.mode,
    resumedCount: op.restart?.resumedCount,
  };
}
