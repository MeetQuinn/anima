import { ChevronLeft } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { parseLocation } from '@/lib/url-state';
import { agentAvatarUrl } from '@/lib/agent-avatar';
import AgentActionsMenu from '@/components/AgentActionsMenu';
import { StopButton } from '@/components/StopButton';
import { Avatar } from '@/components/ui/avatar';
import { IconButton } from '@/components/ui/button';
import { Tag } from '@/components/ui/tag';
import { useAgentColor, useAgents, useAgentStatuses } from '@/hooks/useAgentDirectory';
import { agentHasConnectedTransport } from '@shared/agent-transports';

/**
 * Fixed top bar shown on Screen 2 (agent detail) on mobile only.
 * Shows: back arrow → Screen 1, agent avatar + name, stop button, ⋯ menu.
 * Returns null when there is no selected agent (Screen 1 has its own header).
 *
 * Restart is intentionally omitted here — it is a global service action, not
 * per-agent. It lives on Settings > Server (/settings/server). The sidebar footer
 * opens it directly on desktop; on mobile the Screen 1 footer opens the Settings
 * list, one tap away.
 */
export default function MobileTopBar() {
  const { data: agents = [] } = useAgents();
  const { data: agentStatuses = [] } = useAgentStatuses({ poll: true });
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { agentId } = parseLocation(pathname);
  const color = useAgentColor(agentId ?? undefined);
  const setAgentId = (id: string | null) => navigate(id ? `/agents/${id}/activity` : '/');

  // Screen 1 (no agent selected) uses its own header — hide this bar entirely.
  if (!agentId) return null;

  const agent = agents.find((a) => a.id === agentId);
  const working = !!agentStatuses.find((s) => s.agentId === agentId)?.currentItemId;
  const displayName = agent?.profile?.displayName?.trim() || agentId;
  const enabled = agent?.enabled !== false;
  const connected = agent ? agentHasConnectedTransport(agent) : false;

  return (
    // pt-[env(safe-area-inset-top)] keeps the bar below the status bar in
    // standalone/notched contexts; bg on this wrapper paints the notch area.
    <div
      className="relative bg-surface pt-[env(safe-area-inset-top)] md:hidden"
      style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 40 }}
    >
      <div className="flex h-14 items-center gap-1.5 border-b border-border-soft bg-surface px-2">
        <IconButton icon={ChevronLeft} label="Back to agent list" onClick={() => setAgentId(null)} />
        <Avatar
          src={agentAvatarUrl(agent)}
          name={displayName}
          color={color}
          size={24}
          dim={!connected}
        />
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="type-name truncate font-semibold text-text">
            {displayName}
          </span>
          {enabled && !connected && <Tag tone="warn">Not connected</Tag>}
          {!enabled && <Tag>Off</Tag>}
        </div>

        {working && <StopButton key={agentId} agentId={agentId} />}
        <AgentActionsMenu />
      </div>
    </div>
  );
}
