export { agentAvatarUrl } from '@shared/agent-transports';

/**
 * Human-readable agent name for chrome. Falls back to the agent id (a readable
 * handle like `nora`, not an opaque uid) when no profile displayName is set.
 * Structural param so pure helpers that narrow the agent shape can reuse it.
 */
export function agentDisplayName(agent: { id: string; profile?: { displayName?: string } }): string {
  return agent.profile?.displayName ?? agent.id;
}
