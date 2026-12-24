import { Avatar } from '@/components/ui/avatar';
import { Pressable } from '@/components/ui/button';
import { agentColor } from '@/lib/avatars';
import { cn } from '@/lib/utils';
import { agentAvatarUrl, agentDisplayName } from '@/lib/agent-avatar';
import { agentHasConnectedTransport } from '@shared/agent-transports';
import type { AgentConfig } from '@shared/agent-config';
import type { AgentStatusSummary } from '@shared/snapshot';
import { sidebarAgentStatus, type SidebarAgentStatus } from './agent-row-status';
import { SpineRow } from './SpineRow';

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
      <span aria-hidden title={title} className="relative flex size-2 shrink-0 items-center justify-center">
        <span className="anima-dot-halo absolute size-2 rounded-full bg-health-warn" />
        <span className="anima-dot-core relative size-2 rounded-full bg-health-warn" />
      </span>
    );
  }
  if (dot === 'background') {
    return (
      <span
        aria-hidden
        title={title}
        className="size-2 shrink-0 rounded-full border-2 border-health-warn bg-transparent"
      />
    );
  }
  return <span aria-hidden title={title} className={`size-2 shrink-0 rounded-full ${DOT[dot]}`} />;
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
  const displayName = agentDisplayName(agent);
  // Connected is transport-level: Slack or Feishu credentials can make an
  // agent reachable. Raw secrets are redacted on the wire, so use the derived
  // connected flags instead of token fields.
  const notConnected = enabled && !agentHasConnectedTransport(agent);
  const reachable = enabled && !notConnected;
  const state = reachable ? sidebarAgentStatus(status, nowMs, connectionRevalidatingAt) : undefined;
  return (
    <SpineRow
      active={active}
      // The accent follows the arrow keys at once; the row opens ~120ms behind them.
      marked={active || focused}
      {...(optionId ? { id: optionId, role: 'option', 'aria-selected': active } : {})}
    >
      <Pressable
        onClick={onClick}
        // Inside the listbox the container owns keyboard focus (single tab
        // stop); rows are reachable by arrows, not Tab. Mouse clicks still work.
        {...(optionId ? { tabIndex: -1 } : {})}
        className={cn(
          'flex min-w-0 flex-1 cursor-pointer items-center gap-2.5',
          touch ? 'min-h-13.5 py-2 pl-6 pr-3' : 'min-h-13 px-3 py-2',
        )}
      >
        <Avatar
          src={agentAvatarUrl(agent)}
          name={displayName}
          color={agentColor(index)}
          ground="spine"
          dim={!reachable}
          className={active ? 'ring-accent/40' : undefined}
        />
        <div className="min-w-0 flex-1">
          <div
            className={cn(
              'truncate type-name',
              active ? 'font-semibold' : 'font-medium',
              reachable ? 'text-text-on-spine' : 'text-text-on-spine-subtle',
            )}
          >
            {displayName}
          </div>
          {/* Whitespace text nodes, invisible in a flex container. Without them the
              accessible name runs its parts together, as in "MiloWorking". */}
          {state && <span className="sr-only"> {state.label}</span>}
          {(notConnected || state?.note) && (
            <div
              className={cn(
                'truncate',
                touch ? 'type-ui' : 'type-meta',
                state?.note?.needsYou ? 'text-health-error-on-spine' : 'text-text-on-spine-muted',
              )}
              title={state?.note?.detail}
            >
              {' '}
              {state?.note?.text ?? 'Not connected'}
            </div>
          )}
        </div>
        {!enabled && (
          <span className="shrink-0 type-meta text-text-on-spine-subtle" title="Disabled">
            {' '}
            Off
          </span>
        )}
        {state && <StatusDot dot={state.dot} title={state.label} />}
      </Pressable>
    </SpineRow>
  );
}
