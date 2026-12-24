import type { TokenUsageTotals } from '@shared/agent-token-usage';
import { formatTokens } from '@/lib/format';
import { Stat, Stats } from '@/components/ui/rows';

export function UsageTotals({ totals }: { totals: TokenUsageTotals }) {
  return (
    <Stats>
      <Stat label="Uncached input" value={formatTokens(totals.inputTokens)} />
      <Stat label="Cache read" value={formatTokens(totals.cacheReadInputTokens)} />
      <Stat label="Cache write" value={formatTokens(totals.cacheCreationInputTokens)} />
      <Stat label="Output" value={formatTokens(totals.outputTokens)} />
    </Stats>
  );
}
