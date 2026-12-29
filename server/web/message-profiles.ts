import { agentSlackServiceForAgent } from '../agents/agent-slack.service.js';
import { defaultAgentRegistryService } from '../agents/agent.service.js';
import { linearUserProfiles, type LinearUserProfile } from '../linear/user-directory.js';
import { SlackProfileResolver, type SlackUserProfile } from '../slack/profiles.js';
import { labelSlackUserMentions } from '../slack/slack.helper.js';
import type { WebClient } from '@slack/web-api';
import type { AgentMessageHistoryPage, AgentMessageRecord } from '../../shared/messages.js';

// Read-time, best-effort names and avatars for the message-history feed.
//
// The Activity / Channels timeline renders each author Slack-style (avatar +
// name + time). The agent's own avatar comes from its profile, but inbound
// senders only carry `actorUserId`, so this fills in `actorAvatarUrl` for them.
// An agent writes a mention as `<@U…>` and the ledger keeps it that way, so this
// also labels each one with the person's display name, as Slack shows it.
//
// Mirrors the DM-avatar decoration in agent-channels.ts and stays inside the
// same boundary Milo flagged: the durable message ledger (message.projection)
// stays pure with no Slack IO; profile lookup is decorative chrome resolved
// only when history is read. Any failure (no token, Slack error, left
// workspace, no photo) leaves the row as it was: an initial for the avatar, the
// id for the mention. Resolution is never a hard gate. Dedupes by user so the
// resolver cache is hit once per person per page.
//
// Linear senders come from the local Linear user directory, which webhooks
// keep current, so they get their current name and avatar without any IO to
// Linear.

export const SLACK_USER_ID = /^[UW][A-Z0-9]+$/;

// External touchpoints, injectable so the contract can be unit-tested without
// real Slack IO. Production callers omit `deps` and get the live services.
export interface MessageProfileDeps {
  loadAgent: (
    agentId: string,
  ) => Promise<{ id: string; slack?: { botToken?: string; teamId?: string } }>;
  getWebClient: (agentId: string) => Promise<unknown>;
  resolveUser: (args: {
    client: unknown;
    teamId: string;
    userId: string;
  }) => Promise<SlackUserProfile | undefined>;
  /** Defaults to the local Linear user directory. */
  linearUsers?: (userIds: string[]) => Promise<Map<string, LinearUserProfile>>;
}

const defaultDeps: MessageProfileDeps = {
  loadAgent: (agentId) => defaultAgentRegistryService.serviceFor(agentId).getConfig(),
  getWebClient: (agentId) => agentSlackServiceForAgent(agentId).getWebClient(),
  resolveUser: ({ client, teamId, userId }) =>
    new SlackProfileResolver().user({ client: client as WebClient, teamId, userId }),
};

// Shared resolution + gating boundary for best-effort Slack profile lookups.
// Callers pass the exact user ids they need resolved (senders and mentions for
// the /messages feed, DM counterparts for the Channels master list), so resolution
// is always scoped to what the surface will actually render. Requires the
// agent's bot token + a non-empty team id: the workspace-directory disk cache
// in SlackProfileResolver is keyed by team id, so an empty key bypasses it and
// a connected-but-teamless/legacy Slack config would call users.info once per
// unique id on every poll. Profiles are decorative, so any missing prerequisite
// or failure yields an empty map and the UI falls back. One
// resolver call per unique valid id; never a hard gate.
export async function resolveSlackUsers(
  agentId: string,
  userIds: Iterable<string>,
  deps: MessageProfileDeps = defaultDeps,
): Promise<Map<string, SlackUserProfile>> {
  const profileByUser = new Map<string, SlackUserProfile>();
  try {
    const unique = new Set<string>();
    for (const id of userIds) {
      if (id && SLACK_USER_ID.test(id)) unique.add(id);
    }
    if (unique.size === 0) return profileByUser;

    const agent = await deps.loadAgent(agentId);
    if (!agent.slack?.botToken) return profileByUser;
    const teamId = agent.slack.teamId;
    if (!teamId) return profileByUser;
    const client = await deps.getWebClient(agent.id);

    await Promise.all(
      [...unique].map(async (userId) => {
        const profile = await deps.resolveUser({ client, teamId, userId });
        if (profile) profileByUser.set(userId, profile);
      }),
    );
  } catch {
    // Decorative only: never let profile resolution break the caller.
  }
  return profileByUser;
}

function labelMentions(
  message: AgentMessageRecord,
  nameOf: (userId: string) => string | undefined,
): AgentMessageRecord {
  return {
    ...message,
    text: labelSlackUserMentions(message.text, nameOf),
    ...(message.previews ? {
      previews: message.previews.map((preview) => ({ ...preview, text: labelSlackUserMentions(preview.text, nameOf) })),
    } : {}),
  };
}

export async function enrichMessageProfiles<P extends Pick<AgentMessageHistoryPage, 'entries'>>(
  agentId: string,
  page: P,
  deps: MessageProfileDeps = defaultDeps,
): Promise<P> {
  const slackIds = new Set<string>();
  const linearIds = new Set<string>();
  for (const m of page.entries) {
    if (m.platform === 'feishu') continue;
    if (m.direction === 'in' && m.actorUserId) {
      (m.platform === 'linear' ? linearIds : slackIds).add(m.actorUserId);
    }
    if (m.platform !== 'linear') {
      labelMentions(m, (userId) => {
        slackIds.add(userId);
        return undefined;
      });
    }
  }
  if (slackIds.size === 0 && linearIds.size === 0) return page;

  const [slackByUser, linearByUser] = await Promise.all([
    slackIds.size ? resolveSlackUsers(agentId, slackIds, deps) : new Map<string, SlackUserProfile>(),
    linearIds.size ? (deps.linearUsers ?? linearUserProfiles)([...linearIds]).catch(() => new Map<string, LinearUserProfile>()) : new Map<string, LinearUserProfile>(),
  ]);
  if (slackByUser.size === 0 && linearByUser.size === 0) return page;

  return {
    ...page,
    entries: page.entries.map((m) => {
      if (m.platform === 'feishu') return m;
      if (m.platform === 'linear') {
        const user = m.direction === 'in' && m.actorUserId ? linearByUser.get(m.actorUserId) : undefined;
        return user ? {
          ...m,
          ...(user.name ? { actorDisplayName: user.name } : {}),
          ...(user.avatarUrl ? { actorAvatarUrl: user.avatarUrl } : {}),
        } : m;
      }
      const labelled = labelMentions(m, (userId) => slackByUser.get(userId)?.displayName);
      const avatarUrl = m.actorUserId ? slackByUser.get(m.actorUserId)?.avatarUrl : undefined;
      return avatarUrl ? { ...labelled, actorAvatarUrl: avatarUrl } : labelled;
    }),
  };
}
