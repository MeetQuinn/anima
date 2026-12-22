import { useEffect, useRef } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { BellOff, ChevronLeft, ExternalLink, Loader2, Video } from 'lucide-react';
import { fetchAgentChannels, fetchAgentMessages } from '@/api/agents';
import { fetchZoomConversations, zoomStatusKey } from '@/api/zoom';
import { zoomConversationId } from '@/lib/zoom-activity';
import type { ZoomConversation } from '@shared/meeting';
import { ZoomConversationPane } from './ZoomConversationPane';
import { buildMessageFeed, type ActivityFeedItem } from '@/lib/activity-feed';
import { mergeLatestMessagePage } from '@/lib/activity-live-merge';
import { agentAvatarUrl, agentDisplayName } from '@/lib/agent-avatar';
import { initialOf } from '@/lib/avatars';
import { buildChannelThreadContext } from '@/lib/channel-threads';
import { dateKey, formatRelativeShort } from '@/lib/format';
import { queryKeys, refetchIntervals } from '@/lib/query-keys';
import { useAgents } from '@/hooks/useAgentDirectory';
import { useNow } from '@/hooks/useNow';
import {
  groupByAuthor,
  inboundAuthorName,
  inboundSlackUserId,
  isMessageItem,
  isRuntimePost,
  RUNTIME_AUTHOR,
  type Author,
} from '@/lib/message-model';
import { EmptyMessage } from '@/components/EmptyMessage';
import { DayDivider } from '@/components/TimelineRows';
import { MessageGroupRow } from '../conversation/SlackTimeline';
import { LinearActivityGroup } from '../activity/LinearActivityGroup';
import { useStickToBottom } from '../activity/useStickToBottom';
import type {
  AgentChannelSummary,
  AgentMessageHistoryPage,
  AgentMessageRecord,
  LinearSessionState,
  LinearSessionSummary,
  SlackChannelSummary,
} from '@shared/messages';

// Channel/DM title: a channel shows its `#` flush against the name (one token);
// a DM shows the bare handle (its avatar carries the "person" signal). A Linear
// session shows its issue key, then the issue title.
function ChannelTitle({ channel }: { channel: AgentChannelSummary }) {
  if (channel.platform === 'linear') {
    return (
      <>
        <span className="font-mono text-[12px] text-text-muted">{channel.issueKey ?? 'Linear'}</span>{' '}
        {channel.issueTitle ?? 'Linear session'}
      </>
    );
  }
  const name = channel.name ?? channel.id;
  if (channel.kind === 'dm') return <>{name}</>;
  return (
    <>
      <span className="text-text-subtle">#</span>
      {name}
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

const LINEAR_ORIGINS: Record<NonNullable<LinearSessionSummary['origin']>, string> = {
  delegation: 'Delegated',
  mention: 'Mentioned',
  agent: 'Started by the agent',
};

function LinearState({ session }: { session: LinearSessionSummary }) {
  const { label, color } = LINEAR_STATES[session.state];
  return <span className={color}>{label}</span>;
}

// DM counterpart avatar, with an initial-letter fallback when Slack has no image.
function DmAvatar({ channel, size = 'sm' }: { channel: SlackChannelSummary; size?: 'sm' | 'md' }) {
  const dim = size === 'md' ? 'h-6 w-6' : 'h-5 w-5';
  const initial = (channel.name ?? channel.id).trim().slice(0, 1).toUpperCase() || '?';
  if (channel.avatarUrl) {
    return (
      <img
        src={channel.avatarUrl}
        alt=""
        className={`${dim} shrink-0 rounded-full object-cover`}
        loading="lazy"
      />
    );
  }
  return (
    <span
      className={`${dim} flex shrink-0 items-center justify-center rounded-full bg-surface-raised text-[10px] font-medium text-text-subtle`}
      aria-hidden
    >
      {initial}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Master list row
// ---------------------------------------------------------------------------

type Conversation = AgentChannelSummary | {
  platform: 'zoom'; id: string; meeting: ZoomConversation; lastActivityAt: string;
};

function conversations(channels: AgentChannelSummary[], meetings?: ZoomConversation[]): Conversation[] {
  if (!meetings?.length) return channels;
  const rows: Conversation[] = [...channels];
  for (const meeting of meetings) {
    rows.push({
      platform: 'zoom', id: zoomConversationId(meeting.id), meeting,
      lastActivityAt: 'endedAt' in meeting ? meeting.endedAt : meeting.startedAt,
    });
  }
  const recency = (row: Conversation) => row.platform === 'zoom' && 'state' in row.meeting
    ? Infinity
    : row.lastActivityAt ? Date.parse(row.lastActivityAt) : 0;
  return rows.sort((left, right) => recency(right) - recency(left));
}

function ChannelRow({
  channel,
  active,
  now,
  onSelect,
}: {
  channel: Conversation;
  active: boolean;
  now: Date;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? 'true' : undefined}
      className={[
        'flex w-full items-center gap-2.5 border-l-2 px-4 py-2.5 text-left transition-colors',
        active
          ? 'border-accent bg-accent/5'
          : 'border-transparent hover:bg-surface-raised/40',
      ].join(' ')}
    >
      {channel.platform === 'zoom' ? (
        <span className="grid size-5 shrink-0 place-items-center rounded bg-[#2876eb] text-white">
          <Video className="size-3.5 fill-current" aria-hidden />
        </span>
      ) : channel.kind === 'dm' && <DmAvatar channel={channel} />}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-sans text-[13px] leading-tight text-text">
          {channel.platform === 'zoom' ? channel.meeting.title || 'Zoom meeting' : <ChannelTitle channel={channel} />}
        </span>
        {channel.platform === 'zoom' ? (
          <span className="block font-sans text-[10px] leading-tight text-text-subtle">
            {'state' in channel.meeting
              ? <span className="text-health-ok">On Zoom</span>
              : <>Zoom · {formatRelativeShort(channel.lastActivityAt, now)}</>}
          </span>
        ) : channel.platform === 'linear' ? (
          <span className="block font-sans text-[10px] leading-tight text-text-subtle">
            <LinearState session={channel} /> · {formatRelativeShort(channel.lastActivityAt, now)}
          </span>
        ) : channel.lastActivityAt && (
          <span className="block font-sans text-[10px] leading-tight text-text-subtle">
            {formatRelativeShort(channel.lastActivityAt, now)}
          </span>
        )}
      </span>
      {channel.platform === 'slack' && channel.status === 'muted' && (
        <BellOff className="h-3 w-3 shrink-0 text-text-subtle" aria-label="Muted" />
      )}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Channel-scoped author resolver. The Slack-style renderer itself lives in the
// shared `conversation/SlackTimeline` module (reused by the Activity tab); this
// closure is the single-channel binding — in a DM the inbound counterpart is
// fixed, so we reuse the channel's name + avatar so the byline and the
// master-list row agree.
// ---------------------------------------------------------------------------

function authorFor(item: ActivityFeedItem, channel: AgentChannelSummary, agent: Author): Author {
  if (isRuntimePost(item)) return RUNTIME_AUTHOR;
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
      initial: initialOf(dmName),
      isAgent: false,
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
    initial: initialOf(name),
    isAgent: false,
  };
}

// Linear session header: issue key, the title linking to the issue in Linear,
// then how the session began and its state.
function LinearSessionHeader({ session }: { session: LinearSessionSummary }) {
  const title = session.issueTitle ?? 'Linear session';
  return (
    <>
      <span className="flex min-w-0 flex-1 items-baseline gap-2 font-sans text-[13px] font-medium text-text">
        <span className="shrink-0 font-mono text-[12px] text-text-muted">{session.issueKey ?? 'Linear'}</span>
        {session.url ? (
          <a
            href={session.url}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open ${session.issueKey ?? 'the issue'} in Linear`}
            className="inline-flex min-w-0 items-baseline gap-1.5 underline-offset-2 hover:text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent"
          >
            <span className="truncate">{title}</span>
            <ExternalLink className="h-3 w-3 shrink-0 self-center text-text-subtle" aria-hidden />
          </a>
        ) : (
          <span className="truncate">{title}</span>
        )}
      </span>
      <span className="chrome shrink-0 text-[10px] uppercase tracking-[0.1em] text-text-subtle">
        {/* Narrow screens keep the state and give the title the room. */}
        {session.origin && <span className="hidden md:inline">{LINEAR_ORIGINS[session.origin]} · </span>}
        <LinearState session={session} />
      </span>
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
    initial: initialOf(agentSnapshot ? agentDisplayName(agentSnapshot) : agentId),
    isAgent: true,
  };

  // The history carries no refetchInterval and never goes stale on its own: an
  // infinite refetch re-fetches every loaded page, so a poll (or a focus, or a
  // remount) after a few Load older clicks cost one 200-row request per page.
  // The live probe below reads only the newest rows instead.
  // A Linear session's messages share its id as their thread; they live on the
  // issue's channel, which other sessions and comments share.
  const scope = channel.platform === 'linear' ? { thread: channel.id } : { channel: channel.id };
  const messagesKey = queryKeys.agentChannelMessages(agentId, channel.id);
  const messageQuery = useInfiniteQuery({
    queryKey: messagesKey,
    staleTime: Infinity,
    queryFn: ({ pageParam }) =>
      fetchAgentMessages(agentId, { before: pageParam, ...scope, limit: 200 }),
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
      const latest = await fetchAgentMessages(agentId, { ...scope, limit: LIVE_PAGE_LIMIT });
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
  const entries = Array.from(entryMap.values());

  const items = buildMessageFeed({ entries }).filter(isMessageItem);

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
    contentKey: `${messageQuery.data?.pages.length ?? 0}|${entries[0]?.messageId ?? ''}|${entries.length}`,
    onReachTop: noop,
  });

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-surface">
      {/* Detail header. Fixed h-11 on desktop so it lines up exactly with the
          master-list header across panes, regardless of DM avatar / muted-pill
          content. Mobile shows one pane at a time, so it takes the taller h-12
          instead: the back button gets a full 44px touch target. */}
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border-soft px-4 md:h-11 md:px-6">
        <button
          type="button"
          onClick={onBack}
          className="-ml-2 flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-sm text-text-muted transition-colors hover:bg-surface-raised/60 hover:text-text md:hidden"
          aria-label="Back to channel list"
        >
          <ChevronLeft className="h-5 w-5" aria-hidden />
        </button>
        {channel.kind === 'dm' && <DmAvatar channel={channel} size="md" />}
        {channel.platform === 'linear' ? (
          <LinearSessionHeader session={channel} />
        ) : (
          <span className="min-w-0 flex-1 truncate font-sans text-[13px] font-medium text-text">
            <ChannelTitle channel={channel} />
          </span>
        )}
        {channel.platform === 'slack' && channel.status === 'muted' && (
          <span className="chrome inline-flex items-center gap-1 text-[10px] uppercase tracking-[0.1em] text-text-subtle">
            <BellOff className="h-3 w-3" aria-hidden /> Muted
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
              <button
                type="button"
                onClick={() => void messageQuery.fetchNextPage()}
                disabled={messageQuery.isFetchingNextPage}
                className="chrome min-h-[44px] rounded-sm border border-border-soft px-4 py-1 text-[11px] text-text-muted transition-colors hover:text-text disabled:opacity-60 md:min-h-0 md:px-3"
              >
                {messageQuery.isFetchingNextPage ? 'Loading…' : 'Load older messages'}
              </button>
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
                {channel.platform === 'linear'
                  ? groupByAuthor(
                    dayItems,
                    (item) => authorFor(item, channel, agentAuthor),
                    (item) => ({ key: channel.id, ...('surface' in item ? { chip: item.surface } : {}) }),
                  ).map((group, gi) => (
                    <LinearActivityGroup
                      key={`${day}::${gi}`}
                      group={group}
                      agentId={agentId}
                      agentName={agentAuthor.name}
                    />
                  ))
                  : groupByAuthor(dayItems, (item) => authorFor(item, channel, agentAuthor)).map(
                    (group, gi) => (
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
  const [searchParams, setSearchParams] = useSearchParams();
  const now = useNow();
  const selectedId = searchParams.get('c');
  const directory = useAgents();
  const agent = directory.data?.find(a => a.id === agentId);
  const zoomEnabled = !!agentId && agent?.zoom?.enabled === true;
  const zoom = useQuery({
    queryKey: [...zoomStatusKey(agentId ?? ''), 'conversations'],
    queryFn: () => fetchZoomConversations(agentId!),
    enabled: zoomEnabled,
    refetchInterval: query => query.state.data?.some(meeting => 'state' in meeting) ? 1500 : 5000,
    gcTime: 0,
    retry: false,
  });

  const { data, isLoading, error } = useQuery({
    queryKey: queryKeys.agentChannels(agentId ?? ''),
    queryFn: () => fetchAgentChannels(agentId!),
    enabled: !!agentId,
    // The channel list is derived from local message history and changes
    // gradually. Keep it warm so re-entering the tab paints instantly from cache
    // and keep showing the old list while a refetch is in flight rather than
    // flashing the spinner.
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });

  const channels = conversations(data?.channels ?? [], zoomEnabled ? zoom.data : undefined);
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

  if (!agentId) return null;

  return (
    <div className="flex h-full overflow-hidden bg-surface">
      {/* Master list: full width on mobile, hidden once a channel is open */}
      <aside
        className={[
          'w-full shrink-0 flex-col overflow-y-auto border-border-soft md:flex md:w-64 md:border-r',
          selected ? 'hidden md:flex' : 'flex',
        ].join(' ')}
      >
        {/* h-12 on mobile / h-11 on desktop, mirroring the detail header so the
            two panes stay height-aligned on both surfaces. */}
        <div className="flex h-12 shrink-0 items-center border-b border-border-soft px-4 md:h-11">
          <span className="chrome text-[11px] font-medium uppercase tracking-[0.12em] text-text-muted">
            Conversations
          </span>
        </div>
        {data?.slackMembershipDegraded ? (
          <p className="border-b border-border-soft px-4 py-3 font-mono text-[11px] leading-relaxed text-text-muted">
            Couldn’t refresh Slack channels. This list may be incomplete.
          </p>
        ) : null}
        {zoomEnabled && zoom.isError && (
          <p role="status" className="px-4 py-2 font-sans text-[12px] text-health-warn-ink">Could not refresh Zoom meetings.</p>
        )}
        {error && (
          <p className="px-4 py-4 font-mono text-[11px] text-health-error">Could not load channels</p>
        )}
        {!channels.length && loading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-4 w-4 animate-spin text-text-subtle" aria-label="Loading channels" />
          </div>
        ) : !hasSelectableRows && !error && !zoom.isError && !data?.slackMembershipDegraded ? (
          <p className="px-4 py-6 font-serif italic text-[13px] text-text-subtle">
            No conversations yet.
          </p>
        ) : (
          channels.map((channel) => (
            <ChannelRow
              key={channel.id}
              channel={channel}
              active={channel.id === selectedId}
              now={now}
              onSelect={() => select(channel.id)}
            />
          ))
        )}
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
            <p className="max-w-prose font-serif italic text-[15px] text-text-subtle">
              This conversation isn’t available. The agent may have left it, or there’s no message
              history yet.{hasSelectableRows ? ' Pick one from the list to read it.' : ''}
            </p>
          </div>
        ) : hasSelectableRows ? (
          <div className="flex h-full items-center justify-center px-6 text-center">
            <p className="font-serif italic text-[15px] text-text-subtle">
              Select a conversation.
            </p>
          </div>
        ) : null}
      </section>
    </div>
  );
}
