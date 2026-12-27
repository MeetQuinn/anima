import type { ReactElement, ReactNode, RefObject } from 'react';
import { Popover as PopoverPrimitive } from '@base-ui/react/popover';
import { ChevronDown } from 'lucide-react';

import { cn } from '@/lib/utils';
import { fieldBox } from './field';
import { popup } from './menu';

/**
 * A field that opens a list with more in each line than a `Select` can hold: something to
 * press besides the choice itself. Closed, it is a field like the others. Escape and a click
 * outside close it, and focus goes back to the field.
 */
export function PopoverField({
  id,
  label,
  value,
  open,
  onOpenChange,
  disabled,
  initialFocus,
  className,
  children,
}: {
  id?: string;
  /** Names the list. */
  label: string;
  value: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled?: boolean;
  /** The line the list opens on. */
  initialFocus?: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <PopoverPrimitive.Trigger
        id={id}
        disabled={disabled}
        className={cn(fieldBox, 'flex cursor-pointer items-center gap-2 text-left', className)}
      >
        <span className="min-w-0 flex-1 truncate">{value}</span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-text-subtle" />
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner side="bottom" align="start" sideOffset={4} collisionPadding={8} className="isolate z-50">
          <PopoverPrimitive.Popup
            aria-label={label}
            initialFocus={initialFocus}
            className={cn(popup, 'max-h-[min(22rem,var(--available-height))] w-(--anchor-width) overflow-y-auto overscroll-contain outline-none')}
          >
            {children}
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
