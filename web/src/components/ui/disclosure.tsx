import type { ComponentProps, ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

import { cn } from '@/lib/utils';

/** Shows or hides what is under it. The arrow turns, the words stay. */
export function Disclosure({
  open,
  className,
  children,
  ...props
}: Omit<ComponentProps<'button'>, 'type'> & { open: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      className={cn(
        'flex min-h-11 items-center gap-1.5 text-left type-ui text-text-muted transition-colors hover:text-text disabled:opacity-50 md:min-h-8',
        className,
      )}
      {...props}
    >
      <Turn open={open} />
      {children}
    </button>
  );
}

/** The arrow of what opens in place. Before the words it points at them, after them it points down. */
export function Turn({ open, after = false, className }: { open: boolean; after?: boolean; className?: string }) {
  const Icon = after ? ChevronDown : ChevronRight;
  return (
    <Icon
      aria-hidden="true"
      className={cn(
        'size-3.5 shrink-0 text-text-subtle transition-[transform,opacity] duration-150',
        open && (after ? 'rotate-180' : 'rotate-90'),
        className,
      )}
    />
  );
}
