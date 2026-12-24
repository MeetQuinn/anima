import type { ComponentProps } from 'react';

import { cn } from '@/lib/utils';
import { Pressable } from './button';

/**
 * A line of a list beside the page it opens, on sunken paper: 44px on a phone and 32px
 * above, or 40px in a menu. The one whose page is open lies on the page's own paper.
 */
export function sideRow(active: boolean, className?: string) {
  return cn(
    'group/row flex min-h-11 w-full items-center rounded-md transition-colors md:min-h-8',
    active ? 'bg-surface shadow-lift' : 'hover:bg-surface-hover',
    className,
  );
}

export function SideRow({
  active = false,
  size = 'list',
  className,
  ...props
}: ComponentProps<'button'> & {
  active?: boolean;
  /** `menu` is for a handful of pages that are always the same, `list` for anything that grows. */
  size?: 'list' | 'menu';
}) {
  return (
    <Pressable
      aria-current={active ? 'page' : undefined}
      className={sideRow(active, cn('px-2.5 text-text', size === 'menu' ? 'gap-3 md:min-h-10' : 'gap-2.5', className))}
      {...props}
    />
  );
}
