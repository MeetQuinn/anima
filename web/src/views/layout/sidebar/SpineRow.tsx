import type { ComponentProps } from 'react';

import { cn } from '@/lib/utils';

/** A row of the dark sidebar. The one that is open lies higher, with the accent beside it. */
export function SpineRow({
  active,
  marked = active,
  className,
  children,
  ...props
}: ComponentProps<'div'> & {
  active: boolean;
  /** The accent, where the keyboard is ahead of what is open. */
  marked?: boolean;
}) {
  return (
    <div
      className={cn(
        'group relative flex w-full items-center rounded-md transition-colors hover:bg-spine-elevated',
        active && 'bg-spine-elevated',
        className,
      )}
      {...props}
    >
      {marked && <span aria-hidden className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-accent" />}
      {children}
    </div>
  );
}
