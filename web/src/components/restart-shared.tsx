import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { createPortal } from 'react-dom';
import { Check, RefreshCw, X } from 'lucide-react';
import { fetchServerInfo } from '@/api/system';
import { queryKeys } from '@/lib/query-keys';
import ConfirmModal from './ConfirmModal';

// ---------------------------------------------------------------------------
// Shared pieces for the v2 active-restart-drain + resume UI.
//
// Both the plain restart (RestartButton) and the managed upgrade
// (VersionRow) now use ONE drain-to-quiescent + resume model:
//   - All idle      → execute immediately, no modal (nothing to interrupt).
//   - Agents working → a light, continuity-first confirm naming the running
//                      agents. Running only — queued items are NOT blockers in
//                      drain mode (the new worker picks them up untouched).
//   - On completion → an honest echo: "N agents resumed" fires ONLY when the
//                      restart actually drained + re-queued running agents.
//
// Copy is continuity-first and honest: it leads with the drain-and-resume
// path, and notes that work which can't pause in time is interrupted.
// ---------------------------------------------------------------------------

/** Names the running set for the confirm copy: 1 → the agent's name, 2+ → "N agents". */
export function runningSubject(names: string[]): string {
  if (names.length === 1) return names[0] ?? 'An agent';
  return `${names.length} agents`;
}

// ---------------------------------------------------------------------------
// Progress overlay — parameterized for restart + upgrade
// ---------------------------------------------------------------------------

/**
 * Full-screen wait overlay shown while services restart (RestartButton) or an
 * update installs (VersionRow). Portal to body — same containment reason
 * as BusyConfirmModal: the triggers live inside scrolling settings columns
 * (and used to live inside the Server drawer), whose positioned/scroll
 * container would otherwise confine `fixed inset-0` to that column. The
 * upgrade variant stacks at z-[60]; pass `above`.
 */
export function ProgressOverlay({
  title,
  body,
  above = false,
}: {
  title: string;
  body: string;
  above?: boolean;
}) {
  return createPortal(
    <div
      className={[
        'fixed inset-0 flex items-center justify-center scrim p-4',
        above ? 'z-[60]' : 'z-50',
      ].join(' ')}
    >
      <div className="flex max-w-sm flex-col items-center gap-3 rounded-xl bg-surface px-10 py-7 text-center dialog-panel">
        <RefreshCw className="h-6 w-6 animate-spin text-accent" />
        <div className="break-words font-serif text-[18px] font-semibold text-text">{title}</div>
        <div className="font-sans text-[14px] leading-relaxed text-text-muted">{body}</div>
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------
// Busy confirm modal — parameterized for restart + upgrade
// ---------------------------------------------------------------------------

/**
 * Light confirm shown ONLY when agents are mid-task. Continuity-first and
 * honest: it leads with the named running agents and explains that Anima asks
 * them to pause and resumes their work after the restart/update, while noting
 * that work which can't pause in time is interrupted. Calm accent palette
 * (not error-red) to reflect the normal drain path. The upgrade variant adds
 * the target-version line; everything else is shared.
 */
export function BusyConfirmModal({
  kind,
  runningNames,
  target,
  onCancel,
  onConfirm,
}: {
  kind: 'restart' | 'upgrade';
  runningNames: string[];
  target?: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const count = runningNames.length;
  const upgrade = kind === 'upgrade';
  return (
    <ConfirmModal
      open
      title={upgrade ? 'Update & restart now?' : 'Restart now?'}
      confirmLabel={upgrade ? 'Update & restart' : 'Restart now'}
      description={
        <>
          {runningSubject(runningNames)} {count === 1 ? 'is' : 'are'} working. Anima asks them to pause at a safe
          point, then picks their work back up after the {upgrade ? 'update' : 'restart'}. Work that can’t pause in
          time is interrupted.
          {upgrade && target && (
            <span className="mt-2 block">
              Installs <span className="text-text">{target}</span> and restarts.
            </span>
          )}
        </>
      }
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

// ---------------------------------------------------------------------------
// Honest completion echo
// ---------------------------------------------------------------------------

// The lastRestart / operation result persists server-side until the next
// restart, so the echo MUST be freshness-gated on completedAt — otherwise it
// would re-show on every page load until the next restart. The window is wide
// enough to survive the post-restart reload (restart wall-time ~15-20s, then
// the page reloads and refetches) with comfortable margin.
export const RESTART_ECHO_FRESH_MS = 60_000;

/** The three result fields the UI needs to render the honest echo. */
export interface RestartEchoSignal {
  completedAt?: string;
  fallbackToIdle?: boolean;
  interruptedCount?: number;
  mode?: 'idle' | 'drain-active';
  resumedCount?: number;
  status?: 'blocked' | 'succeeded';
}

export type RestartEcho = { kind: 'resumed'; count: number } | { kind: 'restarted' } | null;

/**
 * The locked honesty rule (Nora 1780049911): "N agents resumed" fires ONLY on
 * the genuine drain-and-resume path — drain-active mode, did NOT fall back to
 * idle-wait, and at least one running item was re-queued. On the fallback path
 * (drain timeout → direct restart) may interrupt work that only recovers after
 * boot, so it must show plain "restarted" — never a false resume claim. Returns null once
 * the event ages out of the freshness window (or if there's no completion).
 *
 * Date.now() is called inside the function body so callers don't trigger
 * react-hooks/purity warnings by calling it during render.
 */
export function restartEcho(signal: RestartEchoSignal | undefined): RestartEcho {
  if (!signal?.completedAt) return null;
  if (signal.status === 'blocked') return null;
  const completed = Date.parse(signal.completedAt);
  if (!Number.isFinite(completed) || Date.now() - completed > RESTART_ECHO_FRESH_MS) return null;
  if (
    signal.mode === 'drain-active'
    && !signal.fallbackToIdle
    && (signal.interruptedCount ?? 0) === 0
    && (signal.resumedCount ?? 0) > 0
  ) {
    return { kind: 'resumed', count: signal.resumedCount ?? 0 };
  }
  return { kind: 'restarted' };
}

/** "1 agent resumed" / "3 agents resumed" */
export function resumedText(count: number): string {
  return `${count} agent${count === 1 ? '' : 's'} resumed`;
}

// ---------------------------------------------------------------------------
// App-level echo toast (plain restart)
// ---------------------------------------------------------------------------

const TOAST_DWELL_MS = 6_000;
const TOAST_ACK_KEY = 'restart-echo-ack';

/**
 * Transient confirmation after a plain restart. Mounted once at the app root:
 * it reads server state (serverInfo.lastRestart), not this tab's click, so any
 * tab that loads inside the fresh window shows it on whatever route it is on.
 * The restart's own reload keeps the URL, so the tab that asked lands back on
 * Settings > Server. Shows the honest echo briefly, then acks the event
 * (per-tab) so a manual refresh inside the fresh window doesn't re-pop it. The
 * upgrade echo rides its own version-flip surface (inline in the upgrade row),
 * not this toast.
 */
export function RestartEchoToast() {
  const { data: info } = useQuery({
    queryKey: queryKeys.serverInfo(),
    queryFn: fetchServerInfo,
    staleTime: 60_000,
  });
  const completedAt = info?.lastRestart?.completedAt;
  const echo = useMemo(
    () => restartEcho(info?.lastRestart),
    // completedAt is the only field that changes per restart event.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [completedAt],
  );

  const [visible, setVisible] = useState(false);
  const shownFor = useRef<string | null>(null);

  useEffect(() => {
    if (!echo || !completedAt) return;
    if (shownFor.current === completedAt) return; // already handled this event
    shownFor.current = completedAt;
    // Don't re-pop the same restart on a manual refresh within the fresh window.
    try {
      if (sessionStorage.getItem(TOAST_ACK_KEY) === completedAt) return;
    } catch {
      /* sessionStorage unavailable — fall through and show once */
    }
    setTimeout(() => setVisible(true), 0);
    const remaining = RESTART_ECHO_FRESH_MS - (Date.now() - Date.parse(completedAt));
    const dwell = Math.max(1_500, Math.min(TOAST_DWELL_MS, remaining));
    const timer = setTimeout(() => {
      setVisible(false);
      try {
        sessionStorage.setItem(TOAST_ACK_KEY, completedAt);
      } catch {
        /* ignore */
      }
    }, dwell);
    return () => clearTimeout(timer);
  }, [echo, completedAt]);

  function dismiss() {
    setVisible(false);
    if (completedAt) {
      try {
        sessionStorage.setItem(TOAST_ACK_KEY, completedAt);
      } catch {
        /* ignore */
      }
    }
  }

  if (!visible || !echo) return null;

  const text = echo.kind === 'resumed' ? resumedText(echo.count) : 'Anima restarted';

  return createPortal(
    <div
      className="pointer-events-none fixed bottom-4 left-4 z-[70]"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-auto flex items-center gap-2 rounded-sm border border-border-soft bg-surface px-3.5 py-2.5 shadow-deep"
      >
        <Check aria-hidden className="h-3.5 w-3.5 shrink-0 text-health-ok" />
        <span className="font-serif text-[13px] text-text">{text}</span>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss"
          className="ml-1 flex h-5 w-5 items-center justify-center rounded-sm text-text-muted transition-colors hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          <X aria-hidden className="h-3 w-3" />
        </button>
      </div>
    </div>,
    document.body,
  );
}
