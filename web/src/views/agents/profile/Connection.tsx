import { createContext, useContext, type ReactNode } from 'react';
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

const logoSizes = {
  sm: { tile: 'size-8 rounded-md', mark: 'size-4.5' },
  default: { tile: 'size-11 rounded-lg', mark: 'size-6' },
  lg: { tile: 'size-14 rounded-lg', mark: 'size-8' },
};

function Logo({
  src,
  fills = false,
  size = 'default',
  className,
}: {
  src: string;
  fills?: boolean;
  size?: keyof typeof logoSizes;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'flex shrink-0 items-center justify-center overflow-hidden bg-white ring-1 ring-border-soft',
        logoSizes[size].tile,
        className,
      )}
    >
      <img src={src} alt="" className={fills ? 'size-full' : logoSizes[size].mark} />
    </span>
  );
}

const Beside = createContext(false);

/**
 * An agent's connections. A choice between places is a plain list, where each says what
 * it is for. Once the agent is in a team chat they are glanced at and seldom opened, so
 * they go `beside` each other where there is room, and one that isn't connected stands
 * back: it can wait. One list for both, so a dialog open in a row outlives the change.
 */
export function ConnectionList({ beside, children }: { beside: boolean; children: ReactNode }) {
  return (
    <Beside value={beside}>
      <div className={beside ? '@container/beside' : undefined}>
        <List className="@2xl/beside:mt-4 @2xl/beside:grid @2xl/beside:grid-cols-3 @2xl/beside:gap-x-10 @2xl/beside:divide-y-0">
          {children}
        </List>
      </div>
    </Beside>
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
  const beside = useContext(Beside);
  const troubled = notes.length > 0;
  const needsUser = connected && troubled;
  const quiet = connected && !needsUser;
  const verb = needsUser ? 'Review' : action;
  // A note already says how the connection is, and side by side the grey of the others
  // does; only a workspace, or a meeting, adds to it.
  const canWait = beside && !connected && !troubled && !loading;
  const line = connected ? workspace || (needsUser || beside ? undefined : 'Connected') : status;
  return (
    <li
      className={cn(
        'group relative flex items-center py-3.5',
        beside ? 'gap-3' : 'gap-4',
        // Side by side, what is wrong gets the width under the button too.
        '@2xl/beside:grid @2xl/beside:grid-cols-[auto_minmax(0,1fr)_auto] @2xl/beside:content-start @2xl/beside:gap-y-0',
        // Logos and buttons stand level, however much is under a name.
        '@2xl/beside:items-start @2xl/beside:pt-1.5 @2xl/beside:pb-0',
        // The hairline between two stands in the middle of the gap.
        '@2xl/beside:not-first:before:absolute @2xl/beside:not-first:before:inset-y-0 @2xl/beside:not-first:before:-left-5 @2xl/beside:not-first:before:w-px @2xl/beside:not-first:before:bg-border-soft/60',
      )}
    >
      <Logo
        src={logo}
        fills={logoFills}
        size={beside ? 'sm' : 'default'}
        className={canWait ? 'opacity-50 grayscale transition group-hover:opacity-100 group-hover:grayscale-0 group-has-focus-visible:opacity-100 group-has-focus-visible:grayscale-0' : undefined}
      />
      <div className={cn('min-w-0 flex-1', troubled ? '@2xl/beside:contents' : '@2xl/beside:-mt-1.5 @2xl/beside:min-h-11 @2xl/beside:content-center')}>
        <p className={cn('type-name font-medium @2xl/beside:self-center', canWait ? 'text-text-muted transition-colors group-hover:text-text group-has-focus-visible:text-text' : 'text-text')}>{label}</p>
        <p className="flex flex-wrap gap-x-2 break-words *:min-w-0 type-ui text-text-muted @2xl/beside:order-1 @2xl/beside:col-span-2 @2xl/beside:col-start-2">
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
          variant={quiet ? 'quiet' : canWait ? 'add' : primary ? 'default' : 'outline'}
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
      <PageHeading mark={<Logo src={logo} fills={logoFills} size="lg" />} title={title}>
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
