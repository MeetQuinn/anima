import type { ComponentProps } from 'react';

import { cn } from '@/lib/utils';
import { Pressable } from './button';

/**
 * A line of a list beside the page it opens, on sunken paper: 44px on a phone and 32px
 * above. The one whose page is open lies on the page's own paper.
 */
export function sideRow(active: boolean, className?: string) {
  return cn(
    'group/row flex min-h-11 w-full items-center rounded-md transition-colors md:min-h-8',
    active ? 'bg-surface shadow-lift' : 'hover:bg-surface-hover',
    className,
  );
}

export function SideRow({ active = false, className, ...props }: ComponentProps<'button'> & { active?: boolean }) {
  return (
    <Pressable
      aria-current={active ? 'page' : undefined}
      className={sideRow(active, cn('gap-2.5 px-2.5 text-text', className))}
      {...props}
    />
  );
}
