import { Pencil } from 'lucide-react';

// ── Layout primitives ────────────────────────────────────────────────────────

// Every row is one 24px line: the label, the value and any mark centre on it, so
// rows keep one rhythm whether they hold text, a face or a logo.
export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[6rem_1fr] items-start gap-3 py-3 md:grid-cols-[8rem_1fr] md:gap-4">
      <span className="font-sans text-[13px] leading-6 text-text-muted">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** The rows of a section, a hairline between them. */
export function Rows({ children }: { children: React.ReactNode }) {
  return <div className="divide-y divide-border-soft/60">{children}</div>;
}

/** One figure: what it is, the number, and a quiet line under it. Session and usage share its grid. */
export const STAT_GRID = 'grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4';

export function Stat({
  label,
  value,
  aside,
  children,
  className = '',
}: {
  label: string;
  value: React.ReactNode;
  aside?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`min-w-0 font-sans text-[13px] leading-5 text-text-subtle ${className}`}>
      <div>{label}</div>
      <div className="mt-0.5 flex items-baseline gap-1.5">
        <span className="font-serif text-[18px] leading-7 tabular-nums text-text">{value}</span>
        {aside}
      </div>
      {children}
    </div>
  );
}

export function ReadonlyValue({ value, mono = false }: { value?: string; mono?: boolean }) {
  if (value === undefined || value === null) {
    return <span className="font-serif italic text-[14px] text-text-subtle">—</span>;
  }
  return (
    <span className={mono ? 'font-mono text-[13px] leading-6 text-text' : 'font-serif text-[15px] leading-6 text-text'}>
      {value}
    </span>
  );
}

export function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <section className="mt-11 first:mt-0">
      <div className="mb-2 flex items-center gap-4">
        <h2 className="caps text-text-muted">
          {title}
          {count ? <span className="ml-2 font-sans text-[13px] tracking-normal text-text-subtle">{count}</span> : null}
        </h2>
        <span className="h-px flex-1 bg-border-soft" />
      </div>
      <div>{children}</div>
    </section>
  );
}

// ── Editing primitives ────────────────────────────────────────────────────────

export function EditAffordance({
  onEdit,
  label,
  ref,
  children,
}: {
  onEdit: () => void;
  /** Names the action where the value alone wouldn't say what it is. */
  label?: string;
  ref?: React.Ref<HTMLDivElement>;
  children: React.ReactNode;
}) {
  return (
    <div
      ref={ref}
      aria-label={label}
      role="button"
      tabIndex={0}
      onClick={onEdit}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onEdit();
        }
      }}
      className="group -mx-2 -my-1 flex w-fit min-w-0 max-w-[calc(100%+1rem)] cursor-text items-center gap-2 rounded-sm px-2 py-1 outline-none transition-colors hover:bg-surface-elevated focus-visible:bg-surface-elevated"
    >
      <span className="min-w-0">{children}</span>
      <Pencil strokeWidth={1.5} className="size-3.5 shrink-0 text-text-subtle opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-50" />
    </div>
  );
}

export function SavedHint() {
  return <span className="font-sans text-[11px] tracking-wide text-health-ok">Saved</span>;
}

export function ErrorHint({ message }: { message: string }) {
  return <span className="font-sans text-[11px] tracking-wide text-health-error">{message}</span>;
}

export function extractError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
