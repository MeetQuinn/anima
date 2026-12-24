import type { ReactNode } from 'react';
import { Plus } from 'lucide-react';

import { IconButton, Pressable } from '@/components/ui/button';

/** One list of the sidebar: its name, the + that adds to it, and its rows. */
export function SidebarSection({
  title,
  addLabel,
  onAdd,
  empty,
  children,
}: {
  title: string;
  /** "Add agent" */
  addLabel: string;
  onAdd: () => void;
  empty: boolean;
  children: ReactNode;
}) {
  return (
    <section className="mb-4 last:mb-0">
      <div className="mb-2 flex items-center justify-between pl-3">
        <h2 className="type-section text-text-on-spine-subtle">{title}</h2>
        <IconButton
          icon={Plus}
          label={addLabel}
          size="sm"
          ground="spine"
          onClick={onAdd}
          className="transition md:opacity-0 md:group-hover/aside:opacity-100 md:focus-visible:opacity-100 md:[@media(hover:none)]:opacity-100"
        />
      </div>
      {children}
      {empty && (
        <Pressable
          onClick={onAdd}
          className="flex min-h-11 items-center gap-1.5 rounded-md px-3 type-ui text-text-on-spine-subtle transition-colors hover:text-text-on-spine md:min-h-8"
        >
          <Plus className="size-3.5" aria-hidden="true" />
          {addLabel}
        </Pressable>
      )}
    </section>
  );
}
