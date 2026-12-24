import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { pingHealth, restartServices } from '@/api/system';
import { useAgents, useAgentStatuses } from '@/hooks/useAgentDirectory';
import { agentDisplayName } from '@/lib/agent-avatar';
import { BusyConfirmModal, ProgressOverlay } from './restart-shared';
import { Button } from './ui/button';

type Phase = 'idle' | 'restarting' | 'recovered' | 'failed';

const HEALTH_TIMEOUT_MS = 30_000;
const HEALTH_POLL_INTERVAL_MS = 1_000;

export default function RestartButton() {
  const [phase, setPhase] = useState<Phase>('idle');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const startedAt = useRef<number>(0);
  const { data: agents = [] } = useAgents();
  const { data: agentStatuses = [] } = useAgentStatuses();

  // Drain mode coordinates only the RUNNING agents (mid-item) — queued items
  // are left untouched for the new worker, so they're not blockers and don't
  // belong in the confirm. Re-derived each render until the user clicks, so the
  // decision reflects the most current state (agentStatuses polls every 5s).
  const runningNames = computeRunningAgentNames(agents, agentStatuses);

  function requestRestart() {
    if (phase === 'restarting') return;
    // All idle → nothing to interrupt, just go (no modal). Agents working →
    // confirm with continuity copy naming them.
    if (runningNames.length > 0) {
      setConfirmOpen(true);
    } else {
      void performRestart();
    }
  }

  async function performRestart() {
    setConfirmOpen(false);
    setError(null);
    try {
      await restartServices();
      startedAt.current = Date.now();
      setPhase('restarting');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPhase('failed');
    }
  }

  useEffect(() => {
    if (phase !== 'restarting') return;
    let sawDown = false;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    async function tick() {
      if (Date.now() - startedAt.current > HEALTH_TIMEOUT_MS) {
        setError('Restart timed out after 30s. Check the server logs.');
        setPhase('failed');
        return;
      }
      const ok = await pingHealth();
      if (!ok) {
        sawDown = true;
      } else if (sawDown) {
        // Only treat health as "recovered" once we've observed the
        // web app go down — otherwise we're seeing the pre-restart
        // web app still answering and would skip the actual restart.
        setPhase('recovered');
        window.location.reload();
        return;
      }
      timeoutId = setTimeout(tick, HEALTH_POLL_INTERVAL_MS);
    }

    timeoutId = setTimeout(tick, HEALTH_POLL_INTERVAL_MS);
    return () => {
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [phase]);

  return (
    <>
      <div className="flex flex-col items-end gap-1">
        <Button
          variant="outline"
          onClick={requestRestart}
          disabled={phase === 'restarting'}
          className="h-11 rounded-md px-3 md:h-8"
        >
          <RefreshCw className={`size-3.5 ${phase === 'restarting' ? 'animate-spin' : ''}`} aria-hidden="true" />
          {phase === 'restarting' ? 'Restarting…' : 'Restart'}
        </Button>
        {phase === 'failed' && error && (
          <p role="alert" className="max-w-64 text-right font-sans text-[13px] leading-5 text-health-error">{error}</p>
        )}
      </div>
      {confirmOpen && (
        <BusyConfirmModal
          kind="restart"
          runningNames={runningNames}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={() => void performRestart()}
        />
      )}
      {phase === 'restarting' && (
        <ProgressOverlay
          title="Restarting Anima…"
          body="Working agents are asked to pause, then continue after the restart. The dashboard reloads automatically when Anima is back."
        />
      )}
    </>
  );
}

// "Running" = an agent actively processing an item (has a currentItemId).
// Queued-but-not-running agents are intentionally excluded: drain mode leaves
// queued work for the new worker, so they're not interrupted and shouldn't
// appear in the confirm.
function computeRunningAgentNames(
  agents: { id: string; profile?: { displayName?: string } }[],
  agentStatuses: { agentId: string; currentItemId?: string }[],
): string[] {
  const nameById = new Map(agents.map((a) => [a.id, agentDisplayName(a)]));
  const running: string[] = [];
  for (const status of agentStatuses) {
    if (status.currentItemId) {
      running.push(nameById.get(status.agentId) ?? status.agentId);
    }
  }
  return running;
}
