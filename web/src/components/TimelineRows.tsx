import { Bell, CircleDot, CirclePause, Lightbulb, UserPlus, Video, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Pressable } from '@/components/ui/button';
import { Turn } from '@/components/ui/disclosure';
import { linkVariants } from '@/components/ui/link';
import { cn } from '@/lib/utils';
import { clockHM, dateLabel, dateTimeFull } from '@/lib/format';
import type { ActivityFeedItem } from '@/lib/activity-feed';

// ---------------------------------------------------------------------------
// Timeline chrome shared across the Activity and Channels tabs — extracted
// from views/agents/conversation/SlackTimeline.tsx so the two consuming views
// (and AuditRows) stop reaching into a sibling view for presentation atoms.
// The Slack-style message rendering itself stays in SlackTimeline.tsx.
// ---------------------------------------------------------------------------

// The date chip on its own. Shared so the Activity tab's sticky/floating day
// header can render just the pill (no flanking rules): when the header is
// pinned and floating over scrolling content, the two hairline rules read as a
// divider cutting across the content. A lone centered pill (Slack-style) stays
// clean both pinned and at rest.
export function DayLabelPill({ iso }: { iso: string }) {
  return (
    <span className="type-label rounded-full border border-border-soft bg-surface px-2.5 py-0.5 text-text-subtle">
      {dateLabel(iso)}
    </span>
  );
}

export function DayDivider({ iso }: { iso: string }) {
  return (
    <div className="my-3 flex items-center gap-3">
      <span className="h-px flex-1 bg-border-soft" />
      <DayLabelPill iso={iso} />
      <span className="h-px flex-1 bg-border-soft" />
    </div>
  );
}

type SystemEvent = Extract<ActivityFeedItem, { kind: 'system-event' }>;

const SYSTEM_EVENT_ICON: Record<SystemEvent['eventKind'], LucideIcon> = {
  attention: Lightbulb,
  held: CirclePause,
  reminder: Bell,
  onboarding: UserPlus,
  linear: CircleDot,
  zoom: Video,
};

function SystemEventBody({ item }: { item: SystemEvent }) {
  const className = 'truncate type-ui text-text-muted';
  if (!item.href) return <span className={className}>{item.body}</span>;
  const link = linkVariants({ className });
  return item.href.startsWith('/')
    ? <Link to={item.href} className={link}>{item.body}</Link>
    : <a href={item.href} target="_blank" rel="noreferrer" className={link}>{item.body}</a>;
}

const rule = <span aria-hidden="true" className="hidden h-px w-8 shrink-0 bg-border-soft sm:block" />;

/** Something happened and nobody spoke: one small line in the middle of the timeline. */
export function EventLine({
  icon: Icon,
  label,
  at,
  failed = false,
  open,
  onToggle,
  children,
}: {
  icon: LucideIcon;
  label: string;
  /** When it happened. */
  at: string;
  failed?: boolean;
  /** With `onToggle`, the line opens to say more. */
  open?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
}) {
  const color = failed ? 'text-health-error' : 'text-text-subtle';
  const look = cn(
    'inline-flex max-w-[85%] items-center gap-1.5 rounded-full border bg-surface-raised px-2.5 py-0.5',
    failed ? 'border-health-error/40' : 'border-border-soft',
  );
  const line = (
    <>
      <Icon className={cn('size-3 shrink-0', color)} aria-hidden="true" />
      <span className={cn('shrink-0 type-label font-semibold', color)}>{label}</span>
      {onToggle && <Turn open={open === true} after className="size-3" />}
      {children}
      <span className="shrink-0 cursor-default type-meta text-text-subtle" title={dateTimeFull(at)}>
        {clockHM(at)}
      </span>
    </>
  );
  return (
    <div className="flex items-center justify-center gap-2.5 px-1 py-1.5">
      {rule}
      {onToggle ? (
        <Pressable onClick={onToggle} aria-expanded={open} className={cn(look, 'transition-colors hover:bg-surface-hover')}>
          {line}
        </Pressable>
      ) : (
        <span className={look}>{line}</span>
      )}
      {rule}
    </div>
  );
}

export function SystemEventRow({ item }: { item: SystemEvent }) {
  return (
    <EventLine icon={SYSTEM_EVENT_ICON[item.eventKind]} label={item.label} at={item.timestamp}>
      <SystemEventBody item={item} />
      {item.meta && (
        <span className={cn('min-w-0 shrink-[99] truncate type-meta text-text-subtle', item.eventKind === 'linear' && 'max-sm:hidden')}>· {item.meta}</span>
      )}
    </EventLine>
  );
}
