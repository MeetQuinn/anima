import { memo } from 'react';
import { ArrowDownLeft, ArrowUpRight, CircleAlert, MessageCircle, MessageCircleQuestion, MoreHorizontal } from 'lucide-react';
import type { ActivityFeedItem } from '@/lib/activity-feed';
import { isRuntimePost, type MessageGroup } from '@/lib/message-model';
import { clockHM, dateTimeFull } from '@/lib/format';
import { MessageBody, messageGroupRowPropsEqual } from '../conversation/SlackTimeline';

function eventDisplay(item: ActivityFeedItem, agentName?: string) {
  const kind = item.kind === 'message-in' ? item.message.linearKind : item.kind === 'message-out' ? item.linearKind : undefined;
  switch (kind) {
    case 'mention': return { label: agentName ? `mentioned ${agentName}` : 'mentioned the agent', Icon: ArrowDownLeft, color: 'text-activity-inbound' };
    case 'session': return { label: 'sent a session message', Icon: MessageCircle, color: 'text-text-muted' };
    case 'session-started': return { label: 'opened a work session', Icon: MessageCircle, color: 'text-text-muted' };
    case 'notification': return { label: 'sent an update', Icon: MessageCircle, color: 'text-text-muted' };
    case 'delegation': return { label: 'delegated', Icon: ArrowDownLeft, color: 'text-activity-inbound' };
    case 'comment': return { label: 'commented', Icon: MessageCircle, color: 'text-activity-inbound' };
    case 'prompt': return { label: 'followed up', Icon: ArrowDownLeft, color: 'text-activity-inbound' };
    case 'thought': return { label: isRuntimePost(item) ? 'posted a status' : 'shared a progress update', Icon: MoreHorizontal, color: 'text-text-muted' };
    case 'elicitation': return { label: 'asked a question', Icon: MessageCircleQuestion, color: 'text-health-warn-ink' };
    case 'response': return { label: 'sent a result', Icon: ArrowUpRight, color: 'text-health-ok' };
    case 'error': return { label: 'reported an error', Icon: CircleAlert, color: 'text-health-error' };
  }
  return { label: item.kind === 'message-in' ? 'sent a message' : 'replied', Icon: item.kind === 'message-in' ? ArrowDownLeft : ArrowUpRight, color: 'text-text-muted' };
}

type Props = { group: MessageGroup; agentId: string; agentName?: string };
export const LinearActivityGroup = memo(LinearActivityGroupImpl, (previous: Props, next: Props) =>
  previous.agentName === next.agentName && messageGroupRowPropsEqual(previous, next));

function LinearActivityGroupImpl({ group, agentId, agentName }: Props) {
  const surface = group.surface!;
  return (
    <section className="my-2 font-sans">
      <div>
        {group.items.map(({ item, key }, index) => {
          const { label, Icon, color } = eventDisplay(item, agentName);
          const delegation = item.kind === 'message-in' && item.message.linearKind === 'delegation';
          return <div key={key} className="grid grid-cols-[36px_minmax(0,1fr)] gap-x-3 sm:grid-cols-[44px_minmax(0,1fr)]">
            <time dateTime={item.timestamp} title={dateTimeFull(item.timestamp)} className="pt-1 text-right font-mono text-[10px] text-text-subtle">{clockHM(item.timestamp)}</time>
            <div className={`relative min-w-0 border-l border-border-soft pl-4 ${index === group.items.length - 1 ? 'pb-1' : 'pb-4'}`}>
              <span aria-hidden className="absolute -left-[3px] top-1.5 h-[5px] w-[5px] rounded-full bg-border-strong ring-[3px] ring-surface" />
              <div className="mb-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] leading-5">
                <span className="font-semibold text-text">{group.author.name}</span>
                <Icon className={`h-3.5 w-3.5 ${color}`} aria-hidden />
                <span className={color}>{label}{delegation && agentName ? ` to ${agentName}` : ''}</span>
                {!surface.issueKey && <span className="text-[11px] text-text-subtle">· {surface.issueTitle ?? surface.label}</span>}
              </div>
              <MessageBody item={item} agentId={agentId} />
            </div>
          </div>;
        })}
      </div>
    </section>
  );
}
