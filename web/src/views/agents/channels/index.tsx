import { useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { BellOff, ChevronLeft, ExternalLink, Hash, UsersRound } from 'lucide-react';
import { fetchAgentChannels, fetchAgentMessages } from '@/api/agents';
import { fetchZoomConversations, zoomStatusKey } from '@/api/zoom';
import { zoomConversationId } from '@/lib/zoom-activity';
import { conversationName, filterConversations, groupDmPeople, type Conversation } from '@/lib/conversation-list';
import linearMark from '@/assets/connections/linear.svg';
import zoomMark from '@/assets/connections/zoom.svg';
import type { ZoomConversation } from '@shared/meeting';
import { ZoomConversationPane } from './ZoomConversationPane';
import { applyEdits, buildMessageFeed, type ActivityFeedItem } from '@/lib/activity-feed';
import { buildMessageConversationItems } from '@/lib/activity-timeline';
import { mergeLatestMessagePage } from '@/lib/activity-live-merge';
import { agentAvatarUrl, agentDisplayName } from '@/lib/agent-avatar';
import { buildChannelThreadContext } from '@/lib/channel-threads';
import { dateKey, dateTimeFull, formatRelativeShort } from '@/lib/format';
import { queryKeys, refetchIntervals } from '@/lib/query-keys';
import { useAgentColor, useAgents } from '@/hooks/useAgentDirectory';
import { useNow } from '@/hooks/useNow';
import {
  groupByAuthor,
  inboundAuthorName,
  inboundSlackUserId,
  isMessageItem,
  type Author,
} from '@/lib/message-model';
import { EmptyMessage } from '@/components/EmptyMessage';
import { Avatar } from '@/components/ui/avatar';
import { Button, IconButton } from '@/components/ui/button';
import { SearchField } from '@/components/ui/field';
import { linkVariants } from '@/components/ui/link';
import { Empty, InlineError, Loading } from '@/components/ui/notice';
import { SideRow } from '@/components/ui/side';
import { DayDivider, SystemEventRow } from '@/components/TimelineRows';
import { MessageGroupRow } from '../conversation/SlackTimeline';
import { useStickToBottom } from '../activity/useStickToBottom';
import type {
  AgentChannelSummary,
  AgentMessageHistoryPage,
  AgentMessageRecord,
  LinearSessionState,
  LinearIssueSummary,
  SlackChannelSummary,
} from '@shared/messages';

// A channel shows its `#` flush against the name (one token). People and
// meetings carry their own mark instead.
function ChannelTitle({ channel, self }: { channel: SlackChannelSummary; self?: string }) {
  const people = channel.kind === 'dm' || groupDmPeople(channel.name);
  return (
    <>
      {!people && <span className="text-text-subtle">#</span>}
      {conversationName(channel, self)}
    </>
  );
}

// Derived from Anima's own record (see LinearSessionState), so the labels follow
// Linear's names without claiming to be Linear's live value.
const LINEAR_STATES: Record<LinearSessionState, { label: string; color: string }> = {
  active: { label: 'Active', color: 'text-health-ok' },
  awaitingInput: { label: 'Awaiting input', color: 'text-health-warn-ink' },
  complete: { label: 'Complete', color: 'text-text-subtle' },
  error: { label: 'Error', color: 'text-health-error' },
  stale: { label: 'Stale', color: 'text-text-subtle' },
  stopped: { label: 'Stopped', color: 'text-text-subtle' },
};

const LINEAR_ORIGINS: Record<NonNullable<LinearIssueSummary['origin']>, string> = {
  delegation: 'Delegated',
  mention: 'Mentioned',
  agent: 'Started by the agent',
};

function LinearState({ state }: { state: LinearSessionState }) {
  const { label, color } = LINEAR_STATES[state];
  return <span className={color}>{label}</span>;
}

// Every conversation starts with a mark in the same slot: the person, the
// group, the channel's #, or the logo of the tool it happened in.
function ConversationMark({ conversation }: { conversation: Conversation }) {
  const slot = 'grid size-5 shrink-0 place-items-center';
  if (conversation.platform === 'zoom') return <img src={zoomMark} alt="Zoom" className="size-5 shrink-0 rounded-sm" />;
  if (conversation.platform === 'linear') {
    return <span className={slot}><img src={linearMark} alt="Linear" className="size-4" /></span>;
  }
  if (conversation.kind === 'dm') {
    return <Avatar src={conversation.avatarUrl} name={conversation.name ?? conversation.id} size={20} />;
  }
  return (
    <span className={`${slot} text-text-subtle`} aria-hidden>
      {groupDmPeople(conversation.name) ? <UsersRound className="size-4" /> : <Hash className="size-4" />}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Master list row
// ---------------------------------------------------------------------------

function conversations(channels: AgentChannelSummary[], meetings?: ZoomConversation[]): Conversation[] {
  if (!meetings?.length) return channels;
  const rows: Conversation[] = [...channels];
  for (const meeting of meetings) {
    rows.push({
      platform: 'zoom', kind: 'meeting', id: zoomConversationId(meeting.id), meeting,
      lastActivityAt: 'endedAt' in meeting ? meeting.endedAt : meeting.startedAt,
    });
  }
  const recency = (row: Conversation) => row.platform === 'zoom' && 'state' in row.meeting
    ? Infinity
    : row.lastActivityAt ? Date.parse(row.lastActivityAt) : 0;
  return rows.sort((left, right) => recency(right) - recency(left));
}

// The end of a row: when something last happened, or what is happening now and
// may want someone. A Linear issue's other states are in its header.
function RowStatus({ conversation, now }: { conversation: Conversation; now: Date }) {
  if (conversation.platform === 'zoom' && 'state' in conversation.meeting) {
    return <span className="text-health-ok">On Zoom</span>;
  }
  const state = conversation.platform === 'linear' ? conversation.state : undefined;
  if (state === 'active' || state === 'awaitingInput' || state === 'error') return <LinearState state={state} />;
  if (!conversation.lastActivityAt) return null;
  return (
    <span className="text-text-subtle" title={dateTimeFull(conversation.lastActivityAt)}>
      {formatRelativeShort(conversation.lastActivityAt, now).replace(' ago', '')}
    </span>
  );
}

function ConversationRow({ conversation, self, active, now, onSelect }: {
  conversation: Conversation; self?: string; active: boolean; now: Date; onSelect: () => void;
}) {
  const muted = conversation.platform === 'slack' && conversation.status === 'muted';
  return (
    <SideRow active={active} onClick={onSelect}>
      <ConversationMark conversation={conversation} />
      <span className="min-w-0 flex-1 truncate type-ui text-text">{conversationName(conversation, self)}</span>
      {muted && <BellOff className="size-3.5 shrink-0 text-text-subtle" aria-label="Muted" />}
      <span className="shrink-0 type-meta"><RowStatus conversation={conversation} now={now} /></span>
    </SideRow>
  );
}

// ---------------------------------------------------------------------------
// Channel-scoped author resolver. The Slack-style renderer itself lives in the
// shared `conversation/SlackTimeline` module (reused by the Activity tab); this
// closure is the single-channel binding — in a DM the inbound counterpart is
// fixed, so we reuse the channel's name + avatar so the byline and the
// master-list row agree.
// ---------------------------------------------------------------------------

// A change nobody said in words: it takes no byline, and it ends the group before it.
const EVENT_AUTHOR: Author = { key: 'event', name: '' };

function authorFor(item: ActivityFeedItem, channel: AgentChannelSummary, agent: Author): Author {
  if (item.kind === 'system-event') return EVENT_AUTHOR;
  if (item.kind !== 'message-in') return agent;
  const name = inboundAuthorName(item.message);
  // In a DM the counterpart is fixed — reuse the row's resolved name + avatar so
  // the byline and the master-list row agree.
  if (channel.kind === 'dm') {
    const dmName = channel.name ?? name;
    return {
      key: `dm:${channel.id}`,
      name: dmName,
      ...(channel.avatarUrl ? { avatarUrl: channel.avatarUrl } : {}),
    };
  }
  const uid = inboundSlackUserId(item.message);
  return {
    key: `in:${uid ?? name}`,
    name,
    // Sender's real Slack avatar when resolved by the /messages enrichment
    // (same source as the Activity tab, so avatars are identical across both);
    // falls back to the initial when absent.
    ...(item.avatarUrl ? { avatarUrl: item.avatarUrl } : {}),
  };
}

// Linear issue header: its key, the title linking to it in Linear, then how the
// agent's latest session on it began and where that stands. An issue with only
// comments has no session.
function LinearIssueHeader({ issue }: { issue: LinearIssueSummary }) {
  const title = issue.issueTitle ?? (issue.issueKey ? 'Linear issue' : 'Linear session');
  return (
    <>
      <span className="flex min-w-0 flex-1 items-baseline gap-2 type-ui font-medium text-text">
        <span className="shrink-0 type-code text-text-muted">{issue.issueKey ?? 'Linear'}</span>
        {issue.url ? (
          <a
            href={issue.url}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open ${issue.issueKey ?? 'the issue'} in Linear`}
            className={linkVariants({ className: 'inline-flex min-w-0 items-baseline gap-1.5' })}
          >
            <span className="truncate">{title}</span>
            <ExternalLink className="size-3.5 shrink-0 self-center text-text-subtle" aria-hidden />
          </a>
        ) : (
          <span className="truncate">{title}</span>
        )}
      </span>
      {issue.state && (
        <span className="type-label shrink-0 text-text-subtle">
          {/* Narrow screens keep the state and give the title the room. */}
          {issue.origin && <span className="hidden md:inline">{LINEAR_ORIGINS[issue.origin]} · </span>}
          <LinearState state={issue.state} />
        </span>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Detail pane: one channel's conversation. Fetches this channel's history
// server-side (scoped via ?channel=), so paging loads only this conversation
// rather than the whole agent stream filtered client-side. Reuses the shared
// message-feed normalization and Slack-style renderer. One unified timeline
// (no inbox/outbox split — the direction split isn't meaningful per channel).
// ---------------------------------------------------------------------------

type ChannelMessageData = InfiniteData<AgentMessageHistoryPage, string | undefined>;

// Rows per live-probe read. New rows beyond this between two polls show up as a
// gap, and a gap re-fetches the history.
const LIVE_PAGE_LIMIT = 50;

function noop() {}

function ConversationPane({
  agentId,
  channel,
  onBack,
}: {
  agentId: string;
  channel: AgentChannelSummary;
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  // The agent's own avatar/name byline its outbound messages, Slack-style.
  const agentsQuery = useAgents();
  const agentSnapshot = agentsQuery.data?.find((a) => a.id === agentId);
  const agentAuthor: Author = {
    key: 'agent',
    name: agentSnapshot ? agentDisplayName(agentSnapshot) : agentId,
    ...(agentAvatarUrl(agentSnapshot) ? { avatarUrl: agentAvatarUrl(agentSnapshot)! } : {}),
    color: useAgentColor(agentId),
  };

  // The history carries no refetchInterval and never goes stale on its own: an
  // infinite refetch re-fetches every loaded page, so a poll (or a focus, or a
  // remount) after a few Load older clicks cost one 200-row request per page.
  // The live probe below reads only the newest rows instead.
  const messagesKey = queryKeys.agentChannelMessages(agentId, channel.id);
  const messageQuery = useInfiniteQuery({
    queryKey: messagesKey,
    staleTime: Infinity,
    queryFn: ({ pageParam }) =>
      fetchAgentMessages(agentId, { before: pageParam, channel: channel.id, limit: 200 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  // Live tail, the same merge as the Activity tab's message probe: fetch this
  // channel's newest rows and fold them into the cached pages (an unchanged
  // poll keeps the same cache reference, so nothing re-renders). More new rows
  // than one probe page, or a first load that failed, re-fetches the history.
  // The server's forward (`after`) read is agent-wide, so this always reads the
  // newest page. Nothing reads the probe's result, so its polls never re-render.
  useQuery({
    queryKey: queryKeys.agentChannelLive(agentId, channel.id),
    enabled: !messageQuery.isPending,
    refetchInterval: refetchIntervals.agentActivities,
    queryFn: async () => {
      const latest = await fetchAgentMessages(agentId, { channel: channel.id, limit: LIVE_PAGE_LIMIT });
      const state = queryClient.getQueryState(messagesKey);
      // A history fetch in flight builds its result from the pages it started
      // with, so a merge now would vanish when it lands; the next poll merges.
      if (state?.fetchStatus === 'fetching') return 0;
      const prev = queryClient.getQueryData<ChannelMessageData>(messagesKey);
      if (!prev) {
        if (state?.status === 'error') void queryClient.invalidateQueries({ queryKey: messagesKey, exact: true });
        return 0;
      }
      const merged = mergeLatestMessagePage(prev, latest);
      if (merged.changed) queryClient.setQueryData<ChannelMessageData>(messagesKey, merged.data);
      if (merged.gap) void queryClient.invalidateQueries({ queryKey: messagesKey, exact: true });
      return merged.added + merged.replaced;
    },
  });

  // Merge loaded pages and dedupe. The server already scopes to this channel, so
  // no client-side channel filter is needed. The React Compiler memoizes these
  // derived values; manual useMemo here fights its analysis
  // (preserve-manual-memoization), so keep them plain.
  const entryMap = new Map<string, AgentMessageRecord>();
  for (const page of messageQuery.data?.pages ?? []) {
    for (const entry of page.entries ?? []) entryMap.set(entry.messageId, entry);
  }
  const entries = applyEdits(Array.from(entryMap.values()));

  // On Linear issues also change without anyone writing; Activity tells the two apart.
  const items = channel.platform === 'linear'
    ? buildMessageConversationItems({ entries }, { insideIssue: true })
    : buildMessageFeed({ entries }).filter(isMessageItem);

  // Thread legibility: a parent lookup (for a reply's "↳ re:" back-reference)
  // and a reply count per thread-starter (the quiet "N replies" scent), derived
  // from the loaded records. See channel-threads.ts for the exactness rationale.
  const threadContext = channel.platform === 'slack'
    ? buildChannelThreadContext(entries, {
      agentName: agentAuthor.name,
      channelKind: channel.kind,
      ...(channel.name ? { channelName: channel.name } : {}),
    })
    : undefined;

  const byDayMap = new Map<string, ActivityFeedItem[]>();
  for (const item of items) {
    const k = dateKey(item.timestamp);
    let list = byDayMap.get(k);
    if (!list) {
      list = [];
      byDayMap.set(k, list);
    }
    list.push(item);
  }
  const byDay = Array.from(byDayMap.entries()).sort(([a], [b]) => a.localeCompare(b));

  const loading = messageQuery.isLoading;

  // Scroll position has one owner, the Activity timeline's controller: it
  // settles to the newest message on open, follows new messages only while the
  // reader is at the bottom, and keeps the viewport still when Load older
  // prepends a page. Older history loads from the button, not on reaching the top.
  const { revealed } = useStickToBottom({
    containerRef: scrollContainerRef,
    contentRef,
    feedKey: `${agentId}:${channel.id}`,
    settling: loading,
    isFetchingOlder: messageQuery.isFetchingNextPage,
    contentKey: `${messageQuery.data?.pages.length ?? 0}|${entries[0]?.messageId ?? ''}|${entryMap.size}`,
    onReachTop: noop,
  });

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-surface">
      {/* Detail header. Fixed h-11 on desktop so it lines up exactly with the
          master-list header across panes, regardless of DM avatar / muted-pill
          content. Mobile shows one pane at a time, so it takes the taller h-12
          instead: the back button gets a full 44px touch target. */}
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border-soft px-4 md:h-11 md:px-6">
        <IconButton icon={ChevronLeft} label="Back to channel list" onClick={onBack} className="-ml-3 md:hidden" />
        {(channel.platform === 'linear' || channel.kind === 'dm' || groupDmPeople(channel.name)) && <ConversationMark conversation={channel} />}
        {channel.platform === 'linear' ? (
          <LinearIssueHeader issue={channel} />
        ) : (
          <span className="min-w-0 flex-1 truncate type-ui font-medium text-text">
            <ChannelTitle channel={channel} self={agentSnapshot?.slack?.botHandle} />
          </span>
        )}
        {channel.platform === 'slack' && channel.status === 'muted' && (
          <span className="type-label inline-flex items-center gap-1 text-text-subtle">
            <BellOff className="size-3.5" aria-hidden /> Muted
          </span>
        )}
      </div>

      {/* Conversation. `overflow-anchor: none`: every scroll write is the
          controller's, and it stays hidden until the first settle. */}
      <div
        ref={scrollContainerRef}
        className={`flex-1 overflow-x-hidden overflow-y-auto [overflow-anchor:none] px-4 pt-3 pb-8 transition-opacity duration-200 ease-out motion-reduce:transition-none md:px-6 md:pt-4 ${
          revealed ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <div ref={contentRef}>
          {messageQuery.hasNextPage && (
            <div className="flex justify-center pb-2">
              <Button
                variant="outline"
                size="row"
                onClick={() => void messageQuery.fetchNextPage()}
                disabled={messageQuery.isFetchingNextPage}
              >
                {messageQuery.isFetchingNextPage ? 'Loading…' : 'Load older messages'}
              </Button>
            </div>
          )}
          {items.length === 0 ? (
            <EmptyMessage>
              {loading ? 'Loading conversation…' : 'No messages yet.'}
            </EmptyMessage>
          ) : (
            byDay.map(([day, dayItems]) => (
              <div key={day}>
                <DayDivider iso={dayItems[0]!.timestamp} />
                {groupByAuthor(dayItems, (item) => authorFor(item, channel, agentAuthor)).map((group, gi) =>
                  group.author === EVENT_AUTHOR ? (
                    group.items.map(({ item, key }) =>
                      item.kind === 'system-event' && <SystemEventRow key={`${day}::${gi}::${key}`} item={item} />)
                  ) : (
                    <MessageGroupRow
                      key={`${day}::${gi}`}
                      group={group}
                      agentId={agentId}
                      threadContext={threadContext}
                    />
                  ),
                )}
              </div>
            ))
          )}
          <div className="h-2" />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Channels view: master-detail. Selected channel lives in the URL (?c=) so the
// browser back button drives the mobile list↔detail drill for free.
// ---------------------------------------------------------------------------

export default function Channels() {
  const { agentId } = useParams<{ agentId: string }>();
  // Keyed, so a search or the last agent's rows never carry over to the next agent.
  return agentId ? <ChannelsContent key={agentId} agentId={agentId} /> : null;
}

function ChannelsContent({ agentId }: { agentId: string }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const now = useNow();
  const selectedId = searchParams.get('c');
  const directory = useAgents();
  const agent = directory.data?.find(a => a.id === agentId);
  const zoomEnabled = agent?.zoom?.enabled === true;
  const zoom = useQuery({
    queryKey: [...zoomStatusKey(agentId), 'conversations'],
    queryFn: () => fetchZoomConversations(agentId),
    enabled: zoomEnabled,
    refetchInterval: query => query.state.data?.some(meeting => 'state' in meeting) ? 1500 : 5000,
    gcTime: 0,
    retry: false,
  });

  const { data, isLoading, error } = useQuery({
    queryKey: queryKeys.agentChannels(agentId),
    queryFn: () => fetchAgentChannels(agentId),
    // The channel list is derived from local message history and changes
    // gradually. Keep it warm so re-entering the tab paints instantly from cache.
    staleTime: 30_000,
  });

  const [filter, setFilter] = useState('');
  const self = agent?.slack?.botHandle;
  const channels = conversations(data?.channels ?? [], zoomEnabled ? zoom.data : undefined);
  const shown = filterConversations(channels, filter, self);
  const selected = channels.find((c) => c.id === selectedId);
  const loading = isLoading || directory.isLoading || zoom.isLoading;
  const firstChannelId = loading ? undefined : channels[0]?.id;
  // The detail pane may never instruct an action that has no object. The list on
  // the left is the single surface that tells the state story (empty, degraded,
  // failed, still loading); the detail pane only offers "pick one" when there is
  // in fact one to pick. Note this is deliberately a property of the rendered
  // rows, not of any one state: "rows haven't arrived yet" is not "zero rows",
  // and any future filter or search that empties the list lands under the same
  // guard for free.
  const hasSelectableRows = channels.length > 0;

  // On desktop, auto-open the most recent channel (the list is sorted by recency)
  // instead of resting on the empty state. Mobile keeps the list-first drill so
  // the membership list, the whole point of the tab, is what you land on.
  useEffect(() => {
    if (selectedId || !firstChannelId) return;
    if (!window.matchMedia('(min-width: 768px)').matches) return;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('c', firstChannelId);
        return next;
      },
      { replace: true },
    );
  }, [selectedId, firstChannelId, setSearchParams]);

  function select(id: string | null) {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id) next.set('c', id);
        else next.delete('c');
        return next;
      },
      { replace: false },
    );
  }

  return (
    <div className="flex h-full overflow-hidden bg-surface">
      {/* Master list: full width on mobile, hidden once a channel is open */}
      <aside
        className={[
          'w-full shrink-0 flex-col border-border-soft bg-surface-sunken/70 md:flex md:w-80 md:border-r',
          selected ? 'hidden md:flex' : 'flex',
        ].join(' ')}
      >
        <SearchField label="Search conversations" value={filter} onChange={setFilter} className="mx-2 mt-2" />
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {data?.slackMembershipDegraded ? (
          <p className="px-2.5 py-2 type-ui text-health-warn-ink">
            Couldn’t refresh Slack channels. This list may be incomplete.
          </p>
        ) : null}
        {zoomEnabled && zoom.isError && (
          <p role="status" className="px-2.5 py-2 type-ui text-health-warn-ink">Couldn’t refresh Zoom meetings.</p>
        )}
        {error && <InlineError className="px-2.5 py-2">Couldn’t load channels.</InlineError>}
        {!channels.length && loading ? (
          <Loading label="Loading channels" />
        ) : !hasSelectableRows && !error && !zoom.isError && !data?.slackMembershipDegraded ? (
          <Empty className="px-2.5 py-2">No conversations yet.</Empty>
        ) : (
          shown.map((conversation) => (
            <ConversationRow
              key={conversation.id}
              conversation={conversation}
              self={self}
              active={conversation.id === selectedId}
              now={now}
              onSelect={() => select(conversation.id)}
            />
          ))
        )}
        {hasSelectableRows && !shown.length && (
          <Empty className="px-2.5 py-2">No conversation matches “{filter.trim()}”.</Empty>
        )}
        </div>
      </aside>

      {/* Detail: hidden on mobile until a channel is selected */}
      <section
        className={[
          'min-w-0 flex-1 flex-col overflow-hidden',
          selected ? 'flex' : 'hidden md:flex',
        ].join(' ')}
      >
        {selected?.platform === 'zoom' ? (
          <ZoomConversationPane
            key={selected.id}
            agentId={agentId}
            agentName={agent ? agentDisplayName(agent) : agentId}
            avatarUrl={agentAvatarUrl(agent)}
            meeting={selected.meeting}
            onBack={() => select(null)}
          />
        ) : selected ? (
          <ConversationPane
            agentId={agentId}
            channel={selected}
            onBack={() => select(null)}
          />
        ) : loading ? null : selectedId ? (
          // Deep-linked (e.g. from an Activity surface chip) to a channel that
          // isn't in the membership list — the agent may have left it, or it's a
          // surface with no Channels detail target. Stay honest rather than
          // silently resting on the first channel.
          <div className="flex h-full items-center justify-center px-6 text-center">
            <Empty className="max-w-prose">
              This conversation isn’t available. The agent may have left it, or there’s no message
              history yet.{hasSelectableRows ? ' Pick one from the list to read it.' : ''}
            </Empty>
          </div>
        ) : hasSelectableRows ? (
          <div className="flex h-full items-center justify-center px-6 text-center">
            <Empty>Select a conversation.</Empty>
          </div>
        ) : null}
      </section>
    </div>
  );
}
