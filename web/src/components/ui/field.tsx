import { useId, type ComponentProps, type ReactNode } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';

import { cn } from '@/lib/utils';
import { IconButton } from './button';
import { InlineError } from './notice';

/** The box every field stands in: 44px on a phone, 36px above. */
export const fieldBox =
  'h-11 w-full min-w-0 rounded-md border border-border-soft bg-surface-raised px-3 type-field text-text transition-colors placeholder:text-text-subtle focus-visible:border-accent focus-visible:outline-none aria-invalid:border-health-error/60 disabled:cursor-not-allowed disabled:opacity-60 md:h-9';

interface Mono {
  /** For a key, an id, a path or a command. */
  mono?: boolean;
}

export function Input({ mono = false, className, type = 'text', ...props }: ComponentProps<'input'> & Mono) {
  return <input type={type} className={cn(fieldBox, mono && 'type-field-code', className)} {...props} />;
}

export function Textarea({ mono = false, className, ...props }: ComponentProps<'textarea'> & Mono) {
  return (
    <textarea
      className={cn(fieldBox, 'block h-auto min-h-18 resize-y py-2 md:h-auto', mono && 'type-field-code', className)}
      {...props}
    />
  );
}

/** The system's own list (48 voices, a phone's wheel) behind a field that looks like the others. */
export function NativeSelect({ className, ...props }: ComponentProps<'select'>) {
  return (
    <span className={cn('relative flex min-w-0', className)}>
      <select className={cn(fieldBox, 'cursor-pointer appearance-none truncate pr-9')} {...props} />
      <ChevronDown
        className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-text-subtle"
        aria-hidden="true"
      />
    </span>
  );
}

/** A box to tick, the sentence beside it, and what it means under that. */
export function Checkbox({ children, note, ...props }: Omit<ComponentProps<'input'>, 'type'> & { note?: ReactNode }) {
  return (
    <div>
      <label className="flex min-h-11 w-fit cursor-pointer items-center gap-2.5 type-ui text-text md:min-h-9">
        <input type="checkbox" className="size-4 shrink-0 accent-accent" {...props} />
        <span>{children}</span>
      </label>
      {note && <p className="pl-6.5 type-ui text-text-muted">{note}</p>}
    </div>
  );
}

/** Finds something in the list under it. Escape and the X clear it. */
export function SearchField({
  value,
  onChange,
  label,
  className,
  ref,
}: {
  value: string;
  onChange: (value: string) => void;
  /** What it searches: "Search documents". */
  label: string;
  className?: string;
  ref?: ComponentProps<'input'>['ref'];
}) {
  return (
    <div className={cn('relative', className)}>
      <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-text-subtle" />
      <input
        ref={ref}
        type="text"
        autoComplete="off"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !value) return;
          event.preventDefault();
          onChange('');
        }}
        className={cn(fieldBox, 'pl-8 pr-9 md:h-8')}
      />
      {value && (
        <IconButton
          icon={X}
          label="Clear search"
          size="inline"
          onClick={() => onChange('')}
          className="absolute right-2 top-1/2 -translate-y-1/2"
        />
      )}
    </div>
  );
}

/** What a field has to be told about the label and lines around it. */
export interface FieldProps {
  id: string;
  'aria-invalid'?: true;
  'aria-describedby'?: string;
}

/** A field with its name over it, and a hint or what is wrong under it. */
export function FormField({
  label,
  aside,
  hint,
  error,
  className,
  children,
}: {
  label: ReactNode;
  /** At the other end of the label's line. */
  aside?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  /** Draws the field: `(field) => <Input {...field} … />`. */
  children: (field: FieldProps) => ReactNode;
}) {
  const id = useId();
  const noteId = `${id}-note`;
  return (
    <div className={cn('min-w-0', className)}>
      <div className="mb-1.5 flex items-baseline justify-between gap-4 type-ui text-text-muted">
        <label htmlFor={id}>{label}</label>
        {aside}
      </div>
      {children({
        id,
        ...(error ? { 'aria-invalid': true as const } : {}),
        ...(error || hint ? { 'aria-describedby': noteId } : {}),
      })}
      {error ? (
        <div id={noteId} className="mt-1.5">
          <InlineError>{error}</InlineError>
        </div>
      ) : (
        hint && (
          <p id={noteId} className="mt-1.5 type-ui text-text-subtle">
            {hint}
          </p>
        )
      )}
    </div>
  );
}
