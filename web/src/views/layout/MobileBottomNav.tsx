import { MessageSquare, FileText, Hash, Bell, User } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Pressable } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { parseLocation, AGENT_TABS, DEFAULT_TAB, type AgentTab } from '@/lib/url-state';

// Order by lived usage (totoday's call): must stay in lockstep with
// AgentHeader's TABS so desktop and mobile present the same order.
const NAV: { id: AgentTab; label: string; Icon: React.ElementType }[] = [
  { id: 'activity', label: 'Activity', Icon: MessageSquare },
  { id: 'channels', label: 'Channels', Icon: Hash },
  { id: 'profile', label: 'Profile', Icon: User },
  { id: 'files', label: 'Files', Icon: FileText },
  { id: 'reminders', label: 'Reminders', Icon: Bell },
];

/**
 * Fixed bottom nav shown on Screen 2 (agent detail) only:
 * Activity / Channels / Profile / Files / Reminders. Kb is a section on
 * Screen 1 (the nav list), not a bottom tab. Returns null on Screen 1.
 */
export default function MobileBottomNav() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { agentId, tab: parsedTab } = parseLocation(pathname);
  const tab: AgentTab = parsedTab && AGENT_TABS.includes(parsedTab) ? parsedTab : DEFAULT_TAB;
  const setTab = (next: AgentTab) => {
    if (!agentId) return;
    navigate(`/agents/${agentId}/${next}`);
  };
  // Screen 1 — nav list — has no bottom nav.
  if (!agentId) return null;

  return (
    <nav
      className="flex border-t border-border-soft bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
      style={{ position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 40 }}
    >
      {NAV.map((entry) => {
        const active = tab === entry.id;
        return (
          <Pressable
            key={entry.id}
            aria-current={active ? 'page' : undefined}
            onClick={() => setTab(entry.id)}
            className={cn(
              'relative flex flex-1 flex-col items-center gap-0.5 px-1 py-2.5 type-label transition-colors',
              active ? 'text-text' : 'text-text-muted',
            )}
          >
            {active && (
              <span
                aria-hidden
                className="absolute top-0 left-3 right-3 h-0.75 bg-accent"
              />
            )}
            <entry.Icon className="size-5" />
            <span>{entry.label}</span>
          </Pressable>
        );
      })}
    </nav>
  );
}
