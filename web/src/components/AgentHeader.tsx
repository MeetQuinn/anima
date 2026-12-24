import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { parseLocation, AGENT_TABS, DEFAULT_TAB, type AgentTab } from '@/lib/url-state';
import { cn } from '@/lib/utils';
import { agentAvatarUrl, agentDisplayName } from '@/lib/agent-avatar';
import { Avatar } from './ui/avatar';
import { Pressable } from './ui/button';
import AgentActionsMenu from './AgentActionsMenu';
import { StopButton } from './StopButton';
import { useAgentColor, useAgents, useAgentStatuses } from '@/hooks/useAgentDirectory';
import { ZoomMeetingHeader } from '@/views/agents/profile/ZoomRow';

// Order by lived usage (totoday's call): Activity → Channels → Profile → Files
// → Reminders. Keep this array in lockstep with MobileBottomNav's NAV.
const TABS: { id: AgentTab; label: string }[] = [
  { id: 'activity', label: 'Activity' },
  { id: 'channels', label: 'Channels' },
  { id: 'profile', label: 'Profile' },
  { id: 'files', label: 'Files' },
  { id: 'reminders', label: 'Reminders' },
];

export default function AgentHeader() {
  const { data: agents = [] } = useAgents();
  const { data: agentStatuses = [] } = useAgentStatuses({ poll: true });
  const { agentId } = useParams<{ agentId: string }>();
  const color = useAgentColor(agentId);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { tab: parsedTab } = parseLocation(pathname);
  const tab: AgentTab = parsedTab && AGENT_TABS.includes(parsedTab) ? parsedTab : DEFAULT_TAB;
  const setTab = (next: AgentTab) => {
    if (!agentId) return;
    navigate(`/agents/${agentId}/${next}`);
  };
  if (!agentId) return null;

  const agent = agents.find((a) => a.id === agentId);
  if (!agent) return null;

  const displayName = agentDisplayName(agent);
  const working = !!agentStatuses.find((s) => s.agentId === agent.id)?.currentItemId;

  return (
    <header className="bg-surface">
      <div className="hidden h-14 items-center gap-3 border-b border-border-soft px-10 md:flex">
        <Avatar src={agentAvatarUrl(agent)} name={displayName} color={color} size={28} />
        {/* Avatar + name, no role sentence - the header anchors "who am I
            looking at" on every tab, while the role sentence lives on the
            Profile hero (the page that owns identity). Carrying it in both
            places made the header and the hero read as the same card twice. */}
        <span className="type-title truncate text-text">
          {displayName}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {agent.zoom?.enabled === true && <ZoomMeetingHeader agentId={agent.id} agentName={displayName} />}
          {working && <StopButton key={agent.id} agentId={agent.id} />}
          <AgentActionsMenu />
        </div>
      </div>
      <nav className="hidden flex-wrap items-center gap-y-1 border-b border-border-soft px-10 md:flex">
        <div className="-ml-3 flex flex-1 items-center gap-1">
          {TABS.map((t) => {
            const active = tab === t.id;
            return (
              <Pressable
                key={t.id}
                aria-current={active ? 'page' : undefined}
                onClick={() => setTab(t.id)}
                className={cn(
                  '-mb-px border-b-2 px-3 py-2.5 type-label transition-colors',
                  active ? 'border-accent text-text' : 'border-transparent text-text-muted hover:text-text',
                )}
              >
                {t.label}
              </Pressable>
            );
          })}
        </div>
      </nav>
    </header>
  );
}
