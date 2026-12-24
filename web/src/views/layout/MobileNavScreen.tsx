import { useConnectionNow, useConnectionRevalidation } from '@/hooks/useConnectionNow';
import { useEffect, useRef, useState } from 'react';
import { GripVertical, Settings } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { DndContext, closestCenter } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Pressable } from '@/components/ui/button';
import { queryClient } from '@/query-client';
import { queryKeys } from '@/lib/query-keys';
import { useAgentStatuses } from '@/hooks/useAgentDirectory';
import { useSidebarOrder } from '@/hooks/useSidebarOrder';
import { useCurrentTeam, useTeams } from '@/hooks/useTeams';
import { buildSettingsPath, rememberReturnTo } from '@/views/settings/pages';
import { AddKbModal } from './sidebar/KbModals';
import { AgentCreateModal } from './AgentCreateModalLazy';
import { AgentRow } from './sidebar/AgentRow';
import { KbRow, isKbActive } from './sidebar/KbRow';
import { SidebarSection } from './sidebar/SidebarSection';
import { TeamSwitcher } from './sidebar/TeamSwitcher';
import { CreateTeamModal, EditTeamModal } from './sidebar/TeamModals';
import type { TeamConfig } from '@/api/teams';

const MOBILE_SCROLL_KEY = 'mobile-nav-scroll';

// ---------------------------------------------------------------------------
// MobileSortableItem — drag wrapper for mobile rows.
// Grip icon is always visible at low opacity (no hover on touch surfaces).
// ---------------------------------------------------------------------------
function MobileSortableItem({ id, children }: { id: string; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition: transition ?? undefined }}
      {...attributes}
      {...listeners}
      className={['group/drag relative select-none', isDragging ? 'z-50 opacity-40' : ''].join(' ')}
    >
      <GripVertical
        aria-hidden
        className="pointer-events-none absolute left-1.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-on-spine-subtle opacity-35"
      />
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// MobileNavScreen — Screen 1 of the mobile layout.
//
// The desktop sidebar rendered as a full page: same dark spine, same rows.
// KB entries first, then all agents, both respecting the saved sidebar order
// and supporting drag-to-reorder. Rows are the shared sidebar components
// (AgentRow / KbRow) in their `touch` size, so desktop restyles carry over
// here for free. Scroll position is preserved in sessionStorage.
// ---------------------------------------------------------------------------
export default function MobileNavScreen({
  onSelectAgent,
  lastSelectedId,
}: {
  onSelectAgent: (id: string) => void;
  lastSelectedId?: string | null;
}) {
  const now = useConnectionNow();
  const teams = useTeams();
  const { currentTeamId, setCurrentTeamId } = useCurrentTeam(teams);
  const { orderedAgents, orderedKbs, agentIndexMap, sensors, reorderAgents, reorderKbs } =
    useSidebarOrder(currentTeamId);
  const location = useLocation();
  const navigate = useNavigate();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showAddAgentModal, setShowAddAgentModal] = useState(false);
  const [showAddKbModal, setShowAddKbModal] = useState(false);
  const [showCreateTeamModal, setShowCreateTeamModal] = useState(false);
  const [editTeam, setEditTeam] = useState<TeamConfig | null>(null);
  // Settings is a full-screen two-level surface at /settings; Back there
  // returns here (path + query so `?team=` survives). An available update is
  // announced on the settings list itself (Server row pill), not by a dot here.
  const openSettings = () => {
    const from = `${location.pathname}${location.search}`;
    navigate(buildSettingsPath(), { state: rememberReturnTo(from) });
  };
  // Restore scroll position when returning from detail screen.
  useEffect(() => {
    const saved = sessionStorage.getItem(MOBILE_SCROLL_KEY);
    if (saved && scrollRef.current) {
      scrollRef.current.scrollTop = Number(saved);
    }
  }, []);

  const handleSelectAgent = (id: string) => {
    if (scrollRef.current) {
      sessionStorage.setItem(MOBILE_SCROLL_KEY, String(scrollRef.current.scrollTop));
    }
    onSelectAgent(id);
  };

  const handleSelectKb = (id: string) => {
    if (scrollRef.current) {
      sessionStorage.setItem(MOBILE_SCROLL_KEY, String(scrollRef.current.scrollTop));
    }
    navigate(`/kb/${id}`);
  };

  const statusQuery = useAgentStatuses({ poll: true });
  const { data: statuses = [] } = statusQuery;
  const connectionRevalidatingAt = useConnectionRevalidation(statusQuery);
  const statusByAgentId = new Map(statuses.map((status) => [status.agentId, status]));

  return (
    // `spine-shelf` remaps the spine tokens to the sunken-paper palette (see
    // index.css): full-screen dark spine read as a page of chrome on mobile.
    <div className="spine-shelf flex h-dvh flex-col bg-page md:hidden">
      {/* Below the status bar of a phone with a notch. */}
      <header className="sticky top-0 z-10 shrink-0 bg-page pt-[env(safe-area-inset-top)]">
        <TeamSwitcher
          touch
          teams={teams}
          currentTeamId={currentTeamId}
          onSelectTeam={setCurrentTeamId}
          onNewTeam={() => setShowCreateTeamModal(true)}
          onEditTeam={setEditTeam}
        />
      </header>

      {/* Scrollable nav list */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3">
        <SidebarSection
          title="Knowledge bases"
          addLabel="Add knowledge base"
          onAdd={() => setShowAddKbModal(true)}
          empty={orderedKbs.length === 0}
        >
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={reorderKbs}>
            <SortableContext items={orderedKbs.map((kb) => kb.id)} strategy={verticalListSortingStrategy}>
              <div className="space-y-0.5">
                {orderedKbs.map((kb) => (
                  <MobileSortableItem key={kb.id} id={kb.id}>
                    <KbRow
                      kb={kb}
                      active={isKbActive(location.pathname, kb.id)}
                      onClick={() => handleSelectKb(kb.id)}
                      touch
                    />
                  </MobileSortableItem>
                ))}
              </div>
            </SortableContext>
          </DndContext>
        </SidebarSection>

        <SidebarSection
          title="Agents"
          addLabel="Add agent"
          onAdd={() => setShowAddAgentModal(true)}
          empty={orderedAgents.length === 0}
        >
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={reorderAgents}>
            <SortableContext items={orderedAgents.map((a) => a.id)} strategy={verticalListSortingStrategy}>
              <div className="space-y-0.5">
                {orderedAgents.map((agent) => {
                  const status = statusByAgentId.get(agent.id);
                  return (
                    <MobileSortableItem key={agent.id} id={agent.id}>
                      <AgentRow
                        nowMs={now.getTime()}
                        connectionRevalidatingAt={connectionRevalidatingAt}
                        agent={agent}
                        index={agentIndexMap.get(agent.id) ?? 0}
                        active={agent.id === lastSelectedId}
                        enabled={agent.enabled !== false}
                        {...(status ? { status } : {})}
                        onClick={() => handleSelectAgent(agent.id)}
                        touch
                      />
                    </MobileSortableItem>
                  );
                })}
              </div>
            </SortableContext>
          </DndContext>
        </SidebarSection>
      </div>

      {/* Settings — pinned footer. */}
      <div
        className="flex shrink-0 border-t border-spine-border px-2 pt-1"
        style={{ paddingBottom: 'calc(env(safe-area-inset-bottom) + 0.25rem)' }}
      >
        <Pressable
          onClick={openSettings}
          className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-md px-2.5 type-label text-text-on-spine-muted transition-colors hover:bg-spine-elevated hover:text-text-on-spine"
        >
          <Settings className="size-3.5" aria-hidden="true" />
          Settings
        </Pressable>
      </div>

      {showAddAgentModal && (
        <AgentCreateModal
          onClose={() => setShowAddAgentModal(false)}
          teams={teams}
          defaultTeamId={currentTeamId}
        />
      )}
      {showAddKbModal && (
        <AddKbModal
          teamId={currentTeamId}
          onClose={() => setShowAddKbModal(false)}
          onAdded={() => {
            setShowAddKbModal(false);
            queryClient.invalidateQueries({ queryKey: queryKeys.kbs() });
          }}
        />
      )}

      {showCreateTeamModal && (
        <CreateTeamModal
          onClose={() => setShowCreateTeamModal(false)}
          // Switch the mobile list to the freshly created team (mirrors desktop).
          onCreated={(team) => setCurrentTeamId(team.id)}
        />
      )}
      {editTeam && (
        <EditTeamModal
          team={editTeam}
          onClose={() => setEditTeam(null)}
          // Editing is navigation-neutral: renaming refreshes the label via query
          // invalidation; it never yanks you into another team. Just close.
          onSaved={() => setEditTeam(null)}
        />
      )}
    </div>
  );
}
