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
import { RefreshCw, RotateCcw } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { useAgentActions } from '@/hooks/useAgentActions';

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
        <Button
          variant="outline"
          disabled={!enabled}
          title={enabled ? undefined : 'Enable this agent before restarting.'}
          onClick={onRestart}
          className="w-full justify-start gap-2.5 px-3"
        >
          <RefreshCw className="text-text-muted" aria-hidden="true" />
          Restart agent
        </Button>
      )}
      <Button variant="outline" onClick={onRotateSession} className="w-full justify-start gap-2.5 px-3">
        <RotateCcw className="text-text-muted" aria-hidden="true" />
        Rotate session
      </Button>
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
