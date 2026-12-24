import { createContext, useContext, type ComponentProps, type ReactNode, type Ref } from 'react';
import { AlertTriangle, ChevronDown, ChevronLeft } from 'lucide-react';
import { DialogHeader, DialogShell } from '@/components/DialogShell';
import { Button } from '@/components/ui/button';

// Every platform an agent is reachable on (Slack, Feishu, Linear, Zoom) is one
// row with the same anatomy: the platform's own logo and name, one line on where
// it is connected, and a single action that opens the platform's dialog. A
// connected row stays quiet and offers Manage on hover. A row that isn't connected
// says what the agent can do there, never "not connected": its button already says
// so. One that needs the user says why and shows its button, so the same situation
// reads the same on every platform.
// Handles, IDs and secondary actions live in the dialog.

function Logo({ src, fills = false, large = false }: { src: string; fills?: boolean; large?: boolean }) {
  return (
    <span
      className={`flex shrink-0 items-center justify-center overflow-hidden bg-white ring-1 ring-border-soft ${large ? 'size-14 rounded-xl' : 'size-11 rounded-[11px]'}`}
    >
      <img src={src} alt="" className={fills ? 'size-full' : large ? 'size-8' : 'size-6'} />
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
  primary = false,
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
  /** Said when not connected: what the agent does there, or why the button alone would mislead. */
  status?: string;
  notes?: ConnectionNote[];
  /** What the action is called when nothing needs the user (or to connect). */
  action: string;
  /** The state is not known yet: no action, rather than one that may be wrong. */
  loading?: boolean;
  /** The one to start with when nothing is connected. */
  primary?: boolean;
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
              : primary
                ? 'border-transparent bg-primary text-primary-foreground group-hover:bg-primary/85'
                : 'border-border bg-surface text-text group-hover:bg-surface-elevated'
          }`}
        >
          {verb}
        </button>
      )}
    </div>
  );
}

/** On a page of its own a step opens at the page's scale: the mark, then the headline under it. */
export function PageHeading({ mark, title, children }: { mark: ReactNode; title: string; children?: ReactNode }) {
  return (
    <header className="pb-2">
      <span className="flex size-14 items-center">{mark}</span>
      <h1 className="display mt-5 text-balance text-[30px] font-semibold leading-[1.15] text-text">{title}</h1>
      {children && <div className="mt-2.5 font-sans text-[15px] leading-6 text-text-muted">{children}</div>}
    </header>
  );
}

/** True where a platform's steps are the page itself, not a dialog over one. */
export const OwnPage = createContext(false);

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
  if (useContext(OwnPage))
    return (
      <PageHeading mark={<Logo src={logo} fills={logoFills} large />} title={title}>
        {children}
      </PageHeading>
    );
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

/** Two ways to do the same thing, side by side; on a phone each fills the line. */
export const buttonRow = 'flex flex-col gap-2 sm:flex-row sm:items-center';

export const quietLink =
  'inline-flex min-h-[44px] items-center font-sans text-[13px] text-text-muted underline decoration-text-subtle/40 underline-offset-2 hover:text-text hover:decoration-text-muted disabled:opacity-50 md:min-h-0';

/** A small action inside a line of text. */
export const inlineAction =
  'inline-flex min-h-[44px] shrink-0 items-center rounded-md px-2 font-sans text-[13px] font-medium leading-5 text-text-muted outline-none transition-colors hover:bg-surface-hover hover:text-text focus-visible:outline focus-visible:outline-accent disabled:opacity-50 md:min-h-7';

/** The same at the end of the line it changes. */
export const textAction = `${inlineAction} -mr-2 ml-auto`;

/**
 * What a step ends with, in the three weights of `Button`.
 * On a page of its own they fill the column, one under the other. In a dialog they sit
 * at the bottom right, where every dialog has them, and the way back is on the left;
 * on a phone a dialog is a page too, and they stack.
 * On a page the way back is above the step (`PageBack`).
 */
export function StepActions({
  back,
  skip,
  other,
  children,
}: {
  back?: StepAction;
  skip?: StepAction;
  other?: StepAction;
  children?: ReactNode;
}) {
  const own = useContext(OwnPage);
  const second = other && (
    <Button type="button" variant="outline" disabled={other.disabled} onClick={other.onClick}>
      {other.label}
    </Button>
  );
  const leave = (action: StepAction, className = '') => (
    <Button type="button" variant="quiet" disabled={action.disabled} onClick={action.onClick} className={className}>
      {action.label}
    </Button>
  );
  if (own)
    return children || second || skip ? (
      <div className="mt-7 grid gap-2.5 [&>*]:h-11 md:[&>*]:h-11 [&>*]:w-full [&>*]:text-[14px]">
        {children}
        {second}
        {skip && leave(skip)}
      </div>
    ) : null;
  return (
    <div className="-mx-5 -mb-6 mt-6 flex flex-col-reverse gap-2 border-t border-border-soft px-5 py-3.5 md:-mx-7 md:-mb-7 md:flex-row md:items-center md:justify-end md:px-7">
      {back && leave(back, 'md:-ml-4 md:mr-auto')}
      {skip && leave(skip, children || second ? '' : 'md:-mr-4')}
      {second}
      {children}
    </div>
  );
}

/** Back, over a page's mark: it stays there from step to step and moves nothing under it. */
export function PageBack({ disabled, onClick }: Omit<StepAction, 'label'>) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="absolute bottom-full -left-2 mb-3 inline-flex h-11 items-center gap-1 rounded-md pl-1 pr-2.5 font-sans text-[14px] text-text-muted outline-none transition-colors hover:text-text focus-visible:outline focus-visible:outline-accent disabled:opacity-50 md:h-9"
    >
      <ChevronLeft className="size-4" aria-hidden="true" />
      Back
    </button>
  );
}

export interface StepAction {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}

export const fieldClass =
  'h-[44px] w-full min-w-0 rounded-lg border border-border bg-surface-raised px-3 font-sans text-[13px] text-text outline-none transition-colors placeholder:font-sans placeholder:text-text-subtle focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20 aria-invalid:border-health-error/60 disabled:cursor-not-allowed disabled:opacity-60 md:h-9';

/** The system's own list (48 voices, a phone's wheel) behind a field that looks like the others. */
export function NativeSelect({ className = '', ...props }: ComponentProps<'select'>) {
  return (
    <span className={`relative flex min-w-0 ${className}`}>
      <select className={`${fieldClass} cursor-pointer appearance-none truncate pr-9`} {...props} />
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-text-subtle" aria-hidden="true" />
    </span>
  );
}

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
