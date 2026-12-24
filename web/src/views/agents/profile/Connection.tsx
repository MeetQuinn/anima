import { useContext, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';

import { Button, coversRow, onHover } from '@/components/ui/button';
import { Dialog, DialogHeader } from '@/components/ui/dialog';
import { OwnPage, PageHeading } from '@/components/ui/steps';
import { cn } from '@/lib/utils';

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
      className={`flex shrink-0 items-center justify-center overflow-hidden bg-white ring-1 ring-border-soft ${large ? 'size-14 rounded-lg' : 'size-11 rounded-lg'}`}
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
    <li className="group relative flex items-center gap-4 py-3.5">
      <Logo src={logo} fills={logoFills} />
      <div className="min-w-0 flex-1">
        <p className="type-name font-medium text-text">{label}</p>
        <p className="flex flex-wrap gap-x-2 break-words type-ui text-text-muted">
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
        <Button
          variant={quiet ? 'quiet' : primary ? 'default' : 'outline'}
          aria-haspopup="dialog"
          aria-label={`${verb} ${label}`}
          onClick={onAction}
          className={cn(
            coversRow,
            quiet
              ? cn(onHover, 'not-data-disabled:hover:bg-transparent')
              : primary
                ? 'group-hover:bg-text/85'
                : 'group-hover:bg-surface-hover',
          )}
        >
          {verb}
        </Button>
      )}
    </li>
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
          <h3 className="break-words type-title text-text">{title}</h3>
          {children && <div className="mt-0.5 type-ui text-text-muted">{children}</div>}
        </div>
      </div>
    </DialogHeader>
  );
}

/** What can be done to the connection itself, under everything else. */
export function ConnectionFooter({ children }: { children: ReactNode }) {
  return <footer className="flex flex-wrap items-center gap-2">{children}</footer>;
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
    <Dialog title={platform} hideTitle busy={busy} closeLabel={`Close ${platform}`} onClose={onClose}>
      {children}
    </Dialog>
  );
}
