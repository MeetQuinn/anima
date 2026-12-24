import type { AgentStatusSummary } from '@shared/snapshot';

// Centralised TanStack Query key factory.
// All cache keys live here — cache dependencies are grep-able and typos are
// caught by the type checker.

export const queryKeys = {
  agents: () => ['agents'] as const,
  agent: (agentId: string) => ['agent', agentId] as const,
  agentStatuses: () => ['agent-statuses'] as const,
  agentActivities: (agentId: string) => ['agent-activities', agentId] as const,
  // Indicator-only activity slice: the live Working/Thinking label needs the
  // current item's latest activity even when the step layer is hidden. Distinct
  // key so it never collides with the infinite agentActivities feed.
  agentIndicatorActivity: (agentId: string) => ['agent-activities', agentId, 'indicator'] as const,
  agentMessages: (agentId: string) => ['agent-messages', agentId] as const,
  // Live tail for the Activity tab: one newest-page probe per feed (activities
  // + messages) whose result is merged into the two infinite caches above. Own
  // root key so invalidating either feed never re-runs the probe, and vice versa.
  agentFeedLive: (agentId: string) => ['agent-feed-live', agentId] as const,
  // Channels detail pane: one channel's history, fetched server-side scoped to
  // the channel (not the global stream filtered client-side).
  agentChannelMessages: (agentId: string, channelId: string) =>
    ['agent-messages', agentId, 'channel', channelId] as const,
  // Live tail for one channel's history, merged into the cache above. Own root
  // key for the same reason as agentFeedLive.
  agentChannelLive: (agentId: string, channelId: string) => ['agent-channel-live', agentId, channelId] as const,
  agentChannels: (agentId: string) => ['agent-channels', agentId] as const,
  agentReminders: (agentId: string) => ['reminders', agentId] as const,
  agentSessions: (agentId: string) => ['agent-session', agentId] as const,
  agentTokenUsage: (agentId: string, from: string, through: string, timezone: string) =>
    ['agent-token-usage', agentId, from, through, timezone] as const,
  agentSession: (agentId: string, currentItemId?: string) =>
    ['agent-session', agentId, currentItemId] as const,
  agentFeishuScopes: (agentId: string) => ['agent-feishu-scopes', agentId] as const,
  agentSlackManifestUpdate: (agentId: string) => ['agent-slack-manifest-update', agentId] as const,
  kbs: () => ['kbs'] as const,
  kb: (id: string) => ['kb', id] as const,
  kbDirectory: (id: string, path: string) => ['kb-directory', id, path] as const,
  kbRecent: (id: string) => ['kb-recent', id] as const,
  kbSearch: (id: string, query: string) => ['kb-search', id, query] as const,
  kbSearchText: (id: string, query: string) => ['kb-search-text', id, query] as const,
  kbFile: (id: string, filePath: string) => ['kb-file', id, filePath] as const,
  kbBrowse: (path: string) => ['kb-browse', path] as const,
  agentSkills: (agentId: string) => ['agent-skills', agentId] as const,
  // Agent home Files tab: one shallow directory listing, plus one file payload.
  // `dir` is home-relative POSIX ('' = home root).
  agentHomeFiles: (agentId: string, dir = '') => ['agent-home-files', agentId, dir] as const,
  agentHomeRecent: (agentId: string) => ['agent-home-recent', agentId] as const,
  agentHomeSearch: (agentId: string, query: string) =>
    ['agent-home-search', agentId, query] as const,
  agentHomeSearchText: (agentId: string, query: string) =>
    ['agent-home-search-text', agentId, query] as const,
  agentHomeFile: (agentId: string, filePath: string) =>
    ['agent-home-file', agentId, filePath] as const,
  providerAvailability: () => ['provider-availability'] as const,
  providerCliStatus: () => ['provider-cli-status'] as const,
  providerContextLimits: () => ['provider-context-limits'] as const,
  providerLogin: () => ['provider-login'] as const,
  providerRuntimeCommands: () => ['provider-runtime-commands'] as const,
  providerUsage: () => ['provider-usage'] as const,
  tokenUsage: (from: string, through: string, timezone: string) =>
    ['agent-token-usage', 'all', from, through, timezone] as const,
  health: () => ['health'] as const,
  serverInfo: () => ['server-info'] as const,
  sidebarOrder: () => ['sidebar-order'] as const,
  teams: () => ['teams'] as const,
  workspacePlatform: () => ['workspace-platform'] as const,
  runtimeUpgrade: () => ['runtime-upgrade'] as const,
};

export const refetchIntervals = {
  agentStatuses: (query: { state: { data?: unknown } }) =>
    hasTransientAgentStatus(query.state.data) ? 2_000 : 5_000,
  agentActivities: 3_000,
  // KB tree/file content changes at human editing pace, not agent pace.
  kbContent: 30_000,
} as const;

function hasTransientAgentStatus(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  return (value as AgentStatusSummary[]).some((status) => {
    const health = status.health;
    return Boolean(
      health?.state === 'starting' ||
      health?.state === 'degraded' ||
      health?.reason === 'restart_pending' ||
      health?.restart?.outcome === 'pending',
    );
  });
}
