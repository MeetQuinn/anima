import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';

import type { AgentTokenUsageSummary } from '@shared/agent-token-usage';
import { currentTokenUsageRange, fetchAgentTokenUsage } from '@/api/token-usage';
import { initialOf } from '@/lib/avatars';
import { formatTokens } from '@/lib/format';
import { queryKeys } from '@/lib/query-keys';
import {
  USAGE_RAMP,
  UsageHeatmap,
  firstUsageDate,
  formatUsageDate,
  mergeUsageDays,
  peakUsageDay,
} from '@/components/token-usage/UsageHeatmap';

/** What all agents used together, day by day, and which agents used it. */
export default function TokenUsagePage() {
  const range = currentTokenUsageRange();
  const { data, isLoading, isError } = useQuery({
    queryKey: queryKeys.tokenUsage(range.from, range.through, range.timezone),
    queryFn: () => fetchAgentTokenUsage(range),
    refetchInterval: 30_000,
  });

  if (isLoading) return <div className="h-64 animate-pulse rounded-md bg-surface-elevated" />;
  if (isError || !data) {
    return <p className="font-sans text-[14px] leading-6 text-text-muted">Token usage is unavailable right now.</p>;
  }

  const days = mergeUsageDays(data.agents.map((agent) => agent.days));
  const coverage = commonCoverageStart(data.agents.map((agent) => agent.coverageStartedAt));
  const firstDate = firstUsageDate(days, coverage);
  const busiest = peakUsageDay(days);
  const ranked = rankAgents(data.agents).filter((agent) => agent.totalTokens > 0);
  const top = ranked[0]?.totalTokens ?? 0;

  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-6">
        <div>
          <p className="font-serif text-[52px] leading-none tabular-nums text-text">{formatTokens(data.totalTokens)}</p>
          {/* The report covers at most 52 weeks, so it never claims to be a lifetime total. */}
          <p className="mt-3 font-sans text-[14px] leading-6 text-text-muted">
            tokens {firstDate && firstDate > range.from ? `since ${formatUsageDate(firstDate)}` : 'in the past 52 weeks'}
          </p>
          {busiest && (
            <p className="font-sans text-[14px] leading-6 text-text-subtle">
              {formatTokens(busiest.totalTokens)} on the busiest day, {formatUsageDate(busiest.date)}
            </p>
          )}
        </div>
        <div className="min-w-0 max-w-full">
          <UsageHeatmap
            coverageStartedAt={coverage}
            days={days}
            from={range.from}
            through={range.through}
            sinceFirstData
          />
        </div>
      </div>

      {ranked.length > 0 && (
        <ul aria-label="Agents" className="-mx-3">
          {ranked.map((agent) => (
            <li key={agent.agentId}>
              <Link
                to={`/agents/${encodeURIComponent(agent.agentId)}/profile`}
                className="grid grid-cols-[minmax(0,1fr)_auto_2.75rem] items-center gap-x-4 gap-y-1.5 rounded-md px-3 py-2.5 outline-none transition-colors hover:bg-surface-elevated focus-visible:outline focus-visible:outline-accent md:grid-cols-[11rem_minmax(0,1fr)_4.5rem_2.75rem] md:py-2"
              >
                <span className="flex min-w-0 items-center gap-3">
                  <Avatar agent={agent} />
                  <span className="truncate font-serif text-[16px] leading-6 text-text">{agent.agentName}</span>
                </span>
                <span aria-hidden className="col-span-3 row-start-2 md:col-span-1 md:row-start-auto">
                  <span
                    className="block h-1.5 min-w-[3px] rounded-full"
                    style={{ background: USAGE_RAMP[3], width: `${(agent.totalTokens / top) * 100}%` }}
                  />
                </span>
                <span className="text-right font-sans text-[14px] tabular-nums text-text">
                  {formatTokens(agent.totalTokens)}
                </span>
                <span className="text-right font-sans text-[13px] tabular-nums text-text-subtle">
                  {formatShare((agent.totalTokens / data.totalTokens) * 100)}%
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Avatar({ agent }: { agent: AgentTokenUsageSummary }) {
  return agent.avatarUrl ? (
    <img src={agent.avatarUrl} alt="" className="size-8 shrink-0 rounded-lg object-cover ring-1 ring-border-soft" />
  ) : (
    <span
      aria-hidden
      className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-raised font-sans text-[13px] font-semibold text-text-muted ring-1 ring-border-soft"
    >
      {initialOf(agent.agentName)}
    </span>
  );
}

/**
 * Registry order is not usage order, so the panel sorts. Ties break on name so
 * two idle agents do not swap places between refetches.
 */
export function rankAgents(agents: AgentTokenUsageSummary[]): AgentTokenUsageSummary[] {
  return [...agents].sort(
    (a, b) => b.totalTokens - a.totalTokens || a.agentName.localeCompare(b.agentName),
  );
}

/**
 * One rule for both ends of the range, so a rounded `0%` never appears next to
 * a `54%` and reads as "used nothing".
 */
export function formatShare(share: number): string {
  return share.toFixed(share < 0.95 ? 1 : 0);
}

export function commonCoverageStart(values: Array<string | undefined>): string | undefined {
  if (values.length === 0 || values.some((value) => !value)) return undefined;
  // The aggregate is exact only once every included agent is covered.
  return (values as string[]).sort().at(-1);
}
