import { FolderTree, MoreHorizontal } from 'lucide-react';

import { IconButton, onHover, Pressable } from '@/components/ui/button';
import { Menu, MenuItem } from '@/components/ui/menu';
import { cn } from '@/lib/utils';
import type { KbView } from '@shared/kb';
import { SpineRow } from './SpineRow';

// Match a KB only on a full path segment, so `/kb/quinn-curriculum` does not
// mark `/kb/quinn` active (a bare `startsWith` prefix-matches sibling ids).
export function isKbActive(pathname: string, id: string): boolean {
  const base = `/kb/${id}`;
  return pathname === base || pathname.startsWith(`${base}/`);
}

/** A knowledge base in the sidebar, and in the phone's list (`touch`), which has no menu. */
export function KbRow({
  kb,
  active,
  onClick,
  onRename,
  onRemove,
  touch = false,
}: {
  kb: KbView;
  active: boolean;
  onClick: () => void;
  onRename?: () => void;
  onRemove?: () => void;
  touch?: boolean;
}) {
  return (
    <SpineRow active={active}>
      <Pressable
        onClick={onClick}
        className={cn(
          'flex min-w-0 flex-1 cursor-pointer items-center gap-2.5',
          touch ? 'min-h-11 py-3 pl-6 pr-3' : 'min-h-10 px-3 py-2',
        )}
      >
        {/* As wide as an agent's avatar, so both lists' names start on one line. */}
        <span className="flex w-8 shrink-0 justify-center">
          <FolderTree className="size-4 text-text-on-spine-muted" />
        </span>
        <span className={cn('truncate type-name text-text-on-spine', active ? 'font-semibold' : 'font-medium')}>
          {kb.label}
        </span>
      </Pressable>
      {onRename && onRemove && (
        // A press in the menu is not the start of a drag of the row.
        <div onPointerDown={(event) => event.stopPropagation()} className="mr-1 flex shrink-0">
          <Menu
            ground="spine"
            className="min-w-34"
            trigger={
              <IconButton icon={MoreHorizontal} label="Knowledge base options" size="sm" ground="spine" className={onHover} />
            }
          >
            <MenuItem onClick={onRename}>Rename</MenuItem>
            <MenuItem tone="danger" onClick={onRemove}>
              Remove
            </MenuItem>
          </Menu>
        </div>
      )}
    </SpineRow>
  );
}
