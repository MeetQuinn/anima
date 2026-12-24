import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { renderInlineCode } from '@/lib/inline-code';
import { providerLabelList, providerValueLabel } from '@/lib/provider-display';
import { InlineError } from '@/views/agents/profile/Connection';
import type { ProviderCatalogEntry } from '@shared/provider-catalog';
import type { useRuntimePick } from './useRuntimePick';

const trigger =
  '!h-11 w-full min-w-0 rounded-none border-0 px-3.5 type-body md:!h-10';
// The menu holds what its narrow trigger cuts off.
const menu = 'w-auto min-w-(--anchor-width) max-w-[22rem]';

/** Provider, model and effort: three choices that make one answer, so one field. */
export function RuntimePicker({ pick, labelledBy }: { pick: ReturnType<typeof useRuntimePick>; labelledBy: string }) {
  if (pick.nothingReady) {
    // Claude Code first: it is what a new agent would have started on.
    const [first] = pick.missing;
    return (
      <div className="space-y-1 rounded-md bg-health-warn-soft/70 px-3.5 py-3 type-ui text-text-muted">
        <p className="font-medium text-health-warn-ink">
          No providers detected. Install {providerLabelList(pick.providers)} first.
        </p>
        {first && <p>{renderInlineCode(first.hint)}</p>}
        <Button variant="outline" disabled={pick.checking} onClick={pick.checkAgain} className="mt-2">
          {pick.checking ? 'Checking…' : 'Check again'}
        </Button>
      </div>
    );
  }
  const hints = new Map(pick.missing.map((item) => [item.kind, item]));
  return (
    <div className="space-y-2">
      <div
        role="group"
        aria-labelledby={labelledBy}
        className="flex flex-col divide-y divide-border-soft overflow-hidden rounded-md border border-border-soft bg-surface-raised sm:flex-row sm:divide-x sm:divide-y-0"
      >
        <Pick
          wide
          value={pick.provider?.kind ?? ''}
          onChange={(value) => pick.pickProvider(value as ProviderCatalogEntry['kind'])}
          show={(value) => pick.providers.find((entry) => entry.kind === value)?.label ?? value}
        >
          {pick.providers.map((entry) => {
            const hint = hints.get(entry.kind);
            return (
              <SelectItem key={entry.kind} value={entry.kind} disabled={Boolean(hint)} className="data-disabled:opacity-100">
                {hint ? (
                  <span className="flex flex-col !items-start !gap-0 py-1">
                    <span className="text-text-muted">
                      {hint.label} ({hint.status})
                    </span>
                    <span className="type-ui text-text-subtle">{renderInlineCode(hint.hint)}</span>
                  </span>
                ) : (
                  entry.label
                )}
              </SelectItem>
            );
          })}
        </Pick>
        <Pick value={pick.model} onChange={pick.pickModel} show={(value) => providerValueLabel(value, pick.provider)}>
          {(pick.provider?.models ?? []).map((model) => (
            <SelectItem key={model} value={model}>
              {providerValueLabel(model, pick.provider)}
            </SelectItem>
          ))}
        </Pick>
        {pick.efforts.length > 0 && (
          <Pick value={pick.effort} onChange={pick.pickEffort} show={(value) => providerValueLabel(value)}>
            {pick.efforts.map((effort) => (
              <SelectItem key={effort} value={effort}>
                {providerValueLabel(effort)}
              </SelectItem>
            ))}
          </Pick>
        )}
      </div>
      {pick.checkError && (
        <InlineError>
          Provider check failed: {pick.checkError instanceof Error ? pick.checkError.message : String(pick.checkError)}
        </InlineError>
      )}
    </div>
  );
}

function Pick({
  wide = false,
  value,
  onChange,
  show,
  children,
}: {
  /** The provider's name is the longest of the three. */
  wide?: boolean;
  value: string;
  onChange: (value: string) => void;
  /** Base UI shows the raw value until its items register, so the label is resolved here. */
  show: (value: string) => string;
  children: ReactNode;
}) {
  return (
    <div className={`min-w-0 ${wide ? 'sm:flex-[1.2]' : 'sm:flex-1'}`}>
      <Select value={value} onValueChange={(next) => next && onChange(next)}>
        <SelectTrigger className={trigger}>
          <SelectValue>{(shown: string) => show(shown)}</SelectValue>
        </SelectTrigger>
        <SelectContent className={menu}>{children}</SelectContent>
      </Select>
    </div>
  );
}
