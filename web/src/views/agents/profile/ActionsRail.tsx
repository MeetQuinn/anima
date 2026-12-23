/**
 * ActionsRail — the two lifecycle actions in regular use, Restart and Rotate, as
 * visible buttons beside the Profile page (desktop only). Everything else (Copy
 * diagnostics, Disable, Remove) lives in the header's ⋯ menu, which also carries
 * these two for the other tabs and for mobile.
 *
 * Logic lives in `useAgentActions` (shared with the ⋯ menu): a disabled agent
 * blocks Restart, confirms and refresh side effects are identical. `ActionsRail`
 * itself is presentational; `ProfileActionsRail` is the connected surface the
 * Profile page mounts.
 */
import { RefreshCw, RotateCcw, type LucideIcon } from 'lucide-react';

import { useAgentActions } from '@/hooks/useAgentActions';

function RailButton({
  label,
  icon: Icon,
  onSelect,
  disabledReason,
}: {
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
  /** Set when the action can't run now; says why on hover. */
  disabledReason?: string;
}) {
  return (
    <button
      type="button"
      disabled={Boolean(disabledReason)}
      title={disabledReason}
      onClick={onSelect}
      className="flex h-9 w-full items-center gap-2.5 rounded-md border border-border bg-surface px-3 text-left font-sans text-[14px] font-medium text-text outline-none transition-colors hover:bg-surface-elevated focus-visible:border-accent disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-surface"
    >
      <Icon strokeWidth={1.5} className="size-4 shrink-0 text-text-muted" aria-hidden="true" />
      {label}
    </button>
  );
}

export function ActionsRail({
  enabled,
  showRestart,
  onRotateSession,
  onRestart,
}: {
  enabled: boolean;
  /**
   * False when provider health says restart is not the remedy: the page already
   * shows that remedy, so the rail leaves the button out rather than greying it.
   */
  showRestart: boolean;
  onRotateSession: () => void;
  onRestart: () => void;
}) {
  return (
    <aside aria-label="Agent actions" className="w-48 shrink-0 space-y-2">
      {showRestart && (
        <RailButton
          label="Restart agent"
          icon={RefreshCw}
          onSelect={onRestart}
          disabledReason={enabled ? undefined : 'Enable this agent before restarting.'}
        />
      )}
      <RailButton label="Rotate session" icon={RotateCcw} onSelect={onRotateSession} />
    </aside>
  );
}

/** The connected rail the Profile page mounts (desktop only at the call site). */
export function ProfileActionsRail() {
  const { agent, enabled, providerAction, restartBlocked, confirmRotateSession, confirmRestart, modal } =
    useAgentActions();

  if (!agent) return null;

  return (
    <>
      <ActionsRail
        enabled={enabled}
        showRestart={!providerAction && !restartBlocked}
        onRotateSession={confirmRotateSession}
        onRestart={confirmRestart}
      />
      {modal}
    </>
  );
}
