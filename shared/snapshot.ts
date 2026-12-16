// API contract types for the web snapshot and agent activity view. Consumed by server and web.

export interface ProviderSessionRecord {
  id: string;
  kind: string;
  updatedAt: string;
}

export interface ArchivedProviderSessionRecord extends ProviderSessionRecord {
  archivedAt: string;
  archivedBy: 'operator' | 'recovery';
  kind: string;
  note?: string;
}

/** Queued wake still gated by provider rate-limit `notBefore`. */
export interface DeferredWakeSummary {
  deferrals?: number;
  id: string;
  kind: string;
  notBefore: string;
  /** True when dashboard Retry now can succeed for this wake (Slack only today). */
  retryable: boolean;
}

export interface AgentStatusSummary {
  agentId: string;
  /** Present once the agent has a Linear installation, including a revoked one. */
  linear?: LinearConnectionSummary;
  currentItemStartedAt?: string;
  currentItemId?: string;
  /** Still-deferred rate-limit wakes; empty/absent when none. */
  deferredWakes?: DeferredWakeSummary[];
  health?: AgentRuntimeHealthSummary;
  queueDepth: number;
  itemCount: number;
}

/**
 * Linear reaches the agent by webhook, so there is no connection to watch: this is the
 * installation's own record and the machine's webhook listener, as Profile shows them.
 */
export interface LinearConnectionSummary {
  state: 'connected' | 'revoked';
  /** Linear did not accept the app's credentials when renewing access. */
  clientRejected?: boolean;
  listener: 'listening' | 'failed' | 'stopped' | 'unknown';
  lastSignedWebhookAt?: string;
}

export type AgentHealthState = 'degraded' | 'healthy' | 'starting' | 'unhealthy' | 'unknown';

export type AgentHealthReason =
  | 'provider_child_missing'
  | 'provider_child_exited'
  | 'provider_auth_failed'
  | 'provider_quota_exhausted'
  | 'provider_error'
  | 'provider_rate_limited'
  | 'stale_running_item'
  | 'restart_pending'
  | 'restart_failed'
  | 'start_failed';

export type AgentRestartOutcome = 'pending' | 'recovered' | 'failed';

export interface ProviderChildHealthSnapshot {
  alive: boolean;
  command: string;
  exited: boolean;
  exitedAt?: string;
  exitCode?: number | null;
  label: string;
  lastStderrAt?: string;
  lastStdoutAt?: string;
  pid?: number;
  signal?: string | null;
  startedAt: string;
  stdinWritable: boolean;
  version?: string;
}

export type ProviderBackgroundTaskKind = 'hook' | 'mcp' | 'other' | 'shell' | 'subagent' | 'workflow';

/** One unit of provider-native background work, as the dashboard lists it. */
export interface ProviderBackgroundTask {
  /** Provider task id. For a Claude Code subagent it equals the `subRunId` on its activity rows. */
  id: string;
  kind: ProviderBackgroundTaskKind;
  /** One line, at most 200 characters: the provider's task description, or a Codex terminal's command. */
  description: string;
  /** Subagent type, such as `general-purpose`. */
  agentType?: string;
  /** Provider start time when the provider sends one, otherwise when Anima first saw the task. */
  startedAt?: string;
  /** When Anima received the end of a task that is no longer running. */
  endedAt?: string;
  /** The Anima inbox item whose turn started the task. */
  itemId?: string;
  /** The provider tool call that started the task (`providerToolId` on activity rows). */
  toolCallId?: string;
  status: 'completed' | 'failed' | 'running' | 'stopped';
}

export interface ProviderWorkSnapshot {
  backgroundTaskCount?: number;
  /** Running tasks first, then a few that ended recently. Absent when the provider reports no per-task detail. */
  backgroundTasks?: ProviderBackgroundTask[];
  backgroundTasksTruncated?: boolean;
  backgroundHookIds?: string[];
  backgroundHookIdsTruncated?: boolean;
  backgroundEvidence?: {
    // List fields are absent until a list is observed; [] then means an observed empty list.
    snapshotReceivedAt?: string;
    listedTaskIds?: string[];
    ambientTaskIds?: string[];
    listedTaskIdsTruncated?: boolean;
    terminalNotifications: Array<{
      taskId: string;
      status: 'completed' | 'failed' | 'stopped';
      receivedAt: string;
    }>;
  };
  state: 'background' | 'working';
}

export const SLACK_CONNECTION_REASONS = [
  'invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'missing_scope',
  'not_allowed_token_type', 'network_error', 'rate_limited', 'http_error', 'socket_closed', 'connection_failed',
] as const;

export interface SlackConnectionSnapshot {
  state: 'connecting' | 'connected' | 'reconnecting' | 'failed' | 'stopped';
  observedAt: string;
  since: string;
  attempts: number;
  connectedAt?: string;
  disconnectedAt?: string;
  retryAt?: string;
  reason?: typeof SLACK_CONNECTION_REASONS[number];
}

export interface TransportHealthSnapshot {
  slack?: SlackConnectionSnapshot;
}

export interface AgentRuntimeHandleSnapshot {
  activeItemId?: string;
  activeItemStartedAt?: string;
  processId?: number;
  providerChild?: ProviderChildHealthSnapshot;
  providerChildExpected: boolean;
  providerWork?: ProviderWorkSnapshot;
  transports?: TransportHealthSnapshot;
  workerId?: string;
}

export interface AgentRestartStatusSummary {
  completedAt?: string;
  outcome: AgentRestartOutcome;
  providerChildPid?: number;
  reason?: AgentHealthReason;
  requestId: string;
  requestedAt: string;
  workerPid?: number;
}

export interface AgentRuntimeHealthSummary {
  reason?: AgentHealthReason;
  restart?: AgentRestartStatusSummary;
  runtime?: AgentRuntimeHandleSnapshot;
  state: AgentHealthState;
  updatedAt: string;
}

export interface AgentSessionSummary {
  archived?: ArchivedProviderSessionRecord[];
  createdAt: string;
  currentStartedAt?: string;
  latestProviderStats?: ProviderSessionStatsSummary;
  lifetimeTokens?: number;
  current?: ProviderSessionRecord;
  updatedAt: string;
}

export interface ProviderSessionStatsSummary {
  activityId: string;
  autoCompactWindow?: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
  contextWindow?: number;
  createdAt: string;
  currentContextTokens?: number;
  inputTokens?: number;
  model?: string;
  outputTokens?: number;
  runtimeKind?: string;
  serviceTier?: string;
  sessionCompactionCount?: number;
  sessionTokenUsage?: number;
  terminalReason?: string;
  totalTokens?: number;
  usedTokens?: number;
}
