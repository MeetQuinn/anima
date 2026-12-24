import { format } from 'date-fns';
import type { AgentHealthReason, AgentStatusSummary } from '@shared/snapshot';
import { agentHealthDegradedText, agentHealthReasonText } from '@/lib/agent-health';
import { agentWorkState } from '@/lib/agent-work-state';
import { clockHM } from '@/lib/format';
import { agentConnectionDisplay } from '@/lib/platform-connection';

// What the sidebar says about one agent: a dot for how it is doing, and, only when something
// is off, the reason in words under its name, so no one has to guess it from a colour.
export interface SidebarAgentStatus {
  dot: 'background' | 'error' | 'ok' | 'quiet' | 'working';
  note?: SidebarAgentNote;
  /** The whole state in words, for screen readers and the tooltip. */
  label: string;
}

export interface SidebarAgentNote {
  text: string;
  detail: string;
  /** True when a person has to do something; otherwise it sorts itself out. */
  needsYou: boolean;
}

export function sidebarAgentStatus(
  status: AgentStatusSummary | undefined,
  now = Date.now(),
  connectionRevalidatingAt?: number,
): SidebarAgentStatus {
  const health = status?.health;
  const work = agentWorkState(status);
  const connection = agentConnectionDisplay(status, now, connectionRevalidatingAt);
  const connectionNote: SidebarAgentNote | undefined =
    connection && connection.severity !== 'normal'
      ? {
          text: connection.label,
          detail: connection.detail,
          needsYou: connection.severity === 'error',
        }
      : undefined;

  // A limited agent reads as retrying, then as unknown once that goes stale. The time it is
  // back says more than either, and more than "limit reached" alone.
  const limit = limitNote(status, now);

  const restartFailed = health?.state !== 'healthy' && health?.restart?.outcome === 'failed';
  if (health?.state === 'unhealthy' || restartFailed) {
    const reason =
      health?.restart?.outcome === 'failed'
        ? (health.restart.reason ?? health.reason)
        : health?.reason;
    return withNotes('error', 'Needs attention', [
      {
        text: (reason === 'provider_rate_limited' && limit?.text) || failureText(reason),
        detail: agentHealthReasonText(reason),
        needsYou: true,
      },
      connectionNote,
    ]);
  }
  if (health?.state === 'starting') {
    const text = health.reason === 'restart_pending' ? 'Restarting' : 'Starting';
    return withNotes('quiet', text, [connectionNote, { text, detail: text, needsYou: false }]);
  }
  if (health?.state === 'degraded') {
    return withNotes('quiet', 'Retrying', [
      connectionNote,
      limit,
      {
        text: retryText(health.reason),
        detail: agentHealthDegradedText(health.reason),
        needsYou: false,
      },
    ]);
  }
  if (health?.state === 'unknown') {
    const text = 'Health unavailable';
    return withNotes('quiet', text, [
      connectionNote,
      limit,
      { text, detail: text, needsYou: false },
    ]);
  }
  if (!health) return withNotes('quiet', 'Health unavailable', [connectionNote]);

  const tasks = work.backgroundTaskCount;
  if (work.state === 'working') {
    const label = tasks ? `Working · ${tasks} in background` : 'Working';
    return withNotes('working', label, [connectionNote]);
  }
  if (work.state === 'background') {
    const label = tasks ? `${tasks} in background` : 'Running in background';
    return withNotes('background', label, [connectionNote, limit]);
  }
  if (work.state === 'queued') return withNotes('quiet', 'Queued', [connectionNote, limit]);
  return withNotes('ok', 'Idle', [connectionNote]);
}

/** One line under the name: what needs a person first, then the first of the rest. */
function withNotes(
  dot: SidebarAgentStatus['dot'],
  label: string,
  notes: Array<SidebarAgentNote | undefined>,
): SidebarAgentStatus {
  const known = notes.filter((note) => note !== undefined);
  const note = known.find((candidate) => candidate.needsYou) ?? known[0];
  return { dot, label, ...(note ? { note } : {}) };
}

/** Work is only ever put off for a usage limit, and starts again by itself at `notBefore`. */
function limitNote(
  status: AgentStatusSummary | undefined,
  now: number,
): SidebarAgentNote | undefined {
  const next = (status?.deferredWakes ?? [])
    .map((wake) => wake.notBefore)
    .filter((iso) => Date.parse(iso) > now)
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  if (!next) return undefined;
  const at = new Date(next);
  // The row has room for one of the two: the clock says enough within a day, the date after.
  const back = at.getTime() - now < 24 * 60 * 60_000 ? clockHM(next) : format(at, 'MMM d');
  return {
    text: `Limit reached, back ${back}`,
    detail: `This agent hit its provider's usage limit. It carries on by itself at ${format(at, 'HH:mm, MMM d')}.`,
    needsYou: false,
  };
}

// Short enough for a sidebar row. The full sentence is the tooltip, and Activity shows it.
function failureText(reason: AgentHealthReason | undefined): string {
  switch (reason) {
    case 'provider_child_missing':
    case 'provider_child_exited':
    case 'stale_running_item':
      return 'Stopped, needs a restart';
    case 'provider_auth_failed':
      return 'Needs to sign in again';
    case 'provider_quota_exhausted':
      return 'Plan or credits used up';
    case 'provider_rate_limited':
      return 'Limit reached';
    case 'provider_error':
      return 'Last request failed';
    case 'restart_failed':
      return 'Restart failed';
    case 'start_failed':
      return "Couldn't start";
    default:
      return 'Needs attention';
  }
}

function retryText(reason: AgentHealthReason | undefined): string {
  switch (reason) {
    case 'provider_child_missing':
    case 'provider_child_exited':
      return 'Reconnecting';
    case 'provider_rate_limited':
      return 'Limit reached, retrying';
    default:
      return 'Retrying';
  }
}
