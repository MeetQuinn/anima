import { type ComponentProps, type ReactNode, type Ref } from 'react';
import { AlertTriangle } from 'lucide-react';
import { DialogHeader, DialogShell } from '@/components/DialogShell';

// Every platform an agent is reachable on (Slack, Feishu, Linear, Zoom) is one
// row with the same anatomy: the platform's own logo and name, one line on where
// it is connected, and a single action that opens the platform's dialog. A
// connected row stays quiet and offers Manage on hover. A row that isn't connected
// has no line: its button already says so. One that needs the user says why and
// shows its button, so the same situation reads the same on every platform.
// Handles, IDs and secondary actions live in the dialog.

function Logo({ src, fills = false }: { src: string; fills?: boolean }) {
  return (
    <span className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-[11px] bg-white ring-1 ring-border-soft">
      <img src={src} alt="" className={fills ? 'size-full' : 'size-6'} />
    </span>
  );
}

export type ConnectionNote = { tone: 'warn' | 'error'; text: string };

export function ConnectionRow({
  label,
  logo,
  logoFills = false,
  connected,
  workspace,
  status,
  notes = [],
  action,
  loading = false,
  onAction,
}: {
  label: string;
  /** The platform's own mark. */
  logo: string;
  /** The mark is a whole app icon with its own ground, so it fills the tile. */
  logoFills?: boolean;
  connected: boolean;
  /** The workspace name, when the platform reports one. */
  workspace?: string;
  /** Said when not connected and the button alone would mislead, e.g. "Unavailable". */
  status?: string;
  notes?: ConnectionNote[];
  /** What the action is called when nothing needs the user (or to connect). */
  action: string;
  /** The state is not known yet: no action, rather than one that may be wrong. */
  loading?: boolean;
  onAction: () => void;
}) {
  const needsUser = connected && notes.length > 0;
  const quiet = connected && !needsUser;
  const verb = needsUser ? 'Review' : action;
  // A note already says how the connection is; only a workspace adds to it.
  const line = connected ? workspace || (needsUser ? undefined : 'Connected') : status;
  return (
    <div className="group relative flex items-center gap-4 py-3.5">
      <Logo src={logo} fills={logoFills} />
      <div className="min-w-0 flex-1">
        <p className="font-serif text-[16px] font-medium leading-snug text-text">{label}</p>
        <p className="flex flex-wrap gap-x-2 break-words font-sans text-[13px] leading-snug text-text-muted">
          {line && <span>{line}</span>}
          {notes.map((note) => (
            <span key={note.text} className={note.tone === 'error' ? 'text-health-error' : 'text-health-warn-ink'}>
              {note.text}
            </span>
          ))}
        </p>
      </div>
      {/* The whole row is the button's hit area. */}
      {!loading && (
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={`${verb} ${label}`}
          onClick={onAction}
          className={`inline-flex h-8 shrink-0 items-center rounded-md border px-3 font-sans text-[13px] font-medium outline-none transition after:absolute after:-inset-x-2.5 after:inset-y-0 after:rounded-md focus-visible:after:outline focus-visible:after:-outline-offset-1 focus-visible:after:outline-accent ${
            quiet
              ? 'border-transparent text-text-muted opacity-0 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100'
              : 'border-border bg-surface text-text'
          }`}
        >
          {verb}
        </button>
      )}
    </div>
  );
}

/** Opens a platform's dialog with the same mark as its row. */
export function ConnectionHeader({
  logo,
  logoFills = false,
  problem = false,
  title,
  children,
}: {
  logo: string;
  logoFills?: boolean;
  problem?: boolean;
  title: string;
  children?: ReactNode;
}) {
  return (
    <DialogHeader>
      <div className={`flex gap-4 ${children ? 'items-start' : 'items-center'}`}>
        <span className="relative shrink-0">
          <Logo src={logo} fills={logoFills} />
          {problem && (
            <span className="absolute -bottom-1 -right-1 flex size-5 items-center justify-center rounded-full bg-surface text-health-error">
              <AlertTriangle className="size-3.5" aria-hidden="true" />
            </span>
          )}
        </span>
        <div className="min-w-0">
          <h3 className="break-words font-serif text-[20px] font-semibold leading-7 text-text">{title}</h3>
          {children && <div className="mt-0.5 font-sans text-[13px] leading-5 text-text-muted">{children}</div>}
        </div>
      </div>
    </DialogHeader>
  );
}

/** Label left, value right, the way the page behind the dialog writes them. */
export const factRow = 'grid grid-cols-[5.5rem_1fr] items-baseline gap-x-2 py-2.5 md:grid-cols-[8rem_1fr] md:gap-x-4';

export function Facts({ children }: { children: ReactNode }) {
  return <dl className="divide-y divide-border-soft/60 border-y border-border-soft/60">{children}</dl>;
}

export function Fact({
  label,
  value,
  mono = false,
  tone,
  title,
}: {
  label: string;
  value: string;
  title?: string;
  mono?: boolean;
  tone?: 'error';
}) {
  return (
    <div className={factRow}>
      <dt className="font-sans text-[13px] leading-6 text-text-muted">{label}</dt>
      <dd
        title={title}
        className={`min-w-0 break-all leading-6 ${mono ? 'font-mono text-[12px]' : 'font-serif text-[15px]'} ${tone === 'error' ? 'text-health-error' : 'text-text'}`}
      >
        {value}
      </dd>
    </div>
  );
}

/** Something the user has to know before the rest of the dialog makes sense. */
export function Notice({
  tone = 'error',
  title,
  children,
  ref,
  ...props
}: { tone?: 'error' | 'warn'; title?: string; children?: ReactNode; ref?: Ref<HTMLDivElement> } & Omit<ComponentProps<'div'>, 'title'>) {
  const error = tone === 'error';
  return (
    <div
      ref={ref}
      role="alert"
      className={`flex gap-3 rounded-lg px-3.5 py-3 font-sans text-[13px] leading-5 outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${error ? 'bg-health-error-soft/50' : 'bg-health-warn-soft/70'}`}
      {...props}
    >
      <AlertTriangle
        className={`mt-0.5 size-4 shrink-0 ${error ? 'text-health-error' : 'text-health-warn-ink'}`}
        aria-hidden="true"
      />
      <div className="min-w-0 space-y-0.5">
        {title && <p className={`font-medium ${error ? 'text-health-error' : 'text-health-warn-ink'}`}>{title}</p>}
        {children && <div className="text-text-muted">{children}</div>}
      </div>
    </div>
  );
}

/** A line of trouble under the control it belongs to. */
export function InlineError({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="font-sans text-[13px] leading-5 text-health-error">
      {children}
    </p>
  );
}

/** What can be done to the connection itself, under everything else. */
export function ConnectionFooter({ children }: { children: ReactNode }) {
  return <footer className="flex flex-wrap items-center gap-2">{children}</footer>;
}

export const dialogButton = 'h-[44px] px-3.5 text-[13px] md:h-9';

export const quietLink =
  'inline-flex min-h-[44px] items-center font-sans text-[13px] text-text-muted underline decoration-text-subtle/40 underline-offset-2 hover:text-text hover:decoration-text-muted disabled:opacity-50 md:min-h-0';

export const fieldClass =
  'h-[44px] w-full min-w-0 rounded-lg border border-border bg-surface-raised px-3 font-sans text-[13px] text-text outline-none transition-colors placeholder:font-sans placeholder:text-text-subtle focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20 aria-invalid:border-health-error/60 disabled:cursor-not-allowed disabled:opacity-60 md:h-9';

export function ConnectionDialog({
  platform,
  busy = false,
  onClose,
  children,
}: {
  platform: string;
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <DialogShell title={platform} hideTitle busy={busy} closeLabel={`Close ${platform}`} onClose={onClose}>
      {children}
    </DialogShell>
  );
}
