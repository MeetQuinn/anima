import { useContext, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';

import { RowButton } from '@/components/ui/button';
import { Dialog, DialogHeader } from '@/components/ui/dialog';
import { List } from '@/components/ui/rows';
import { OwnPage, PageHeading } from '@/components/ui/steps';
import { cn } from '@/lib/utils';

// Every platform an agent is reachable on (Slack, Feishu, Linear, Zoom) is one
// row with the same anatomy: the platform's own logo and name, one line on where
// it is connected, and a single action that opens the platform's dialog. A
// connected row stays quiet and ends in an icon. One that isn't connected never
// says so: its button already does. Where the user is choosing a place, it says
// what the agent can do there. One that needs the user says why and shows its
// button, so the same situation reads the same on every platform.
// Handles, IDs and secondary actions live in the dialog.

function Logo({ src, fills = false, large = false }: { src: string; fills?: boolean; large?: boolean }) {
  return (
    <span
      className={cn(
        'flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white ring-1 ring-border-soft',
        large ? 'size-14' : 'size-11 in-data-beside:size-8 in-data-beside:rounded-md',
      )}
    >
      <img
        src={src}
        alt=""
        className={fills ? 'size-full' : large ? 'size-8' : 'size-6 in-data-beside:size-4.5'}
      />
    </span>
  );
}

/**
 * What an agent has once it is in a team chat: glanced at, seldom opened. Side by side
 * where there is room, else one under the other. A choice between places is a `List`,
 * where each says what it is for.
 */
export function ConnectionsBeside({ children }: { children: ReactNode }) {
  return (
    <div className="@container/beside">
      <List
        data-beside
        className="@2xl/beside:mt-4 @2xl/beside:grid @2xl/beside:grid-cols-3 @2xl/beside:divide-x @2xl/beside:divide-y-0"
      >
        {children}
      </List>
    </div>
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
    <li
      className={cn(
        'group relative flex items-center gap-4 py-3.5 in-data-beside:gap-3',
        // Side by side, what is wrong gets the width under the button too.
        '@2xl/beside:grid @2xl/beside:grid-cols-[auto_minmax(0,1fr)_auto] @2xl/beside:content-start @2xl/beside:gap-y-0 @2xl/beside:px-5 @2xl/beside:py-0 @2xl/beside:first:pl-0 @2xl/beside:last:pr-0',
        // Its button and logo stand level with the ones beside it.
        needsUser && '@2xl/beside:pt-1.5',
      )}
    >
      <Logo src={logo} fills={logoFills} />
      <div className={cn('min-w-0 flex-1', needsUser ? '@2xl/beside:contents' : '@2xl/beside:min-h-11 @2xl/beside:content-center')}>
        <p className="type-name font-medium text-text">{label}</p>
        <p className="flex flex-wrap gap-x-2 break-words type-ui text-text-muted @2xl/beside:order-1 @2xl/beside:col-span-2 @2xl/beside:col-start-2">
          {line && <span>{line}</span>}
          {notes.map((note) => (
            <span key={note.text} className={note.tone === 'error' ? 'text-health-error' : 'text-health-warn-ink'}>
              {note.text}
            </span>
          ))}
        </p>
      </div>
      {!loading && (
        <RowButton
          verb={verb}
          of={label}
          variant={quiet ? 'quiet' : primary ? 'default' : 'outline'}
          onClick={onAction}
        />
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
