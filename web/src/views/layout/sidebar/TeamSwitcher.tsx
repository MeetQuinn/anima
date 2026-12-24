import { Check, ChevronDown, Pencil, Plus } from 'lucide-react';

import AnimaIcon from '@/components/AnimaIcon';
import { Pressable } from '@/components/ui/button';
import { Menu, MenuItem, MenuSeparator } from '@/components/ui/menu';
import { cn } from '@/lib/utils';
import type { TeamConfig } from '@/api/teams';

/**
 * The top of the sidebar, and of the phone's list (`touch`). With one team it is the
 * Anima wordmark; with more, the current team's name. Its menu switches teams, which
 * changes the agents and knowledge bases listed under it.
 * Contract: anima-team `system/dashboard/teams.md`.
 */
export function TeamSwitcher({
  teams,
  currentTeamId,
  onSelectTeam,
  onNewTeam,
  onEditTeam,
  touch = false,
}: {
  teams: TeamConfig[];
  currentTeamId: string;
  onSelectTeam: (teamId: string) => void;
  onNewTeam: () => void;
  onEditTeam: (team: TeamConfig) => void;
  touch?: boolean;
}) {
  const several = teams.length > 1;
  const current = teams.find((team) => team.id === currentTeamId) ?? teams[0];
  const label = several ? (current?.name ?? 'Anima') : 'Anima';

  return (
    <Menu
      align="center"
      ground={touch ? 'paper' : 'spine'}
      className="w-[calc(var(--anchor-width)-1.25rem)]"
      trigger={
        <Pressable
          title={several ? `Team: ${label}` : 'Anima'}
          className={cn(
            'group flex h-14 w-full items-center gap-2 border-b border-spine-border pl-5 transition-colors hover:bg-spine-elevated',
            // Room for the button that folds the sidebar.
            touch ? 'pr-5' : 'pr-12',
          )}
        >
          <AnimaIcon className="size-4 shrink-0 text-accent" />
          <span className="min-w-0 truncate type-title text-text-on-spine">{label}</span>
          {/* At rest the name stands alone, except on a phone, which has no hover to show the arrow with. */}
          <ChevronDown
            aria-hidden="true"
            className={cn(
              'size-4 shrink-0 text-text-on-spine-muted transition duration-150 group-aria-expanded:rotate-180 group-aria-expanded:opacity-100',
              touch
                ? several
                  ? 'opacity-70'
                  : 'opacity-30'
                : 'opacity-0 group-hover:opacity-70 group-focus-visible:opacity-70',
            )}
          />
        </Pressable>
      }
    >
      {several && (
        <>
          {teams.map((team) => {
            const active = team.id === current?.id;
            return (
              <div key={team.id} className="group/team relative flex items-center">
                <MenuItem
                  aria-current={active || undefined}
                  onClick={() => onSelectTeam(team.id)}
                  className={cn('pr-12 md:pr-9', active && 'font-semibold')}
                >
                  <span className="truncate">{team.name}</span>
                  {active && (
                    <Check
                      aria-hidden="true"
                      className="absolute right-12 text-accent transition-opacity duration-100 md:right-2.5 md:group-focus-within/team:opacity-0 md:group-hover/team:opacity-0"
                    />
                  )}
                </MenuItem>
                <MenuItem
                  aria-label={`Edit ${team.name}`}
                  title={`Edit ${team.name}`}
                  onClick={() => onEditTeam(team)}
                  className="absolute right-0 w-11 justify-center px-0 transition-opacity duration-100 md:right-0.5 md:min-h-7 md:w-7 md:opacity-0 md:group-hover/team:opacity-100 md:data-highlighted:opacity-100 md:[@media(hover:none)]:opacity-100"
                >
                  <Pencil aria-hidden="true" />
                </MenuItem>
              </div>
            );
          })}
          <MenuSeparator />
        </>
      )}
      <MenuItem icon={Plus} onClick={onNewTeam}>
        New team
      </MenuItem>
    </Menu>
  );
}
