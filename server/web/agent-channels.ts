import { defaultAgentRegistryService } from '../agents/agent.service.js';
import {
  memberChannelsResultForAgent,
  type MemberChannel,
  type MemberChannelResult,
} from '../inbox/member-channels.js';
import {
  listSubscriptionsForAgent,
  platformForSubscription,
  subscriptionStatus,
  type SubscriptionRecord,
} from '../inbox/subscription.service.js';
import { messageServiceForAgent } from '../messages/message.service.js';
import {
  resolveAvatarsForUsers,
  SLACK_USER_ID,
  type AvatarEnrichmentDeps,
} from './message-profiles.js';
import { LinearIdentityService } from '../linear/identity.service.js';
import type {
  AgentChannelListResponse,
  AgentChannelSummary,
  AgentMessageRecord,
  LinearIssueSummary,
  LinearSessionState,
  SlackChannelSummary,
} from '../../shared/messages.js';

export interface ChannelNameEnrichmentDeps {
  listMemberChannelsResult: (agentId: string) => Promise<MemberChannelResult>;
}

const defaultChannelNameDeps: ChannelNameEnrichmentDeps = {
  listMemberChannelsResult: async (agentId) => {
    const agent = await defaultAgentRegistryService.serviceFor(agentId).getConfig();
    return memberChannelsResultForAgent(agent);
  },
};

/** The latest record of an agent session, which sets its state, and how the session began. */
interface LinearSessionActivity {
  sessionId: string;
  origin?: LinearIssueSummary['origin'];
  at: string;
  direction: AgentMessageRecord['direction'];
  linearKind: AgentMessageRecord['linearKind'];
}

// What the records of one conversation say about it. Folding goes in the order
// records were appended and a later record's value replaces an earlier one,
// except that times and sessions compare by their own time. The folds of two
// log files join by the same rule.
interface ConversationFacts {
  platform: 'slack' | 'linear';
  lastActivityAt?: string;
  lastPostedAt?: string;
  // Slack
  name?: string;
  avatarUrl?: string;
  // DM only: the other person's Slack user id.
  counterpart?: string;
  // Linear
  issueKey?: string;
  issueTitle?: string;
  url?: string;
  // The issue's latest session.
  session?: LinearSessionActivity;
}

export type ConversationFold = Map<string, ConversationFacts>;

// Linear marks a session stale after 30 minutes without activity.
const LINEAR_STALE_AFTER_MS = 30 * 60_000;

// Session messages: the request that opened it, later prompts, and the agent's
// activities. Issue comments and notifications are not part of a session.
const LINEAR_SESSION_KINDS = new Set<AgentMessageRecord['linearKind']>([
  'delegation', 'mention', 'prompt', 'session', 'session-started', 'thought', 'elicitation', 'response', 'error',
]);

// Linear sets a session's state from its latest activity, whoever posted it: a
// question awaits input, a result completes it, an error (including the
// runtime's failure notice) fails it, anything else keeps it active until it
// goes quiet. Local receipts know about queued or running work and about Stop.
function linearSessionState(
  last: LinearSessionActivity,
  signal: 'stopped' | 'working' | undefined,
  now: number,
): LinearSessionState {
  if (signal === 'working') return 'active';
  if (signal === 'stopped') return 'stopped';
  if (last.direction === 'out') {
    if (last.linearKind === 'elicitation') return 'awaitingInput';
    if (last.linearKind === 'response') return 'complete';
    if (last.linearKind === 'error') return 'error';
  }
  return now - Date.parse(last.at) > LINEAR_STALE_AFTER_MS ? 'stale' : 'active';
}

const LINEAR_ORIGINS: Partial<Record<NonNullable<AgentMessageRecord['linearKind']>, LinearIssueSummary['origin']>> = {
  delegation: 'delegation', mention: 'mention', 'session-started': 'agent',
};

// An issue's row is about what people and the agent wrote on it, in a comment or
// in a session. A change nobody put in words and the runtime's own posts leave
// no activity time, and an issue with nothing else gets no row. The runtime's
// posts still set their session's state.
function linearFacts(message: AgentMessageRecord): ConversationFacts {
  const written = message.postedBy !== 'runtime' && message.linearKind !== 'notification';
  const sessionId = LINEAR_SESSION_KINDS.has(message.linearKind) ? message.threadTs?.trim() : undefined;
  // Records from before `issueKey` was stored still name the issue in their link.
  const issueKey = message.issueKey ?? /\/issue\/([A-Z0-9]+-\d+)/.exec(message.permalink ?? '')?.[1];
  const origin = message.linearKind && LINEAR_ORIGINS[message.linearKind];
  return {
    platform: 'linear',
    ...(written ? { lastActivityAt: message.timestamp } : {}),
    ...(written && message.direction === 'out' ? { lastPostedAt: message.timestamp } : {}),
    ...(issueKey ? { issueKey } : {}),
    ...(message.issueTitle ? { issueTitle: message.issueTitle } : {}),
    // A comment's link opens at the comment; the row opens the issue.
    ...(message.permalink ? { url: message.permalink.split('#')[0]! } : {}),
    ...(sessionId
      ? {
          session: {
            sessionId,
            ...(origin ? { origin } : {}),
            at: message.timestamp,
            direction: message.direction,
            linearKind: message.linearKind,
          },
        }
      : {}),
  };
}

function linearIssueSummary(
  id: string,
  facts: ConversationFacts & { lastActivityAt: string },
  signals: Map<string, 'stopped' | 'working'>,
  now: number,
): LinearIssueSummary {
  const { platform: _, session, ...known } = facts;
  return {
    id,
    platform: 'linear',
    kind: 'linear_issue',
    ...known,
    ...(session?.origin ? { origin: session.origin } : {}),
    ...(session ? { state: linearSessionState(session, signals.get(session.sessionId), now) } : {}),
  };
}

// Slack channel IDs are prefixed by kind: D = 1:1 DM, everything else (C public,
// G private/mpim) is a channel. Lets a DM that was muted as a subscription still
// render with the right kind.
function kindForChannelId(id: string): 'channel' | 'dm' {
  return id.startsWith('D') ? 'dm' : 'channel';
}

function laterOf(a: string | undefined, b: string | undefined): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b; // ISO-8601 strings compare lexicographically
}

function subscriptionActivityAt(subscription: SubscriptionRecord): string {
  return subscription.lastActivityAt ?? subscription.lastPostedAt ?? subscription.updatedAt;
}

function bestSubscriptionByChannel(subscriptions: SubscriptionRecord[]): Map<string, SubscriptionRecord> {
  const byChannel = new Map<string, SubscriptionRecord>();
  for (const subscription of subscriptions) {
    if (subscription.kind !== 'channel') continue;
    if (platformForSubscription(subscription) === 'feishu') continue;
    const existing = byChannel.get(subscription.channelId);
    if (!existing || subscriptionActivityAt(subscription) > subscriptionActivityAt(existing)) {
      byChannel.set(subscription.channelId, subscription);
    }
  }
  return byChannel;
}

function isSlackSurfaceMessage(message: AgentMessageRecord): boolean {
  if (message.platform && message.platform !== 'slack') return false;
  const id = message.channelId?.trim();
  return Boolean(id && !id.startsWith('oc_'));
}

function cleanChannelName(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('#')) return trimmed.slice(1);
  if (trimmed.startsWith('DM with @')) return trimmed.slice('DM with @'.length);
  if (trimmed.startsWith('DM with ')) return trimmed.slice('DM with '.length);
  if (trimmed.startsWith('@')) return trimmed.slice(1);
  return trimmed;
}

function displayNameForMessage(message: AgentMessageRecord, kind: 'channel' | 'dm'): string | undefined {
  if (kind === 'dm') {
    return cleanChannelName(message.dmHandle)
      ?? cleanChannelName(message.channelDisplayName)
      ?? cleanChannelName(message.actorHandle)
      ?? cleanChannelName(message.actorDisplayName)
      ?? cleanChannelName(message.actor);
  }
  return cleanChannelName(message.channelName) ?? cleanChannelName(message.channelDisplayName);
}

// A DM's avatar belongs to its counterpart: the sender of an inbound message, or
// `dmUserId` on an outbound one (the agent may have messaged first). Channels
// carry none, so opening the list never looks up arbitrary channel senders.
function slackFacts(message: AgentMessageRecord, id: string): ConversationFacts {
  const kind = kindForChannelId(id);
  const name = displayNameForMessage(message, kind);
  const inbound = message.direction === 'in';
  const counterpart = inbound ? message.actorUserId : message.dmUserId;
  return {
    platform: 'slack',
    lastActivityAt: message.timestamp,
    ...(inbound ? {} : { lastPostedAt: message.timestamp }),
    ...(name ? { name } : {}),
    ...(kind === 'dm' && inbound && message.actorAvatarUrl ? { avatarUrl: message.actorAvatarUrl } : {}),
    ...(kind === 'dm' && counterpart && SLACK_USER_ID.test(counterpart) ? { counterpart } : {}),
  };
}

// The session with the later record. How it began is on its first record only,
// so that carries over within one session and never from one to another.
function laterSession(
  known: LinearSessionActivity | undefined,
  next: LinearSessionActivity | undefined,
): LinearSessionActivity | undefined {
  if (!known || !next) return next ?? known;
  const [earlier, later] = next.at >= known.at ? [known, next] : [next, known];
  const origin = later.origin ?? (earlier.sessionId === later.sessionId ? earlier.origin : undefined);
  return origin ? { ...later, origin } : later;
}

function addFacts(fold: ConversationFold, id: string, facts: ConversationFacts): void {
  const known = fold.get(id);
  if (!known) {
    fold.set(id, facts);
    return;
  }
  const lastActivityAt = laterOf(known.lastActivityAt, facts.lastActivityAt);
  const lastPostedAt = laterOf(known.lastPostedAt, facts.lastPostedAt);
  const session = laterSession(known.session, facts.session);
  fold.set(id, {
    ...known,
    ...facts,
    ...(lastActivityAt ? { lastActivityAt } : {}),
    ...(lastPostedAt ? { lastPostedAt } : {}),
    ...(session ? { session } : {}),
  });
}

/** The conversations in a run of messages, given oldest first. */
export function foldConversations(messages: AgentMessageRecord[]): ConversationFold {
  const fold: ConversationFold = new Map();
  for (const message of messages) {
    const id = message.channelId?.trim();
    if (!id) continue;
    if (message.platform === 'linear') addFacts(fold, id, linearFacts(message));
    else if (isSlackSurfaceMessage(message)) addFacts(fold, id, slackFacts(message, id));
  }
  return fold;
}

function joinFolds(folds: ConversationFold[]): ConversationFold {
  const joined: ConversationFold = new Map();
  for (const fold of folds) {
    for (const [id, facts] of fold) addFacts(joined, id, facts);
  }
  return joined;
}

// Pure composition: the conversations in local message history plus active
// channel subscriptions. Subscriptions overlay muted/following status and
// activity timestamps, and channel subscriptions create rows for subscribed but
// quiet channels. Linear issues come from the same history, with local receipt
// signals for the state of their latest session.
export function composeChannelList(input: {
  memberChannels?: MemberChannel[];
  subscriptions: SubscriptionRecord[];
  conversations: ConversationFold;
  linearSignals?: Map<string, 'stopped' | 'working'>;
  now?: number;
}): AgentChannelListResponse {
  const byId = new Map<string, SlackChannelSummary>();
  const linearIssues: LinearIssueSummary[] = [];
  const now = input.now ?? Date.now();

  for (const [id, facts] of input.conversations) {
    const { lastActivityAt } = facts;
    if (facts.platform === 'linear') {
      // The earliest records name neither an issue nor a kind of session, so a
      // row for them would have nothing to say.
      const named = facts.issueKey ?? facts.issueTitle ?? facts.session;
      if (lastActivityAt && named) {
        linearIssues.push(linearIssueSummary(id, { ...facts, lastActivityAt }, input.linearSignals ?? new Map(), now));
      }
      continue;
    }
    const { platform, counterpart: _, ...known } = facts;
    byId.set(id, { id, kind: kindForChannelId(id), status: 'following', ...known, platform });
  }

  const subscriptionByChannel = bestSubscriptionByChannel(input.subscriptions);
  for (const [channelId, subscription] of subscriptionByChannel) {
    const channel = byId.get(channelId);
    if (channel) {
      channel.status = subscriptionStatus(subscription);
      channel.lastActivityAt = laterOf(channel.lastActivityAt, subscription.lastActivityAt);
      channel.lastPostedAt = laterOf(channel.lastPostedAt, subscription.lastPostedAt);
      continue;
    }
    const subscribedChannel: SlackChannelSummary = {
      id: channelId,
      platform: 'slack',
      kind: kindForChannelId(channelId),
      status: subscriptionStatus(subscription),
    };
    if (subscription.lastActivityAt) subscribedChannel.lastActivityAt = subscription.lastActivityAt;
    if (subscription.lastPostedAt) subscribedChannel.lastPostedAt = subscription.lastPostedAt;
    byId.set(channelId, subscribedChannel);
  }

  // Directory data decorates rows that already belong to this local-history +
  // subscription view. It never creates rows, so a Channels read does not turn
  // into a complete Slack membership inventory. Applying it last also replaces
  // stale names from old message records after a channel rename.
  for (const memberChannel of input.memberChannels ?? []) {
    const channel = byId.get(memberChannel.id);
    const name = cleanChannelName(memberChannel.name);
    if (channel?.kind === 'channel' && name) channel.name = name;
  }

  const label = (row: AgentChannelSummary) => (row.platform === 'linear' ? row.issueKey : row.name) ?? row.id;
  const channels = [...byId.values(), ...linearIssues].sort((a, b) => {
    const byActivity = (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? '');
    if (byActivity !== 0) return byActivity;
    return label(a).localeCompare(label(b));
  });
  return { channels };
}

// IO wrapper: fold the local message history, archives included, and read the
// subscription overlay (and Linear receipt signals when the history has Linear
// rows), then enrich only those rows. One cache-backed member-channel collection supplies
// current names without adding membership-only rows or issuing per-row lookups.
// DM avatars remain scoped to one resolver call per unique counterpart. Either
// enrichment may fail independently without breaking the local-history view;
// deps stay injectable so both boundaries are testable without real Slack IO.
export async function buildAgentChannelList(
  agentId: string,
  deps?: AvatarEnrichmentDeps,
  channelNameDeps: ChannelNameEnrichmentDeps = defaultChannelNameDeps,
): Promise<AgentChannelListResponse> {
  const [subscriptions, folds] = await Promise.all([
    listSubscriptionsForAgent(agentId),
    messageServiceForAgent(agentId).foldHistory('conversations', foldConversations),
  ]);
  const conversations = joinFolds(folds);
  const facts = [...conversations.values()];
  const [avatarByUser, memberChannelsResult, linearSignals] = await Promise.all([
    resolveAvatarsForUsers(agentId, facts.flatMap(({ counterpart }) => counterpart ?? []), deps),
    channelNameDeps.listMemberChannelsResult(agentId).catch(() => ({
      channels: [],
      degraded: true,
    })),
    // Receipts only refine the state; without them it comes from history alone.
    facts.some(({ platform }) => platform === 'linear')
      ? new LinearIdentityService(agentId).sessionReceiptSignals().catch(() => new Map<string, 'stopped' | 'working'>())
      : new Map<string, 'stopped' | 'working'>(),
  ]);

  const list = composeChannelList({
    memberChannels: memberChannelsResult.channels,
    subscriptions,
    conversations,
    linearSignals,
  });
  if (memberChannelsResult.degraded) list.slackMembershipDegraded = true;
  if (avatarByUser.size > 0) {
    for (const channel of list.channels) {
      if (channel.kind !== 'dm' || channel.avatarUrl) continue;
      const counterpart = conversations.get(channel.id)?.counterpart;
      const avatarUrl = counterpart ? avatarByUser.get(counterpart) : undefined;
      if (avatarUrl) channel.avatarUrl = avatarUrl;
    }
  }
  return list;
}
