import { formatTokens, formatUptime, shortIso } from '@/lib/format';
import type { AgentSessionSummary, ProviderSessionStatsSummary } from '@shared/snapshot';
import { STAT_GRID, Stat } from './Primitives';

// Context occupancy gauge — % to compact (claude), % to a new session (agy with a
// limit set, where Anima starts one because agy's ACP server doesn't compact there)
// or % full (codex, and agy compacting at its own point).
export function ContextOccupancy({ stats }: { stats?: ProviderSessionStatsSummary }) {
  if (!stats || stats.currentContextTokens === undefined) {
    // Only show a hint when stats exist but context is pending (e.g. between
    // compactions). When there are no stats at all the agent hasn't run yet —
    // show a plain dash with no confusing provider message.
    const hint =
      stats?.autoCompactWindow && stats.autoCompactWindow > 0 ? 'awaiting next turn' : null;
    return (
      <Stat label="Context" value="—" className="col-span-2">
        {hint}
      </Stat>
    );
  }
  const used = stats.currentContextTokens;
  const compactWindow = stats.autoCompactWindow;
  const modelWindow = stats.contextWindow;
  // Prefer "% to compact" when the compact threshold is within the model window.
  // If auto-compact is set above the model window (e.g. Claude default 272k vs a
  // 200k model), the model window is the binding constraint — use it as denom.
  const compactIsBinding =
    !!compactWindow &&
    compactWindow > 0 &&
    (modelWindow === undefined || modelWindow <= 0 || compactWindow <= modelWindow);
  const gauge = compactIsBinding
    ? {
        denom: compactWindow!,
        label: stats.runtimeKind === 'antigravity-cli' ? 'to new session' : 'to compact',
        detail: [
          `${formatTokens(used)} / ${formatTokens(compactWindow!)}`,
          modelWindow ? `model window ${formatTokens(modelWindow)}` : null,
        ]
          .filter(Boolean)
          .join(' · '),
      }
    : modelWindow && modelWindow > 0
      ? {
          denom: modelWindow,
          label: 'full',
          // Model window is the binding constraint — don't also print a
          // higher auto-compact threshold (e.g. Claude default 272k).
          detail: `${formatTokens(used)} / ${formatTokens(modelWindow)} model window`,
        }
      : null;
  if (gauge) {
    const pct = Math.min(100, Math.round((used / gauge.denom) * 100));
    const fill = pct >= 90 ? 'bg-health-error' : pct >= 75 ? 'bg-health-warn' : 'bg-accent';
    return (
      <Stat label="Context" value={`${pct}%`} aside={gauge.label} className="col-span-2">
        <div className="mb-2 mt-1.5 h-[3px] max-w-72 overflow-hidden rounded-full bg-border-soft">
          <span className={`block h-full rounded-full ${fill}`} style={{ width: `${pct}%` }} />
        </div>
        {gauge.detail}
      </Stat>
    );
  }
  return <Stat label="Context" value={formatTokens(used)} aside="tokens" className="col-span-2" />;
}

// ── This Session block ───────────────────────────────────────────────────────

// Session vitals as one horizontal strip (wraps on narrow screens): the
// context gauge is the star, compactions and uptime read alongside it.
// These are the most-glanced facts on the page, so they sit high - right
// under the Setup ledger, above the transport sections.
export function SessionSection({
  stats,
  session,
  now,
}: {
  stats?: ProviderSessionStatsSummary;
  session?: AgentSessionSummary;
  now: Date;
}) {
  const startedAt = session?.currentStartedAt ?? session?.createdAt;
  return (
    <div className={`${STAT_GRID} pt-1`}>
      <ContextOccupancy stats={stats} />
      <Stat label="Compactions" value={stats?.sessionCompactionCount ?? '—'} />
      <Stat label="Started" value={startedAt ? shortIso(startedAt) : '—'}>
        {startedAt && `up ${formatUptime(startedAt, now)}`}
      </Stat>
    </div>
  );
}
