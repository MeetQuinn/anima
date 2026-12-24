import type { ProviderUsageWindow } from '@shared/provider-usage';
import { formatReset, meterColor } from './format';

/** One allowance: how much is left of it, and when it fills up again. */
export function WindowRow({ w, now }: { w: ProviderUsageWindow; now: Date }) {
  const left = Math.round(w.remainingPercent);
  return (
    <div className="min-w-0 font-sans text-[13px] leading-5">
      <div className="flex items-baseline gap-x-2">
        <span className="truncate text-text-muted">{w.label}</span>
        {w.resetsAt && <span className="truncate text-text-subtle">resets in {formatReset(w.resetsAt, now)}</span>}
        <span className="ml-auto shrink-0 tabular-nums text-text">{left}% left</span>
      </div>
      <div
        role="meter"
        aria-label={`${w.label} remaining`}
        aria-valuenow={left}
        aria-valuemin={0}
        aria-valuemax={100}
        className="mt-1.5 h-1 overflow-hidden rounded-full bg-border-soft/60"
      >
        <div
          className={`h-full rounded-full transition-[width] duration-300 ${meterColor(left)}`}
          style={{ width: `${left}%` }}
        />
      </div>
    </div>
  );
}
