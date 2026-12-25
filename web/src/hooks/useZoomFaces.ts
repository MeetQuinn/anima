import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { fetchZoomFaces, zoomStatusKey } from '@/api/zoom';

/** A picture for each name in a meeting that has one. The rest keep their initial. */
export function useZoomFaces(agentId: string | undefined, names: (string | undefined)[]): Map<string, string> | undefined {
  const asked = [...new Set(names.filter((name) => name !== undefined))].slice(0, 50).sort();
  return useQuery({
    queryKey: [...zoomStatusKey(agentId ?? ''), 'faces', asked],
    queryFn: () => fetchZoomFaces(agentId!, asked),
    enabled: !!agentId && asked.length > 0,
    staleTime: 10 * 60_000,
    placeholderData: keepPreviousData,
    retry: false,
  }).data;
}
