import type { ComponentProps, ReactNode, Ref } from 'react';
import { Pencil } from 'lucide-react';

import { cn } from '@/lib/utils';

/** A part of a page: its name, a rule, and what it holds. */
export function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="mt-11 first:mt-0">
      <div className="mb-2 flex items-center gap-4">
        <h2 className="type-section text-text-muted">
          {title}
          {count ? <span className="ml-2 type-ui text-text-subtle">{count}</span> : null}
        </h2>
        <span className="h-px flex-1 bg-border-soft" />
      </div>
      {children}
    </section>
  );
}

const hairlines = 'divide-y divide-border-soft/60';
const rules = 'border-y border-border-soft/60';

/** Things of one kind, one `<li>` each, a hairline between them. */
export function List({ ruled = false, className, ...props }: ComponentProps<'ul'> & { ruled?: boolean }) {
  return <ul className={cn(hairlines, ruled && rules, className)} {...props} />;
}

/** Facts about one thing: `Row`s one under the other, a hairline between them. */
export function Rows({
  labels = 'beside',
  ruled = false,
  className,
  children,
}: {
  /** Where a phone puts each `Row`'s label: beside the value, or over it where rows end in buttons. */
  labels?: 'beside' | 'over';
  /** A rule above and below too, where there is no `Section` around them. */
  ruled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <dl
      data-labels={labels}
      className={cn(hairlines, ruled && rules, className)}
    >
      {children}
    </dl>
  );
}

/**
 * One fact: what it is, what it says, and what can be done about it. The label and a
 * value of one line share a 24px line, so rows keep one rhythm whether they hold text,
 * a face or a logo.
 */
export function Row({
  id,
  label,
  labelFor,
  field = false,
  action,
  children,
}: {
  /** What a link to this row names. */
  id?: string;
  label: string;
  /** The field the label names. */
  labelFor?: string;
  /** The value is a field: the label lines up with what is in it. */
  field?: boolean;
  /** At the end of the row: a `Button` of size `row`. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      id={id}
      className={cn(
        'grid items-start gap-x-3 py-3 md:gap-x-4',
        action ? 'grid-cols-[6rem_minmax(0,1fr)_auto]' : 'grid-cols-[6rem_minmax(0,1fr)]',
        'md:grid-cols-[8.5rem_minmax(0,1fr)_auto]',
        'in-data-[labels=over]:grid-cols-[minmax(0,1fr)_auto] md:in-data-[labels=over]:grid-cols-[8.5rem_minmax(0,1fr)_auto]',
      )}
    >
      <dt
        className={cn(
          'flex min-h-6 items-center type-ui text-text-muted in-data-[labels=over]:col-span-2 md:in-data-[labels=over]:col-span-1',
          field && 'md:min-h-9',
        )}
      >
        {labelFor ? <label htmlFor={labelFor}>{label}</label> : label}
      </dt>
      <dd
        className={cn('min-w-0 break-words type-name text-text', !action && 'in-data-[labels=over]:col-span-2 md:col-span-2')}
      >
        {children}
      </dd>
      {action && (
        // Taller than the line it stands on, which keeps its height.
        <dd className="-my-2.5 flex items-center justify-end md:-my-1">{action}</dd>
      )}
    </div>
  );
}

/** A quieter line under a row's value. */
export function RowNote({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('type-ui text-text-muted', className)}>{children}</div>;
}

/** A value that has not been set, or is not known. */
export function NoValue({ children = '—' }: { children?: ReactNode }) {
  return <span className="text-text-subtle">{children}</span>;
}

/** Figures side by side: two across on a phone, four above. */
export function Stats({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4', className)}>{children}</div>;
}

/** One figure: what it is, the number, and a quiet line under it. */
export function Stat({
  label,
  value,
  aside,
  children,
  className,
}: {
  label: string;
  value: ReactNode;
  aside?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('min-w-0 type-ui text-text-subtle', className)}>
      <div>{label}</div>
      <div className="mt-0.5 flex items-baseline gap-1.5">
        <span className="type-title font-normal tabular-nums text-text">{value}</span>
        {aside}
      </div>
      {children}
    </div>
  );
}

/** A value you change by pressing it. The pencil shows on hover, and faintly on a touch screen. */
export function Editable({
  onEdit,
  label,
  ref,
  children,
}: {
  onEdit: () => void;
  /** Names the action where the value alone wouldn't say what it is. */
  label?: string;
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  return (
    <div
      ref={ref}
      role="button"
      tabIndex={0}
      aria-label={label}
      onClick={onEdit}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        onEdit();
      }}
      // As tall as its line on a phone too, where a thumb needs more to hit.
      className="group relative -mx-2 -my-1 flex w-fit min-w-0 max-w-[calc(100%+1rem)] cursor-text items-center gap-2 rounded-md px-2 py-1 transition-colors after:absolute after:inset-x-0 after:-inset-y-2 hover:bg-surface-hover focus-visible:bg-surface-hover md:after:hidden"
    >
      <span className="min-w-0">{children}</span>
      <Pencil
        aria-hidden="true"
        className="size-3.5 shrink-0 text-text-subtle opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-50"
      />
    </div>
  );
}
