// API contract types for inbox items. Consumed by server and web.

import { z } from 'zod';
import { MeetingRequestId, MeetingStart, MeetingSummary, TranscriptFragment } from './meeting.js';

export const InboxItemStatus = z.enum(['queued', 'running', 'completed', 'failed']);
export type InboxItemStatus = z.infer<typeof InboxItemStatus>;

export const InboxItemHandling = z.object({
  /** When the follow-up was handed to the active run's provider. */
  appendedAt: z.string().optional(),
  appendedToItemId: z.string().optional(),
  /**
   * The run that claimed this item as a follow-up. The provider may take it much
   * later (it can be compacting), so until `appendedToItemId` is set this is what
   * tells a waiting follow-up from the item the run is working on.
   */
  claimedForItemId: z.string().optional(),
  completedAt: z.string().optional(),
  createdAt: z.string(),
  /** Count of provider rate-limit deferrals this item has taken (bounded by the worker). */
  deferrals: z.number().int().nonnegative().optional(),
  drainRequestedAt: z.string().optional(),
  drainTimeoutMs: z.number().int().nonnegative().optional(),
  failedAt: z.string().optional(),
  /**
   * When set, the item is context that must not wake the agent: it stays queued,
   * never starts a run by itself, and is released when the agent next starts one.
   */
  heldAt: z.string().optional(),
  /** Times Anima went down, other than for a requested restart, while a run was working on this item (bounded by the worker). */
  interruptions: z.number().int().nonnegative().optional(),
  /**
   * When set, the item stays queued but workers must not claim it before this
   * instant. Used for provider rate-limit deferral.
   */
  notBefore: z.string().optional(),
  queuedAt: z.string().optional(),
  /**
   * When the provider gave this follow-up to the agent's model, in the run it was
   * appended to. Only Claude Code reports it; without it a follow-up counts as unread.
   */
  readAt: z.string().optional(),
  /**
   * The agent read this follow-up in a run that ended early, and gets it once more
   * because it was among the last it read. The delivery says so.
   */
  readBefore: z.literal(true).optional(),
  /**
   * The agent read this follow-up in a run that ended early, and its session has it.
   * It is not delivered again: the next claim settles it.
   */
  readInEndedRun: z.literal(true).optional(),
  /**
   * Where each conversation's delivered cursor stood before this follow-up was given
   * to a run, when messages without a wake of their own were shown with it. If the run
   * ends before the agent reads it, the cursor goes back there. `null` is no cursor yet.
   */
  shownAfter: z.record(z.string(), z.number().int().nonnegative().nullable()).optional(),
  /**
   * `runtime_restart` — interrupted primary continues after a runtime restart.
   * `deferred_retry` — operator Retry-now replacement wake after a rate-limit
   * deferral; unique id, same Slack anchors, bypasses cursor already_delivered.
   * `stalled_run` — follow-up requeued after Anima stopped the run it was
   * appended to for making no progress before the provider reached it.
   */
  resumeReason: z.enum(['deferred_retry', 'runtime_restart', 'stalled_run']).optional(),
  settledAt: z.string().optional(),
  /**
   * When set, the item is durable in the queue but not claimable by workers.
   * Used for cancellation-safe publish: stage → commit side effects → clear.
   */
  stagedAt: z.string().optional(),
  startedAt: z.string().optional(),
  status: InboxItemStatus,
  stopRequestedAt: z.string().optional(),
  updatedAt: z.string(),
  workerId: z.string().optional(),
});

export type InboxItemHandling = z.infer<typeof InboxItemHandling>;

export const SlackInboxActor = z.object({
  displayName: z.string().optional(),
  handle: z.string().optional(),
  // Optional, and absent means human. Actors persisted before this field existed
  // parse as human and keep the timezone they already had in their envelope;
  // only newly-resolved bot senders lose it.
  isBot: z.boolean().optional(),
  realName: z.string().optional(),
  timezone: z.object({
    label: z.string().optional(),
    name: z.string(),
    offsetSeconds: z.number().optional(),
  }).optional(),
  userId: z.string().optional(),
});

export type SlackInboxActor = z.infer<typeof SlackInboxActor>;

export const InboxFileMeta = z.object({
  downloadError: z.string().optional(),
  id: z.string(),
  mimetype: z.string(),
  name: z.string(),
  sizeBytes: z.number(),
});

export type InboxFileMeta = z.infer<typeof InboxFileMeta>;

export const SlackFileMeta = InboxFileMeta;
export type SlackFileMeta = InboxFileMeta;

export const SlackMessagePreviewFile = InboxFileMeta.extend({
  permalink: z.string().optional(),
});

export type SlackMessagePreviewFile = z.infer<typeof SlackMessagePreviewFile>;

export const SlackMessagePreview = z.object({
  authorId: z.string().optional(),
  authorName: z.string().optional(),
  authorSubname: z.string().optional(),
  channelId: z.string().optional(),
  files: z.array(SlackMessagePreviewFile).optional(),
  fromUrl: z.string().optional(),
  isPrivate: z.boolean().optional(),
  messageTs: z.string().optional(),
  text: z.string(),
});

export type SlackMessagePreview = z.infer<typeof SlackMessagePreview>;

export const FeishuInboxActor = z.object({
  displayName: z.string().optional(),
  openId: z.string().optional(),
  senderType: z.string().optional(),
  unionId: z.string().optional(),
  userId: z.string().optional(),
});

export type FeishuInboxActor = z.infer<typeof FeishuInboxActor>;

const InboxItemBase = z.object({
  handling: InboxItemHandling,
  id: z.string(),
  receivedAt: z.string(),
});

/** Why this wake reached the agent; rendered as `wake=<reason>` in the delivery envelope. */
export const WakeReason = z.enum(['channel_follow', 'dm', 'mention', 'thread_follow']);
export type WakeReason = z.infer<typeof WakeReason>;

export const SlackInboxItem = InboxItemBase.extend({
  actor: SlackInboxActor.optional(),
  attentionSuggestion: z.string().optional(),
  channelId: z.string(),
  channelName: z.string().optional(),
  files: z.array(SlackFileMeta).optional(),
  kind: z.literal('slack'),
  messageTs: z.string(),
  permalink: z.string().optional(),
  previews: z.array(SlackMessagePreview).optional(),
  /** Bounded lookup did not obtain a preview; not proof that none exists. */
  previewStatus: z.literal('unavailable').optional(),
  teamId: z.string(),
  text: z.string(),
  threadTs: z.string().optional(),
  wakeReason: WakeReason.optional(),
});

export type SlackInboxItem = z.infer<typeof SlackInboxItem>;

export const FeishuQuotedMessage = z.object({
  actorLabel: z.string(),
  text: z.string(),
});
export type FeishuQuotedMessage = z.infer<typeof FeishuQuotedMessage>;

export const FeishuInboxItem = InboxItemBase.extend({
  actor: FeishuInboxActor.optional(),
  attentionSuggestion: z.string().optional(),
  appId: z.string().optional(),
  chatId: z.string(),
  chatName: z.string().optional(),
  chatType: z.string(),
  files: z.array(InboxFileMeta).optional(),
  kind: z.literal('feishu'),
  messageId: z.string(),
  parentId: z.string().optional(),
  quotedMessage: FeishuQuotedMessage.optional(),
  rawContent: z.string().optional(),
  rootId: z.string().optional(),
  tenantKey: z.string().optional(),
  text: z.string(),
  threadId: z.string().optional(),
  wakeReason: WakeReason.optional(),
});

export type FeishuInboxItem = z.infer<typeof FeishuInboxItem>;

export const FeishuOnboardingInboxItem = InboxItemBase.extend({
  kind: z.literal('feishu_onboarding'),
  owner: z.object({
    openId: z.string(),
    tenantBrand: z.enum(['feishu', 'lark']).optional(),
  }).strict(),
  target: z.object({
    platform: z.literal('feishu'),
    receiveId: z.string(),
    receiveIdType: z.literal('open_id'),
  }).strict(),
  text: z.string(),
});

export type FeishuOnboardingInboxItem = z.infer<typeof FeishuOnboardingInboxItem>;

export const ReminderInboxItem = InboxItemBase.extend({
  kind: z.literal('reminder'),
  /** Bounded preflight stdout evidence attached on succeeded gates (optional). */
  preflightEvidence: z.string().optional(),
  /**
   * Set on the one wake that tells the agent its preflight check started failing;
   * the reminder's instructions did not run.
   */
  preflightFailure: z.object({
    exitCode: z.number().optional(),
    signal: z.string().optional(),
    timedOut: z.boolean().optional(),
  }).optional(),
  reminderId: z.string(),
  // The reminder's intended fire moment (nextDueAt at fire time), as opposed
  // to receivedAt (the poll tick that noticed it was due). Optional because
  // items enqueued before this field existed lack it.
  scheduledAt: z.string().optional(),
  title: z.string().optional(),
});

export type ReminderInboxItem = z.infer<typeof ReminderInboxItem>;

export const MemoryCoherenceInboxItem = InboxItemBase.extend({
  kind: z.literal('memory_coherence'),
  scheduledSlotAt: z.string(),
  scheduledSlotLabel: z.string(),
});

export type MemoryCoherenceInboxItem = z.infer<typeof MemoryCoherenceInboxItem>;

/**
 * Runtime-generated wake: provider background work (subagents, background
 * tasks or a native background turn) was alive when its provider process was
 * stopped by a server or operator restart. Not projected into the message ledger.
 */
export const BackgroundInterruptedInboxItem = InboxItemBase.extend({
  backgroundTaskCount: z.number().int().nonnegative().optional(),
  cause: z.enum(['agent_restart', 'server_restart']),
  kind: z.literal('background_interrupted'),
  lastObservedAt: z.string(),
  providerState: z.enum(['background', 'working']),
  taskIds: z.array(z.string().min(1).max(128)).max(32).optional(),
  taskIdsTruncated: z.boolean().optional(),
});

export type BackgroundInterruptedInboxItem = z.infer<typeof BackgroundInterruptedInboxItem>;

export const OnboardingInboxItem = InboxItemBase.extend({
  channelId: z.string(),
  kind: z.literal('onboarding'),
  operator: z.object({
    displayName: z.string(),
    handle: z.string().optional(),
    slackUserId: z.string(),
  }).strict(),
  teamId: z.string(),
  text: z.string(),
});

export type OnboardingInboxItem = z.infer<typeof OnboardingInboxItem>;

export const ChoiceResponseInboxItem = InboxItemBase.extend({
  answeredBy: z.object({
    displayName: z.string().optional(),
    handle: z.string().optional(),
    slackUserId: z.string(),
  }).strict(),
  askId: z.string(),
  channelId: z.string(),
  channelName: z.string().optional(),
  kind: z.literal('choice_response'),
  messageTs: z.string(),
  optionId: z.string(),
  optionLabel: z.string(),
  question: z.string(),
  teamId: z.string(),
  threadTs: z.string(),
});

export type ChoiceResponseInboxItem = z.infer<typeof ChoiceResponseInboxItem>;

export const LinearInboxItem = InboxItemBase.extend({
  kind: z.literal('linear'),
  action: z.enum(['created', 'prompted']).optional(),
  activityId: z.string().optional(),
  sourceTime: z.string().optional(),
  actorId: z.string().optional(),
  contextSource: z.enum(['prompt_context', 'fallback']).optional(),
  installationId: z.string(),
  sessionId: z.string(),
  organizationId: z.string(),
  issueId: z.string().optional(),
  issueUrl: z.string().optional(),
  actorName: z.string().optional(),
  text: z.string(),
  // Items queued before these fields fall back to the issue URL and to a delegation.
  issueKey: z.string().optional(),
  issueTitle: z.string().optional(),
  origin: z.enum(['delegation', 'mention']).optional(),
});
export type LinearInboxItem = z.infer<typeof LinearInboxItem>;

// Ordinary app notifications carry context without creating a session reply obligation.
export const LinearNotificationInboxItem = InboxItemBase.extend({
  kind: z.literal('linear_notification'),
  sourceTime: z.string().optional(),
  actorId: z.string().optional(),
  installationId: z.string(),
  organizationId: z.string(),
  notificationType: z.string(),
  issueId: z.string().optional(),
  issueUrl: z.string().optional(),
  commentId: z.string().optional(),
  parentCommentId: z.string().optional(),
  actorName: z.string().optional(),
  text: z.string(),
  issueKey: z.string().optional(),
  issueTitle: z.string().optional(),
});
export type LinearNotificationInboxItem = z.infer<typeof LinearNotificationInboxItem>;

export const MeetingEndedInboxItem = InboxItemBase.extend({
  kind: z.literal('meeting_ended'),
  meeting: MeetingSummary,
  // Why the agent is out of the call. Absent when Zoom didn't say.
  reason: z.string().min(1).max(480).optional(),
  // It dropped out by itself, so the others may still be talking.
  cutOff: z.boolean().optional(),
  // What was said and typed that no request had given the agent.
  segments: z.array(TranscriptFragment).optional(),
});

export const MeetingJoinedInboxItem = InboxItemBase.extend({
  kind: z.literal('meeting_joined'),
  meeting: MeetingStart,
});

export const MeetingJoinFailedInboxItem = InboxItemBase.extend({
  kind: z.literal('meeting_join_failed'),
  meeting: MeetingStart,
  reason: z.string().min(1).max(480),
});

export const ZoomConsultInboxItem = InboxItemBase.extend({
  kind: z.literal('zoom_consult'),
  meeting: MeetingStart,
  requestId: MeetingRequestId,
  // Who else was in the call then, as Zoom names them.
  people: z.array(z.string()).optional(),
  segments: z.array(TranscriptFragment),
});

// A private message the voice could not be told about. Otherwise the voice hands it over.
const ZoomDirectMessage = InboxItemBase.extend({
  kind: z.literal('zoom_dm'),
  meeting: MeetingStart,
  requestId: MeetingRequestId,
  name: z.string().optional(),
  text: z.string(),
});

export const InboxItemSchema = z.discriminatedUnion('kind', [
  ZoomDirectMessage,
  ZoomConsultInboxItem,
  MeetingJoinFailedInboxItem,
  MeetingJoinedInboxItem,
  MeetingEndedInboxItem,
  SlackInboxItem,
  LinearInboxItem,
  LinearNotificationInboxItem,
  FeishuInboxItem,
  FeishuOnboardingInboxItem,
  ReminderInboxItem,
  MemoryCoherenceInboxItem,
  BackgroundInterruptedInboxItem,
  OnboardingInboxItem,
  ChoiceResponseInboxItem,
]);

export type InboxItem = z.infer<typeof InboxItemSchema>;

export function isAppendedRunningInboxItem(item: InboxItem): boolean {
  return item.handling.status === 'running' && Boolean(item.handling.appendedToItemId);
}

/** The item a run is working on, not one that joined it or waits to join it. */
export function isPrimaryRunningInboxItem(item: InboxItem): boolean {
  const { appendedToItemId, claimedForItemId, status } = item.handling;
  return status === 'running' && !appendedToItemId && !claimedForItemId;
}

/** Queued and published — workers may claim. Staged rows are durable but not runnable. */
/**
 * Queued, published, and past any rate-limit deferral. `nowMs` defaults to the
 * wall clock so every claim path (primary, follow-up batch, coalescing) honours
 * `handling.notBefore` without having to thread a timestamp through.
 */
export function isClaimableQueuedInboxItem(item: InboxItem, nowMs: number = Date.now()): boolean {
  if (item.handling.status !== 'queued' || item.handling.stagedAt || item.handling.heldAt) return false;
  if (item.handling.readInEndedRun) return false;
  if (!item.handling.notBefore) return true;
  const notBeforeMs = Date.parse(item.handling.notBefore);
  return !Number.isFinite(notBeforeMs) || notBeforeMs <= nowMs;
}

/** Queued context waiting for the agent's next run; not pending work. */
export function isHeldInboxItem(item: InboxItem): boolean {
  return item.handling.status === 'queued' && Boolean(item.handling.heldAt);
}

/** Read in an earlier run and waiting for the next claim to settle it; not pending work. */
export function isReadInEndedRun(item: InboxItem): boolean {
  return item.handling.status === 'queued' && item.handling.readInEndedRun === true;
}

/**
 * Queued, published, unclaimed, and still waiting on a rate-limit `notBefore`
 * gate. Dashboard Retry-now is only offered for these rows.
 */
export function isDeferredQueuedInboxItem(item: InboxItem, nowMs: number = Date.now()): boolean {
  if (item.handling.status !== 'queued' || item.handling.stagedAt || item.handling.workerId) {
    return false;
  }
  if (!item.handling.notBefore) return false;
  const notBeforeMs = Date.parse(item.handling.notBefore);
  return Number.isFinite(notBeforeMs) && notBeforeMs > nowMs;
}
