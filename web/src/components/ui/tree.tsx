import type { ComponentProps, ReactNode } from 'react';

import { cn } from '@/lib/utils';
import { Pressable } from './button';
import { Turn } from './disclosure';

const INDENT = 18;

/** How far in a row of a tree stands. */
export function treeIndent(depth: number) {
  return { paddingLeft: depth * INDENT + 6 };
}

/** One line of a tree, whatever it holds: 44px on a phone and 32px above. */
export const treeLine =
  'flex min-h-11 w-full items-center gap-1.5 rounded-md pr-2 text-left type-body transition-colors md:min-h-8';

/** A hairline down from an open folder, along everything in it. */
export function TreeGuide({ depth }: { depth: number }) {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute inset-y-0 w-px bg-border-soft/80"
      style={{ left: depth * INDENT + 15 }}
    />
  );
}

/**
 * A folder or a file in a tree. A folder's icon turns into its arrow under the pointer;
 * a touch screen, which has none, can show the arrow at the end of the row.
 */
export function TreeRow({
  depth,
  icon,
  name,
  open,
  onToggle,
  touchArrow = false,
  className,
  children,
  ref,
}: {
  depth: number;
  icon: ReactNode;
  /** What the row is called, for its arrow. */
  name: string;
  /** Left out for a file, which doesn't open in place. */
  open?: boolean;
  onToggle?: () => void;
  touchArrow?: boolean;
  className?: string;
  /** The name: a `TreeName`. */
  children: ReactNode;
  ref?: ComponentProps<'div'>['ref'];
}) {
  const toggle = onToggle && {
    // The keyboard opens a folder from its name, with the arrow keys.
    tabIndex: -1,
    onClick: onToggle,
    'aria-label': `${open ? 'Close' : 'Open'} ${name}`,
    'aria-expanded': open,
  };
  return (
    <div ref={ref} style={treeIndent(depth)} className={cn('group/row', treeLine, className)}>
      {toggle ? (
        <Pressable {...toggle} className="flex size-5 shrink-0 items-center justify-center rounded-sm hover:bg-border-soft/60">
          <span className="[@media(hover:hover)]:group-hover/row:hidden">{icon}</span>
          <Turn open={open === true} className="hidden [@media(hover:hover)]:group-hover/row:block" />
        </Pressable>
      ) : (
        <span className="flex size-5 shrink-0 items-center justify-center">{icon}</span>
      )}
      {children}
      {toggle && touchArrow && (
        <Pressable {...toggle} className="-mr-2 hidden size-11 shrink-0 items-center justify-center [@media(hover:none)]:flex">
          <Turn open={open === true} className="size-4" />
        </Pressable>
      )}
    </div>
  );
}

/** A row's name, as tall as the row it is in: pressing beside the words works too. */
export function TreeName({ className, children, ...props }: ComponentProps<'button'>) {
  return (
    <Pressable className={cn('min-w-0 flex-1 self-stretch truncate', className)} {...props}>
      {children}
    </Pressable>
  );
}
