import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

/**
 * One set of buttons for the whole app. A button's weight says what it does:
 *   default  (ink)     moves on. One per screen or dialog.
 *   outline  (framed)  another way to get there, or something to do on the spot.
 *   quiet    (text)    leaves: Cancel, Back, Skip for now.
 *   destructive        in place of ink, when what it does can't be taken back.
 * Underlines are for links, which open another page.
 *
 * And its size says where it stands: `default` in dialogs and forms, `row` at the end
 * of a row, `xs` in a header or inside a line of text. On a phone each is at least 44px
 * tall, except `xs`.
 */
const variants = cva(
  "inline-flex shrink-0 items-center justify-center rounded-md border border-transparent bg-clip-padding type-ui font-medium whitespace-nowrap transition-colors select-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
  {
    variants: {
      variant: {
        default:
          'bg-text text-surface hover:bg-text/85 disabled:bg-surface-hover disabled:text-text-subtle disabled:opacity-100',
        outline: 'border-border-soft bg-surface text-text hover:bg-surface-hover aria-expanded:bg-surface-hover',
        quiet:
          'text-text-muted hover:bg-surface-hover hover:text-text aria-expanded:bg-surface-hover aria-expanded:text-text',
        destructive: 'bg-health-error-soft text-health-error hover:bg-health-error-soft/70',
      },
      size: {
        default: 'h-11 gap-1.5 px-4 md:h-9',
        row: 'h-11 gap-1.5 px-3 md:h-8',
        xs: 'h-7 gap-1 px-2',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

/** A button's looks, for a link that has to look like one. */
function buttonVariants(props?: Parameters<typeof variants>[0]): string {
  return cn(variants(props));
}

function Button({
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

export { Button, buttonVariants };
