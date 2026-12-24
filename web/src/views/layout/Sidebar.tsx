import { useConnectionNow, useConnectionRevalidation } from '@/hooks/useConnectionNow';
import { useState } from 'react';
import { ChevronLeft, Settings } from 'lucide-react';
import {
  DndContext,
  closestCenter,
} from '@dnd-kit/core';
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { parseLocation } from '@/lib/url-state';
import { useLocation, useNavigate } from 'react-router-dom';
import AnimaIcon from '@/components/AnimaIcon';
import { Avatar } from '@/components/ui/avatar';
import { IconButton, Pressable } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { removeKb, renameKb } from '@/api/kb';
import { queryClient } from '@/query-client';
import { queryKeys } from '@/lib/query-keys';
import { useAgentStatuses } from '@/hooks/useAgentDirectory';
import { useSidebarOrder } from '@/hooks/useSidebarOrder';
import { useCurrentTeam, useTeams, TEAM_PARAM } from '@/hooks/useTeams';
import type { TeamConfig } from '@/api/teams';
import { TeamSwitcher } from './sidebar/TeamSwitcher';
import { CreateTeamModal, EditTeamModal } from './sidebar/TeamModals';
import { buildSettingsPath, rememberReturnTo } from '@/views/settings/pages';
import { agentColor, initialOf } from '@/lib/avatars';
import { agentAvatarUrl, agentDisplayName } from '@/lib/agent-avatar';
import { agentHasConnectedTransport } from '@shared/agent-transports';
import { AgentRow, StatusDot } from './sidebar/AgentRow';
import { sidebarAgentStatus } from './sidebar/agent-row-status';
import { KbRow, isKbActive } from './sidebar/KbRow';
import { SidebarSection } from './sidebar/SidebarSection';
import { agentOptionId, useSidebarAgentKeyboardNav } from './sidebar/useSidebarAgentKeyboardNav';
import { AgentCreateModal } from './AgentCreateModalLazy';
import { AddKbModal, ConfirmDeleteModal, RenameKbModal } from './sidebar/KbModals';
import type { KbView } from '@shared/kb';
import type { AgentConfig } from '@shared/agent-config';
import { errorText } from '@/lib/error-text';

// ---------------------------------------------------------------------------
// SortableItem — thin wrapper that adds drag affordance to any sidebar row.
// Listeners are applied to the whole wrapper so clicks still propagate to
// children normally (PointerSensor distance:4 constraint allows click-through).
// ---------------------------------------------------------------------------
function SortableItem({
  id,
  children,
  presentation = false,
}: {
  id: string;
  children: React.ReactNode;
  // When the wrapper lives inside an ARIA listbox (the agent list), suppress
  // dnd-kit's accessibility attributes. Those default to role="button" +
  // tabIndex=0 (+ aria-*), which would add a tab stop and insert a focusable
  // wrapper between the listbox and its role="option" rows, breaking the
  // single-tab-stop aria-activedescendant model. We're PointerSensor-only, so
  // these attributes are non-functional anyway (they exist for keyboard drag).
  // setNodeRef/listeners/transform are kept, so pointer reorder is unaffected.
  presentation?: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
  });
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition: transition ?? undefined,
      }}
      {...(presentation ? { role: 'presentation' as const } : attributes)}
      {...listeners}
      className={[
        'group/drag relative select-none',
        isDragging ? 'z-50 opacity-40' : '',
      ].join(' ')}
    >
      {/* No visible drag affordance on desktop: the whole row is draggable via
          the wrapper's pointer listeners, so the grip icon was redundant chrome
          next to the avatar. (Mobile keeps its always-on grip in
          MobileNavScreen, where there's no hover to reveal an affordance.) */}
      {children}
    </div>
  );
}

/** A face or an initial of the folded sidebar. */
function RailTile({ active, className, children, ...props }: React.ComponentProps<'button'> & { active: boolean }) {
  return (
    <div className="relative flex w-full justify-center">
      {active && <span aria-hidden className="absolute inset-y-2 left-0 w-0.5 bg-accent" />}
      <Pressable
        className={cn(
          'relative flex size-11 items-center justify-center rounded-md transition-colors hover:bg-spine-elevated',
          active && 'bg-spine-elevated',
          className,
        )}
        {...props}
      >
        {children}
      </Pressable>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------
export default function Sidebar({
  collapsed,
  onToggle,
}: {
  collapsed: boolean;
  onToggle: () => void;
}) {
  const statusQuery = useAgentStatuses({ poll: true });
  const { data: statuses = [] } = statusQuery;
  const connectionRevalidatingAt = useConnectionRevalidation(statusQuery);
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const { agentId } = parseLocation(pathname);
  const setAgentId = (id: string | null) => navigate(id ? `/agents/${id}` : '/');
  const statusByAgentId = new Map(statuses.map((status) => [status.agentId, status]));

  const now = useConnectionNow();
  const teams = useTeams();
  const { currentTeamId, setCurrentTeamId } = useCurrentTeam(teams);
  const {
    orderedAgents,
    orderedKbs,
    agentIndexMap,
    sensors,
    reorderAgents,
    reorderKbs,
  } = useSidebarOrder(currentTeamId);
  // The sidebar shows only the current team, so arrow-key nav follows that flat list.
  const visibleAgentIds = orderedAgents.map((a) => a.id);
  // Arrow up/down to move through agents (selection follows focus, debounced
  // commit). Expanded list only; the collapsed icon rail stays click-only.
  const agentKeyboardNav = useSidebarAgentKeyboardNav({
    agentIds: visibleAgentIds,
    activeAgentId: agentId,
    onCommit: setAgentId,
  });
  // Knowledge Base add modal
  const [showAddModal, setShowAddModal] = useState(false);

  // Agent CRUD state
  const [showAddAgentModal, setShowAddAgentModal] = useState(false);

  // New-team modal (opened from the TeamSwitcher)
  const [showCreateTeamModal, setShowCreateTeamModal] = useState(false);
  // Edit-team modal (opened from a team row's pencil in the TeamSwitcher)
  const [editTeam, setEditTeam] = useState<TeamConfig | null>(null);

  // Delete modal
  const [deleteTarget, setDeleteTarget] = useState<KbView | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  // Rename modal
  const [renameTarget, setRenameTarget] = useState<KbView | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  // Settings is a full-screen surface at /settings/:page; Back there returns
  // to where the user is now (path + query, so `?team=` survives the trip).
  // No resting dots here: an available update is announced on the settings
  // list itself, not on the way in.
  const openSettings = () => {
    const from = `${pathname}${search}`;
    navigate(buildSettingsPath(), { state: rememberReturnTo(from) });
  };

  async function executeRemove(id: string) {
    setDeleteBusy(true);
    setDeleteTarget(null);
    try {
      const updated = await removeKb(id);
      queryClient.invalidateQueries({ queryKey: queryKeys.kbs() });
      if (isKbActive(pathname, id)) {
        navigate(updated.length > 0 ? `/kb/${updated[0].id}` : '/');
      }
    } catch {
      // silent — row stays, user can retry
    } finally {
      setDeleteBusy(false);
    }
  }

  async function executeRename(id: string, newLabel: string) {
    setRenameBusy(true);
    setRenameError(null);
    try {
      await renameKb(id, newLabel);
      queryClient.invalidateQueries({ queryKey: queryKeys.kbs() });
      setRenameTarget(null);
    } catch (err) {
      setRenameError(errorText(err, 'Couldn’t rename it.'));
    } finally {
      setRenameBusy(false);
    }
  }

  const renderCollapsedAgent = (agent: AgentConfig) => {
    const active = agentId === agent.id;
    const enabled = agent.enabled !== false;
    const notConnected = enabled && !agentHasConnectedTransport(agent);
    const displayName = agentDisplayName(agent);
    const state =
      enabled && !notConnected
        ? sidebarAgentStatus(statusByAgentId.get(agent.id), now.getTime(), connectionRevalidatingAt)
        : undefined;
    const note = state?.note;
    return (
      <RailTile
        key={agent.id}
        active={active}
        onClick={() => setAgentId(agent.id)}
        title={note ? `${displayName}: ${note.detail}` : displayName}
        aria-label={[displayName, state?.label, note?.text].filter(Boolean).join(', ')}
      >
          <Avatar
            src={agentAvatarUrl(agent)}
            name={displayName}
            color={agentColor(agentIndexMap.get(agent.id) ?? 0)}
            size={36}
            ground="spine"
            dim={!enabled || notConnected}
          />
          {/* No room for words here: what the expanded row says under the name becomes a
              "!" with a tooltip, and it stands in for the dot unless the agent is at work. */}
          {note && (
            <span
              aria-hidden
              className={cn(
                'absolute -right-0.5 -top-0.5 flex size-3.5 items-center justify-center rounded-full border border-page type-meta font-semibold text-page',
                note.needsYou ? 'bg-health-error-on-spine' : 'bg-text-on-spine-muted',
              )}
            >
              !
            </span>
          )}
          {state && (!note || state.dot === 'working' || state.dot === 'background') && (
            <span className="absolute bottom-0 right-0 flex size-3 items-center justify-center rounded-full bg-page">
              <StatusDot dot={state.dot} title={state.label} />
            </span>
          )}
      </RailTile>
    );
  };

  const renderAgentRow = (agent: AgentConfig) => {
    const status = statusByAgentId.get(agent.id);
    return (
      <SortableItem key={agent.id} id={agent.id} presentation>
        <AgentRow
          nowMs={now.getTime()}
          connectionRevalidatingAt={connectionRevalidatingAt}
          agent={agent}
          index={agentIndexMap.get(agent.id) ?? 0}
          active={agentId === agent.id}
          enabled={agent.enabled !== false}
          {...(status ? { status } : {})}
          onClick={() => setAgentId(agent.id)}
          optionId={agentOptionId(agent.id)}
          focused={agentKeyboardNav.isOptionFocused(agent.id)}
        />
      </SortableItem>
    );
  };

  return (
    <>
      <aside
        className={[
          'group/aside relative hidden md:flex h-dvh shrink-0 flex-col overflow-hidden border-r border-spine-border bg-page',
          'transition-[width] duration-200 ease-out',
          collapsed ? 'w-17' : 'w-64',
        ].join(' ')}
      >

        {/* ── COLLAPSED RAIL ──────────────────────────────────────────────── */}
        <div
          aria-hidden={!collapsed}
          className={[
            'absolute inset-0 flex flex-col transition-opacity duration-150 ease-out',
            collapsed ? 'opacity-100' : 'opacity-0 pointer-events-none',
          ].join(' ')}
        >
          {/* Header — Anima icon is the expand button */}
          <Pressable
            onClick={onToggle}
            title="Expand sidebar"
            className="flex h-14 w-full shrink-0 items-center justify-center border-b border-spine-border transition-colors hover:bg-spine-elevated"
          >
            <AnimaIcon className="size-4 text-accent" />
          </Pressable>

          {/* Scrollable nav items */}
          <div className="flex flex-1 flex-col items-center overflow-y-auto py-2 gap-2">
            {/* KB — initials on a plain tile, so the faces below stand out (ordered) */}
            {orderedKbs.map((kb) => (
              <RailTile
                key={kb.id}
                active={isKbActive(pathname, kb.id)}
                onClick={() => navigate(`/kb/${kb.id}`)}
                title={kb.label}
              >
                <span className="flex size-9 items-center justify-center rounded-md type-name font-medium text-text-on-spine-muted ring-1 ring-avatar-ring-spine">
                  {initialOf(kb.label)}
                </span>
              </RailTile>
            ))}

            {/* Divider between KB and agents when both present */}
            {orderedKbs.length > 0 && orderedAgents.length > 0 && (
              <div className="w-full shrink-0 border-t border-spine-border my-1" />
            )}

            {/* Agent avatars with status dots — the current team's agents, flat. */}
            {orderedAgents.map(renderCollapsedAgent)}
          </div>

          {/* Footer — Settings. */}
          <div className="shrink-0 border-t border-spine-border py-1.5 flex flex-col items-center gap-1">
            <IconButton icon={Settings} label="Settings" size="sm" ground="spine" onClick={openSettings} />
          </div>
        </div>

        {/* Collapse chevron — floats over the expanded content. Rests hidden so
            the header reads clean (its own caret is the only chevron at rest);
            reveals on sidebar hover, and on keyboard focus so it stays reachable. */}
        {!collapsed && (
          <IconButton
            icon={ChevronLeft}
            label="Collapse sidebar"
            size="sm"
            ground="spine"
            onClick={onToggle}
            className="absolute right-3 top-3.5 z-10 opacity-0 transition focus-visible:opacity-100 group-hover/aside:opacity-100"
          />
        )}

        {/* ── EXPANDED CONTENT ────────────────────────────────────────────── */}
        <div
          aria-hidden={collapsed}
          className={[
            'flex h-full w-64 shrink-0 flex-col transition-opacity duration-150 ease-out',
            collapsed ? 'pointer-events-none opacity-0' : 'opacity-100',
          ].join(' ')}
        >
          <TeamSwitcher
            teams={teams}
            currentTeamId={currentTeamId}
            onSelectTeam={(id) => {
              if (id === currentTeamId) return;
              setCurrentTeamId(id);
              // Clear the main panel so it follows the new team: drop the open
              // agent (or KB) back to `/` while KEEPING ?team= in the same hop
              // (matching the fresh-load shape). AgentReconciler then lands on the
              // new team's first agent, or stays blank if the team is empty.
              // Preserving the param here avoids a drop + re-sync race with the
              // reconciler that would otherwise strand the URL at `/`.
              navigate(`/?${TEAM_PARAM}=${encodeURIComponent(id)}`);
            }}
            onNewTeam={() => setShowCreateTeamModal(true)}
            onEditTeam={(team) => setEditTeam(team)}
          />

          <div className="flex-1 overflow-y-auto p-3">
            <SidebarSection
              title="Knowledge bases"
              addLabel="Add knowledge base"
              onAdd={() => setShowAddModal(true)}
              empty={orderedKbs.length === 0}
            >
              <div className="space-y-0.5">
                <DndContext
                  sensors={sensors}
                  collisionDetection={closestCenter}
                  onDragEnd={reorderKbs}
                >
                  <SortableContext
                    items={orderedKbs.map((kb) => kb.id)}
                    strategy={verticalListSortingStrategy}
                  >
                    {orderedKbs.map((kb) => (
                      <SortableItem key={kb.id} id={kb.id}>
                        <KbRow
                          kb={kb}
                          active={isKbActive(pathname, kb.id)}
                          onClick={() => navigate(`/kb/${kb.id}`)}
                          onRename={() => setRenameTarget(kb)}
                          onRemove={() => setDeleteTarget(kb)}
                        />
                      </SortableItem>
                    ))}
                  </SortableContext>
                </DndContext>
              </div>
            </SidebarSection>

            <SidebarSection
              title="Agents"
              addLabel="Add agent"
              onAdd={() => setShowAddAgentModal(true)}
              empty={orderedAgents.length === 0}
            >
            <div
              className="rounded-md"
              aria-label="Agents"
              {...agentKeyboardNav.listboxProps}
            >
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={reorderAgents}
              >
                {/* Flat list of the current team's agents. Switching teams in the
                    TeamSwitcher swaps which team's agents (and KBs) are shown. */}
                <div className="space-y-0.5">
                  <SortableContext
                    items={orderedAgents.map((a) => a.id)}
                    strategy={verticalListSortingStrategy}
                  >
                    {orderedAgents.map(renderAgentRow)}
                  </SortableContext>
                </div>
              </DndContext>
            </div>
            </SidebarSection>
          </div>

          {/* Footer: Settings (server, providers, token usage, policies). */}
          <div className="border-t border-spine-border p-2">
            <Pressable
              onClick={openSettings}
              className="flex h-9 w-full cursor-pointer items-center gap-2 rounded-md px-2.5 type-label text-text-on-spine-muted transition-colors hover:bg-spine-elevated hover:text-text-on-spine"
            >
              <Settings className="size-3.5" aria-hidden="true" />
              Settings
            </Pressable>
          </div>
        </div>
      </aside>

      {/* Portals — rendered outside aside so they're never clipped by overflow:hidden */}

      {showAddModal && (
        <AddKbModal
          teamId={currentTeamId}
          onClose={() => setShowAddModal(false)}
          onAdded={(newId) => {
            queryClient.invalidateQueries({ queryKey: queryKeys.kbs() });
            navigate(`/kb/${newId}`);
          }}
        />
      )}

      {renameTarget !== null && (
        <RenameKbModal
          kb={renameTarget}
          busy={renameBusy}
          error={renameError}
          onConfirm={(newLabel) => void executeRename(renameTarget.id, newLabel)}
          onCancel={() => {
            setRenameTarget(null);
            setRenameError(null);
          }}
        />
      )}

      {deleteTarget !== null && (
        <ConfirmDeleteModal
          kb={deleteTarget}
          busy={deleteBusy}
          onConfirm={() => void executeRemove(deleteTarget.id)}
          onCancel={() => setDeleteTarget(null)}
        />
      )}

      {showAddAgentModal && (
        <AgentCreateModal
          onClose={() => setShowAddAgentModal(false)}
          teams={teams}
          defaultTeamId={currentTeamId}
        />
      )}

      {showCreateTeamModal && (
        <CreateTeamModal
          onClose={() => setShowCreateTeamModal(false)}
          onCreated={(team) => setCurrentTeamId(team.id)}
        />
      )}

      {editTeam && (
        <EditTeamModal
          team={editTeam}
          onClose={() => setEditTeam(null)}
          // Editing is navigation-neutral: it never switches the working team (renaming the
          // team you're on refreshes its label via query invalidation; editing another team
          // does not yank you into it). Just close.
          onSaved={() => setEditTeam(null)}
        />
      )}
    </>
  );
}
