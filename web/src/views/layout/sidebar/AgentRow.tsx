import { agentColor, initialOf } from '@/lib/avatars';
import { agentAvatarUrl, agentDisplayName } from '@/lib/agent-avatar';
import { agentHasConnectedTransport } from '@shared/agent-transports';
import type { AgentConfig } from '@shared/agent-config';
import type { AgentStatusSummary } from '@shared/snapshot';
import { sidebarAgentStatus, type SidebarAgentStatus } from './agent-row-status';

// ---------------------------------------------------------------------------
// Agent row — name + status only; actions live on the Profile detail pane.
// ---------------------------------------------------------------------------

const DOT = {
  error: 'bg-health-error-on-spine',
  ok: 'bg-health-ok',
  quiet: 'bg-health-idle',
};

// Color says how the agent is doing; shape tells work apart when motion is reduced. Only a
// healthy agent at work breathes, and work it left running in the background is an open
// ring, so motion never reads as "alive" on one that has stopped. Shared with the collapsed
// rail in Sidebar.tsx.
export function StatusDot({ dot, title }: { dot: SidebarAgentStatus['dot']; title: string }) {
  if (dot === 'working') {
    return (
      <span aria-hidden title={title} className="relative flex h-2 w-2 shrink-0 items-center justify-center">
        <span className="anima-dot-halo absolute h-2 w-2 rounded-full bg-health-warn" />
        <span className="anima-dot-core relative h-2 w-2 rounded-full bg-health-warn" />
      </span>
    );
  }
  if (dot === 'background') {
    return (
      <span
        aria-hidden
        title={title}
        className="h-2 w-2 shrink-0 rounded-full border-[1.5px] border-health-warn bg-transparent"
      />
    );
  }
  return <span aria-hidden title={title} className={`h-2 w-2 shrink-0 rounded-full ${DOT[dot]}`} />;
}

export function AgentRow({
  agent,
  index,
  active,
  enabled,
  status,
  onClick,
  optionId,
  focused = false,
  touch = false,
  nowMs,
  connectionRevalidatingAt,
}: {
  agent: AgentConfig;
  index: number;
  active: boolean;
  enabled: boolean;
  status?: AgentStatusSummary;
  onClick: () => void;
  // When rendered inside the keyboard-navigable listbox, the row becomes an
  // ARIA option and `focused` reflects the keyboard cursor. Omitted elsewhere.
  optionId?: string;
  focused?: boolean;
  // Touch surfaces (MobileNavScreen) get taller rows, slightly larger type, and
  // left padding that clears the always-visible drag grip.
  touch?: boolean;
  nowMs?: number;
  connectionRevalidatingAt?: number;
}) {
  const color = agentColor(index);
  const displayName = agentDisplayName(agent);
  const avatarUrl = agentAvatarUrl(agent);
  const initial = initialOf(displayName);
  // Connected is transport-level: Slack or Feishu credentials can make an
  // agent reachable. Raw secrets are redacted on the wire, so use the derived
  // connected flags instead of token fields.
  const notConnected = enabled && !agentHasConnectedTransport(agent);
  const reachable = enabled && !notConnected;
  const state = reachable ? sidebarAgentStatus(status, nowMs, connectionRevalidatingAt) : undefined;
  // Active row: the avatar picks up a faint accent ring (in addition to the
  // rounded-cap accent bar) so selection reads without shouting.
  const avatarRing = active ? 'ring-accent/40' : 'ring-avatar-ring-spine';
  return (
    <div
      {...(optionId ? { id: optionId, role: 'option', 'aria-selected': active } : {})}
      className={[
        'group relative flex w-full items-center rounded-sm transition-colors',
        // Active: solid elevated bg; hover: much lighter so selected is unambiguous
        active ? 'bg-spine-elevated' : 'hover:bg-spine-elevated/30',
      ].join(' ')}
    >
      {(active || focused) && (
        // Left accent bar marks both the committed selection and the keyboard
        // cursor. Showing it for `focused` gives instant feedback as you arrow
        // (the active bg/bar commit lags ~120ms behind the cursor), replacing
        // the full inset ring that read as too loud on the dark spine.
        <span aria-hidden className="absolute left-0 top-2 bottom-2 w-0.5 rounded-full bg-accent" />
      )}
      <button
        onClick={onClick}
        // Inside the listbox the container owns keyboard focus (single tab
        // stop); rows are reachable by arrows, not Tab. Mouse clicks still work.
        {...(optionId ? { tabIndex: -1 } : {})}
        className={[
          'flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left focus-visible:outline-none',
          touch ? 'min-h-[54px] py-2 pl-6 pr-3' : 'min-h-[52px] px-3 py-2',
          // Inside the listbox the keyboard cursor ring (driven by `focused` on
          // the row container) is the single highlight; the button must not add
          // its own focus-visible ring, which would otherwise linger on a
          // click-focused row after arrow nav moves the active agent away.
          optionId ? '' : 'focus-visible:ring-1 focus-visible:ring-accent focus-visible:ring-inset',
        ].join(' ')}
      >
        {avatarUrl ? (
          <img
            src={avatarUrl}
            alt=""
            className={[
              'h-8 w-8 shrink-0 rounded-lg object-cover ring-1',
              avatarRing,
              reachable ? '' : 'opacity-40 grayscale',
            ].join(' ')}
          />
        ) : (
          <span
            // Decorative, like the <img alt=""> branch: the row's accessible
            // name is the display name plus the sr-only status, never the initial.
            aria-hidden
            className={[
              'font-sans flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[11px] font-bold text-white ring-1',
              avatarRing,
              reachable ? '' : 'opacity-40',
            ].join(' ')}
            style={{ background: color }}
          >
            {initial}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div
            className={[
              'truncate font-serif leading-tight',
              touch ? 'text-[15px]' : 'text-[14px]',
              active ? 'font-semibold' : 'font-medium',
              reachable ? 'text-text-on-spine' : 'text-text-on-spine-subtle',
            ].join(' ')}
          >
            {displayName}
          </div>
          {/* Whitespace text nodes, invisible in a flex container. Without them the
              accessible name runs its parts together, as in "MiloWorking". */}
          {state && <span className="sr-only"> {state.label}</span>}
          {(notConnected || state?.note) && (
            <div
              className={[
                'truncate font-sans leading-snug',
                touch ? 'text-[12px]' : 'text-[11px]',
                state?.note?.needsYou ? 'text-health-error-on-spine' : 'text-text-on-spine-muted',
              ].join(' ')}
              title={state?.note?.detail}
            >
              {' '}
              {state?.note?.text ?? 'Not connected'}
            </div>
          )}
        </div>
        {!enabled && (
          <span className="shrink-0 font-sans text-[11px] text-text-on-spine-subtle" title="Disabled">
            {' '}
            Off
          </span>
        )}
        {state && <StatusDot dot={state.dot} title={state.label} />}
      </button>
    </div>
  );
}
