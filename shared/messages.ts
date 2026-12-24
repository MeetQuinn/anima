// API contract types for the agent communication ledger.
// `messages` is the long-lived inbox/outbox view. Runtime wake queue remains
// the active work queue, and activity remains the audit/debug log.

export type AgentMessageDirection = 'in' | 'out';

export type AgentMessageKind =
  | 'choice_response'
  | 'file'
  | 'message'
  | 'onboarding'
  | 'reaction'
  | 'reminder';

export interface AgentMessageFile {
  fileId?: string;
  filename: string;
  mimetype?: string;
  permalink?: string;
  sizeBytes?: number;
  thumb360?: string;
  thumb720?: string;
}

export interface AgentMessageReaction {
  action: 'added' | 'removed';
  name: string;
  noop?: boolean;
}

export interface AgentMessageSource {
  id: string;
  kind: 'activity' | 'inbox';
}

export interface AgentMessagePreview {
  authorId?: string;
  authorName?: string;
  authorSubname?: string;
  channelId?: string;
  files?: AgentMessagePreviewFile[];
  fromUrl?: string;
  isPrivate?: boolean;
  messageTs?: string;
  platform: 'slack';
  text: string;
  type: 'message_unfurl';
}

export interface AgentMessagePreviewFile {
  id: string;
  mimetype: string;
  name: string;
  permalink?: string;
  sizeBytes: number;
}

export interface AgentMessageRecord {
  actor?: string;
  // Inbound sender's Slack avatar (image_72), resolved best-effort at read time
  // in the /messages route. Absent when the lookup is unavailable (left
  // workspace, no photo, lookup failed); the UI falls back to an initial.
  actorAvatarUrl?: string;
  actorDisplayName?: string;
  actorHandle?: string;
  actorUserId?: string;
  channelDisplayName?: string;
  channelId?: string;
  channelKind?: string;
  channelName?: string;
  direction: AgentMessageDirection;
  dmHandle?: string;
  dmUserId?: string;
  files?: AgentMessageFile[];
  isEdit?: boolean;
  issueKey?: string;
  issueTitle?: string;
  linearKind?: 'delegation' | 'mention' | 'comment' | 'prompt' | 'session' | 'session-started' | 'notification' | 'thought' | 'elicitation' | 'response' | 'error';
  kind: AgentMessageKind;
  messageId: string;
  messageTs?: string;
  optionLabel?: string;
  permalink?: string;
  platform?: string;
  // An outbound post the Anima runtime made itself (a Linear acknowledgement,
  // status or notice), not the agent's own message.
  postedBy?: 'runtime';
  previews?: AgentMessagePreview[];
  question?: string;
  reaction?: AgentMessageReaction;
  reminderId?: string;
  reminderTitle?: string;
  source: AgentMessageSource;
  text: string;
  threadTs?: string;
  timestamp: string;
}

export interface AgentMessageHistoryPage {
  entries: AgentMessageRecord[];
  // Opaque append-position cursor. Null means no older matching records.
  nextCursor?: string | null;
  // First page only (no before/cursor): position of the newest entry, null
  // when there is none. Pass it as `after` to read what is appended later.
  // A runtime without `after` support never sends it.
  headCursor?: string | null;
}

// Response to `?after=<cursor>`; see AgentActivityAfterPage. Unlike the
// newest-first history page, entries here are oldest-appended first.
export interface AgentMessageAfterPage {
  readAfter: true;
  entries: AgentMessageRecord[];
  afterCursor: string | null;
  hasMore: boolean;
}

// One limit policy for paged history reads (message ledger and activity feed):
// default 100, clamped to [1, 500]. Previously duplicated per-service.
export function normalizeHistoryLimit(limit: number | undefined): number {
  if (!Number.isFinite(limit)) return 100;
  return Math.min(Math.max(1, Math.trunc(limit as number)), 500);
}

// Channels tab: Slack channels + DMs with recent local message history, plus
// active Slack channel subscriptions, plus the Linear issues in the local
// message history. This is not a current Slack membership inventory;
// quiet channels without local history appear only when subscribed.
export type AgentChannelKind = 'channel' | 'dm';

export interface SlackChannelSummary {
  id: string;
  name?: string;
  platform: 'slack';
  kind: AgentChannelKind;
  status: 'following' | 'muted';
  lastActivityAt?: string;
  lastPostedAt?: string;
  // DM only: the counterpart's Slack avatar (image_72), best-effort. Absent when
  // the lookup is unavailable; the UI falls back to an initial placeholder.
  avatarUrl?: string;
}

// Derived from Anima's local record, not read from Linear: the last recorded
// session activity (the agent's or the runtime's) sets it the way Linear does,
// local receipts add queued or running work and Stop, and 30 quiet minutes read
// as stale.
export type LinearSessionState = 'active' | 'awaitingInput' | 'complete' | 'error' | 'stale' | 'stopped';

// One Linear issue people and the agent wrote on, in comments or in agent
// sessions. `id` is the `channelId` its messages carry. A session opened
// without an issue is a row of its own.
export interface LinearIssueSummary {
  id: string;
  platform: 'linear';
  kind: 'linear_issue';
  issueKey?: string;
  issueTitle?: string;
  url?: string;
  // The issue's latest agent session, when it has one: how it began and where it stands.
  origin?: 'delegation' | 'mention' | 'agent';
  state?: LinearSessionState;
  lastActivityAt: string;
  lastPostedAt?: string;
}

export type AgentChannelSummary = SlackChannelSummary | LinearIssueSummary;

export interface AgentChannelListResponse {
  channels: AgentChannelSummary[];
  // Present only when the Slack membership lookup failed. Local history and
  // subscriptions remain valid, but current membership enrichment may be incomplete.
  slackMembershipDegraded?: true;
}
