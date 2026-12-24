import type { ComponentProps } from 'react';
import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { cva, type VariantProps } from 'class-variance-authority';
import { ChevronLeft, type LucideIcon } from 'lucide-react';

import { cn } from '@/lib/utils';

/**
 * One set of buttons for the whole app. A button's weight says what it does:
 *   default  (ink)     moves on. One per screen or dialog.
 *   outline  (framed)  another way to get there, or something to do on the spot.
 *   quiet    (text)    leaves: Cancel, Back, Skip for now. Also a small action in a line.
 *   destructive        in place of ink, when what it does can't be taken back.
 * Underlines are for links, which open another page.
 *
 * And its size says where it stands: `default` in dialogs and forms, `row` at the end
 * of a row, `xs` in a header, `inline` in a line of text. On a phone each is 44px tall,
 * except `xs`.
 */
const variants = cva(
  "inline-flex shrink-0 items-center justify-center rounded-md border border-transparent bg-clip-padding type-ui font-medium whitespace-nowrap transition-colors select-none data-disabled:cursor-default data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
  {
    variants: {
      variant: {
        default:
          'bg-text text-surface not-data-disabled:hover:bg-text/85 data-disabled:bg-surface-hover data-disabled:text-text-subtle data-disabled:opacity-100',
        outline:
          'border-border-soft bg-surface text-text not-data-disabled:hover:bg-surface-hover aria-expanded:bg-surface-hover',
        quiet:
          'text-text-muted not-data-disabled:hover:bg-surface-hover not-data-disabled:hover:text-text aria-expanded:bg-surface-hover aria-expanded:text-text aria-pressed:bg-accent-soft aria-pressed:text-accent',
        destructive: 'bg-health-error-soft text-health-error not-data-disabled:hover:bg-health-error-soft/70',
      },
      size: {
        default: 'h-11 gap-1.5 px-4 md:h-9',
        row: 'h-11 gap-1.5 px-3 md:h-8',
        xs: 'h-7 gap-1 px-2',
        // Taller than its line, which keeps its own height.
        inline: '-my-3 h-11 gap-1 px-2 md:-my-1 md:h-7',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

/** A button's looks, for a router `Link` that has to look like one. */
export function buttonVariants(props?: Parameters<typeof variants>[0]): string {
  return cn(variants(props));
}

export function Button({
  className,
  variant = 'default',
  size = 'default',
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof variants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={buttonVariants({ variant, size, className })}
      {...props}
    />
  );
}

/** A step taken on another page, so it is a link; it still weighs what a button would. */
export function ButtonLink({
  className,
  variant = 'default',
  size = 'default',
  ...props
}: ComponentProps<'a'> & VariantProps<typeof variants>) {
  return (
    <a target="_blank" rel="noreferrer" className={buttonVariants({ variant, size, className })} {...props} />
  );
}

/** Goes back, and says to where. */
export function BackButton({ className, children = 'Back', ...props }: Omit<ButtonPrimitive.Props, 'className'> & { className?: string }) {
  return (
    <Button variant="quiet" className={cn('-ml-2 gap-0.5 pl-1 pr-2.5 font-normal', className)} {...props}>
      <ChevronLeft className="size-5 md:size-4" aria-hidden="true" />
      {children}
    </Button>
  );
}

const iconVariants = cva(
  'inline-flex shrink-0 items-center justify-center rounded-md transition-colors disabled:cursor-default disabled:opacity-50 [&_svg]:pointer-events-none',
  {
    variants: {
      size: {
        /** On its own: closing a dialog, going back, a page's action. */
        default: 'size-11 md:size-8 [&_svg]:size-5 md:[&_svg]:size-4',
        /** Beside other text, in a header or a row. */
        sm: 'size-11 md:size-7 [&_svg]:size-4 md:[&_svg]:size-3.5',
        /** Inside a field or a row that has a height of its own. */
        inline: 'size-5 rounded-sm [&_svg]:size-3.5',
      },
      ground: {
        paper:
          'text-text-muted not-disabled:hover:bg-surface-hover not-disabled:hover:text-text aria-expanded:bg-surface-hover aria-expanded:text-text',
        /** The dark sidebar. */
        spine:
          'text-text-on-spine-muted not-disabled:hover:bg-spine-elevated not-disabled:hover:text-text-on-spine aria-expanded:bg-spine-elevated aria-expanded:text-text-on-spine',
      },
    },
    defaultVariants: { size: 'default', ground: 'paper' },
  },
);

/** A button that is only an icon. Its label is what it is called, and its tooltip. */
export function IconButton({
  icon: Icon,
  label,
  title = label,
  size,
  ground,
  spinning = false,
  className,
  ...props
}: Omit<ComponentProps<'button'>, 'children' | 'aria-label'> & {
  icon: LucideIcon;
  label: string;
  spinning?: boolean;
} & VariantProps<typeof iconVariants>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title}
      className={cn(iconVariants({ size, ground }), className)}
      {...props}
    >
      <Icon aria-hidden="true" className={spinning ? 'animate-spin' : undefined} />
    </button>
  );
}

/**
 * A whole row, card or picture you press. It brings no looks of its own: the row it is
 * keeps its own class. Anything that reads as a button is a `Button`.
 */
export function Pressable({ className, type = 'button', ...props }: ComponentProps<'button'>) {
  return <button type={type} className={cn('text-left', className)} {...props} />;
}

/** Shown while the pointer or the keyboard is on the `group` around it; always on a touch screen. */
export const onHover =
  'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100';

/** On the button of a row that opens as a whole: the `relative` row around it is what you press. */
export const coversRow =
  'h-8 px-3 after:absolute after:-inset-x-2.5 after:inset-y-0 after:rounded-md focus-visible:after:outline focus-visible:after:-outline-offset-1 focus-visible:after:outline-accent md:h-8';
