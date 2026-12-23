import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Check, X } from 'lucide-react';
import { useDialogFocus } from '@/hooks/useDialogFocus';

// Every platform an agent is reachable on (Slack, Feishu, Linear, Zoom) is one
// row with the same anatomy: the platform's own logo and name, one line on where
// it is connected, and a single action that opens the platform's dialog. A
// connected row stays quiet and offers Manage on hover. A row that isn't connected
// has no line: its button already says so. One that needs the user says why and
// shows its button, so the same situation reads the same on every platform.
// Handles, IDs and secondary actions live in the dialog.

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
      <span className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-[11px] bg-white ring-1 ring-border-soft">
        <img src={logo} alt="" className={logoFills ? 'size-full' : 'size-6'} />
      </span>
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

/** Opening block of a connected platform's dialog. */
export function ConnectionHeader({ problem = false, title, children }: { problem?: boolean; title: string; children: ReactNode }) {
  return (
    <header className="flex items-start gap-3.5">
      {problem ? (
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-health-error-soft text-health-error">
          <AlertTriangle className="size-5" aria-hidden="true" />
        </span>
      ) : (
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-health-ok-soft text-health-ok">
          <Check className="size-5" aria-hidden="true" />
        </span>
      )}
      <div className="min-w-0 space-y-1">
        <h3 className="break-words font-serif text-[20px] font-semibold leading-tight text-text">{title}</h3>
        <p className="font-serif text-[14px] leading-relaxed text-text-muted">{children}</p>
      </div>
    </header>
  );
}

export function Fact({
  label,
  value,
  mono = false,
  wide = false,
  tone,
  title,
}: {
  label: string;
  value: string;
  title?: string;
  mono?: boolean;
  wide?: boolean;
  tone?: 'error';
}) {
  return (
    <div className={`min-w-0 border-border-soft px-3.5 py-3 ${wide ? 'col-span-2 border-t first:border-t-0' : 'even:border-l'}`}>
      <dt className="font-sans text-[11px] tracking-wide text-text-subtle">{label}</dt>
      <dd
        title={title}
        className={`mt-1 break-all ${mono ? 'font-mono text-[12px]' : 'font-serif text-[14px]'} ${tone === 'error' ? 'text-health-error' : 'text-text'}`}
      >
        {value}
      </dd>
    </div>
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
  const { dialogRef, titleId, isTopmostDialog } = useDialogFocus(true);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && isTopmostDialog()) onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, isTopmostDialog]);

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-stretch justify-center bg-page/70 backdrop-blur-sm md:items-center md:p-4"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex h-full w-full flex-col border-border bg-surface shadow-deep md:h-auto md:max-h-[88dvh] md:max-w-[34rem] md:rounded-sm md:border"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-border-soft px-5 py-2.5 md:px-6">
          <h2 id={titleId} className="font-sans text-[12px] font-medium uppercase tracking-[0.08em] text-text-muted">
            {platform}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label={`Close ${platform}`}
            className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-sm text-text-muted transition-colors hover:bg-surface-elevated hover:text-text disabled:opacity-40 md:size-8"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto px-5 py-6 md:px-6">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
