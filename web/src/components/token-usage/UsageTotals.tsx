import type { TokenUsageTotals } from '@shared/agent-token-usage';
import { formatTokens } from '@/lib/format';
import { STAT_GRID, Stat } from '@/views/agents/profile/Primitives';

export function UsageTotals({ totals }: { totals: TokenUsageTotals }) {
  return (
    <div className={STAT_GRID}>
      <Stat label="Uncached input" value={formatTokens(totals.inputTokens)} />
      <Stat label="Cache read" value={formatTokens(totals.cacheReadInputTokens)} />
      <Stat label="Cache write" value={formatTokens(totals.cacheCreationInputTokens)} />
      <Stat label="Output" value={formatTokens(totals.outputTokens)} />
    </div>
  );
}
