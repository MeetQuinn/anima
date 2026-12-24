import type { ReactElement, ReactNode } from 'react';
import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import type { LucideIcon } from 'lucide-react';

import { cn } from '@/lib/utils';

/** What a list that opens over the page stands on. `Select` and a combobox share it. */
export const popup = 'rounded-lg border border-border-soft bg-surface-raised p-1 text-text shadow-deep';

/** One line of such a list, 44px on a phone and 32px above. */
export const popupItem =
  'flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 type-ui text-text outline-none select-none data-highlighted:bg-surface-hover data-disabled:cursor-default data-disabled:opacity-40 md:min-h-8 [&_svg]:size-3.5 [&_svg]:shrink-0';

/**
 * A menu of actions on the thing its trigger belongs to. The arrow keys, typing, Escape
 * and a click outside all work, and closing gives focus back to the trigger.
 */
export function Menu({
  trigger,
  label,
  align = 'end',
  ground = 'paper',
  className,
  children,
}: {
  /** The button that opens it. */
  trigger: ReactElement;
  /** Names the menu, when the trigger's own name does not. */
  label?: string;
  align?: 'start' | 'center' | 'end';
  /** `spine` on the dark sidebar. */
  ground?: 'paper' | 'spine';
  className?: string;
  children: ReactNode;
}) {
  return (
    <MenuPrimitive.Root modal={false}>
      <MenuPrimitive.Trigger render={trigger} />
      <MenuPrimitive.Portal>
        <MenuPrimitive.Positioner side="bottom" align={align} sideOffset={4} collisionPadding={8} className="isolate z-50">
          <MenuPrimitive.Popup
            aria-label={label}
            data-ground={ground}
            className={cn(
              popup,
              'min-w-45 max-h-(--available-height) max-w-(--available-width) overflow-y-auto outline-none data-[ground=spine]:border-spine-border data-[ground=spine]:bg-spine-elevated data-[ground=spine]:text-text-on-spine',
              className,
            )}
          >
            {children}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  );
}

const item = cn(
  popupItem,
  'in-data-[ground=spine]:text-text-on-spine in-data-[ground=spine]:data-highlighted:bg-white/10',
);
const danger =
  'text-health-error data-highlighted:bg-health-error-soft in-data-[ground=spine]:text-health-error-on-spine';

export function MenuItem({
  icon: Icon,
  tone,
  note,
  keepOpen = false,
  children,
  className,
  ...props
}: Omit<MenuPrimitive.Item.Props, 'className'> & {
  icon?: LucideIcon;
  /** What it does can't be taken back. It goes last, under a separator. */
  tone?: 'danger';
  /** A line under the name, when the name can't say enough. */
  note?: ReactNode;
  /** The menu itself shows how it went: "Copied". */
  keepOpen?: boolean;
  className?: string;
}) {
  return (
    <MenuPrimitive.Item closeOnClick={!keepOpen} className={cn(item, tone && danger, className)} {...props}>
      {Icon && <Icon aria-hidden="true" className={cn(!tone && 'text-text-muted in-data-[ground=spine]:text-text-on-spine-muted')} />}
      {note ? (
        <span className="min-w-0">
          {children}
          <span className="block type-meta text-text-muted">{note}</span>
        </span>
      ) : (
        children
      )}
    </MenuPrimitive.Item>
  );
}

/** An item that goes somewhere: a page, a download. */
export function MenuLink({
  icon: Icon,
  children,
  ...props
}: Omit<MenuPrimitive.LinkItem.Props, 'className'> & { icon?: LucideIcon }) {
  return (
    <MenuPrimitive.LinkItem closeOnClick className={item} {...props}>
      {Icon && <Icon aria-hidden="true" className="text-text-muted" />}
      {children}
    </MenuPrimitive.LinkItem>
  );
}

export function MenuSeparator() {
  return <MenuPrimitive.Separator className="mx-1.5 my-1 h-px bg-border-soft in-data-[ground=spine]:bg-white/10" />;
}

/** What the menu is about, or a fact with nothing to press. */
export function MenuNote({ children }: { children: ReactNode }) {
  return <div className="px-2.5 py-1.5 type-meta text-text-subtle">{children}</div>;
}
