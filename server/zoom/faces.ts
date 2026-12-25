import { agentAvatarUrl } from '../../shared/agent-transports.js';
import { defaultAgentRegistryService } from '../agents/agent.service.js';
import { agentSlackServiceForAgent } from '../agents/agent-slack.service.js';
import { SlackWorkspaceDirectoryService, type SlackUserInfo } from '../slack/workspace-directory.service.js';

const key = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

// "Ben" or "Иван" can be anyone. "Ben Lee" is a whole name, and so is 李本 or 김민준:
// these scripts write one without a space.
const isWholeName = (name: string) =>
  /\s|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(name);

interface FaceSources {
  agents: () => Promise<{ name: string; avatarUrl?: string }[]>;
  workspace: (agentId: string) => Promise<{ teamId: string; users: SlackUserInfo[] } | undefined>;
}

const sources: FaceSources = {
  agents: async () => (await defaultAgentRegistryService.listAgentConfigs())
    .map(agent => ({ name: `${agent.profile.displayName} (AI)`, avatarUrl: agentAvatarUrl(agent) })),
  workspace: async (agentId) => {
    const { agent, client } = await agentSlackServiceForAgent(agentId).getAgentWebClient();
    // Without a team there is no cache, and every look would go to Slack.
    const { teamId } = agent.slack;
    return teamId ? { teamId, users: await new SlackWorkspaceDirectoryService({ client, teamId }).getUsers() } : undefined;
  },
};

/**
 * Pictures for the names Zoom shows. Recall passes on no picture, so a name borrows
 * one: from the agent of this server that joins under it, or from the one person with
 * that full name in the agent's Slack workspace. It dresses the page and nothing else.
 * Anyone can type any name into Zoom, so a match is never an identity.
 */
export async function zoomFaces(agentId: string, names: string[], { agents, workspace }: FaceSources = sources): Promise<[name: string, avatarUrl: string][]> {
  const [ours, slack] = await Promise.all([agents().catch(() => []), workspace(agentId).catch(() => undefined)]);
  // The directory also holds people from other companies met in shared channels, and
  // only their team tells them apart. They get no picture, and neither does a colleague
  // of the same name: it could be either of them in the call.
  const people = (slack?.users ?? []).filter(user => !user.deleted && !user.isBot && !user.isAppUser).map(user => {
    const name = user.realName?.trim() ?? '';
    const colleague = !user.isStranger && (!user.teamId || user.teamId === slack?.teamId);
    return { name, avatarUrl: colleague && isWholeName(name) ? user.avatarUrl : undefined };
  });
  const known = [...ours, ...people];
  return names.flatMap((name): [string, string][] => {
    const matches = known.filter(face => key(face.name) === key(name));
    const avatarUrl = matches.length === 1 ? matches[0]!.avatarUrl : undefined;
    return avatarUrl ? [[name, avatarUrl]] : [];
  });
}
