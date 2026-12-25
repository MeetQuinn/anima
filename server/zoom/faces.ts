import { agentAvatarUrl } from '../../shared/agent-transports.js';
import { defaultAgentRegistryService } from '../agents/agent.service.js';
import { agentSlackServiceForAgent } from '../agents/agent-slack.service.js';
import { SlackWorkspaceDirectoryService, type SlackUserInfo } from '../slack/workspace-directory.service.js';

const key = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

// "Ben" can be anyone. "Ben Lee" or 李本 is a whole name.
const isWholeName = (name: string) => /\s|[^\p{Script=Latin}\p{P}\p{N}]/u.test(name);

interface FaceSources {
  agents: () => Promise<{ name: string; avatarUrl?: string }[]>;
  people: (agentId: string) => Promise<SlackUserInfo[]>;
}

const sources: FaceSources = {
  agents: async () => (await defaultAgentRegistryService.listAgentConfigs())
    .map(agent => ({ name: `${agent.profile.displayName} (AI)`, avatarUrl: agentAvatarUrl(agent) })),
  people: async (agentId) => {
    const { agent, client } = await agentSlackServiceForAgent(agentId).getAgentWebClient();
    // Without a team there is no cache, and every look would go to Slack.
    if (!agent.slack.teamId) return [];
    return new SlackWorkspaceDirectoryService({ client, teamId: agent.slack.teamId }).getUsers();
  },
};

/**
 * Pictures for the names Zoom shows. Recall passes on no picture, so a name borrows
 * one: from the agent of this server that joins under it, or from the one person with
 * that full name in the agent's Slack workspace. It dresses the page and nothing else.
 * Anyone can type any name into Zoom, so a match is never an identity.
 */
export async function zoomFaces(agentId: string, names: string[], { agents, people }: FaceSources = sources): Promise<[name: string, avatarUrl: string][]> {
  const [ours, slack] = await Promise.all([agents().catch(() => []), people(agentId).catch(() => [])]);
  const known = [
    ...ours,
    ...slack.filter(user => !user.deleted && !user.isBot && !user.isAppUser && !user.isStranger && isWholeName(user.realName?.trim() ?? ''))
      .map(user => ({ name: user.realName!, avatarUrl: user.avatarUrl })),
  ];
  return names.flatMap((name): [string, string][] => {
    const matches = known.filter(face => key(face.name) === key(name));
    const avatarUrl = matches.length === 1 ? matches[0]!.avatarUrl : undefined;
    return avatarUrl ? [[name, avatarUrl]] : [];
  });
}
