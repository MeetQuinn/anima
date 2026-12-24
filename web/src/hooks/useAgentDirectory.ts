import { useQuery } from '@tanstack/react-query';

import { fetchAgents, fetchAgentStatuses } from '@/api/agents';
import { agentColor } from '@/lib/avatars';
import { queryKeys, refetchIntervals } from '@/lib/query-keys';

export function useAgents() {
  return useQuery({ queryKey: queryKeys.agents(), queryFn: fetchAgents });
}

/** An agent's own colour: the same one wherever it has no picture. */
export function useAgentColor(agentId: string | undefined): string | undefined {
  const index = useAgents().data?.findIndex((agent) => agent.id === agentId) ?? -1;
  return index >= 0 ? agentColor(index) : undefined;
}

export function useAgentStatuses(options?: { poll?: boolean }) {
  return useQuery({
    queryKey: queryKeys.agentStatuses(),
    queryFn: fetchAgentStatuses,
    ...(options?.poll ? { refetchInterval: refetchIntervals.agentStatuses } : {}),
  });
}
