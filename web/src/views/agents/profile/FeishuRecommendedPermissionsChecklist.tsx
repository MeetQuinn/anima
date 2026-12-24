import { Check, ChevronRight, ExternalLink, RotateCw, X } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  FEISHU_RECOMMENDED_SCOPES,
  type AgentFeishuRecommendedScopeStatusItem,
  type AgentFeishuScopeAuthUrl,
  type AgentFeishuScopeStatus,
} from '@shared/agent-config';
import { dialogButton, Notice, StepActions } from './Connection';
import { feishuOfficialScopeName } from './feishu-scope-names';
import { Step } from './Steps';

// Shared "Authorize Feishu permissions" guided checklist. Rendered by both the
// onboarding Step 3 surface and the agent-profile diagnostic card so the two
// stay visually and behaviourally identical: add the permissions in Feishu,
// publish a new app version by hand, then recheck. The two surfaces differ only
// in their wrappers (onboarding adds a Skip control + connected handoff; the
// profile adds a connected/healthy success state and a render-null guard).

// The rows both surfaces render. Lives here rather than in either caller so the
// "behaviourally identical" promise above holds by construction: the two used to
// keep byte-identical private copies, which is exactly how they'd drift apart.
export function recommendedScopesForDisplay(
  data: AgentFeishuScopeStatus | undefined,
): AgentFeishuRecommendedScopeStatusItem[] {
  // Always show the full recommended set (with each scope's grant flag) so the
  // list can mark passed vs still-missing after a recheck instead of dropping
  // the granted rows.
  if (data?.recommended.scopes.length) {
    return data.recommended.scopes;
  }
  return FEISHU_RECOMMENDED_SCOPES.map((scope) => ({
    capability: scope.capability,
    description: scope.description,
    granted: false,
    label: scope.label,
    scope: scope.scope,
  }));
}

// The recheck-came-back-still-missing verdict. The diagnosis depends on whether
// ANY recommended scope came through: zero granted means the manual publish
// almost certainly didn't happen (the most common cause); a partial grant means
// the publish DID happen, so the real fix is adding the still-missing scopes in
// the console and publishing again. Keying the copy off `anyGranted` keeps the
// diagnosis honest in both states instead of always blaming the publish step.
function RecheckMissingVerdict({ anyGranted }: { anyGranted: boolean }) {
  return anyGranted ? (
    <Notice title="Some permissions aren’t active yet">
      Add the missing ones in Feishu, publish a new version, then recheck.
    </Notice>
  ) : (
    <Notice title="Permissions aren’t active yet">
      Publish a new version in Feishu, wait a moment, then recheck.
    </Notice>
  );
}

interface ChecklistProps {
  scopes: AgentFeishuRecommendedScopeStatusItem[];
  authUrl?: string;
  authUrls?: AgentFeishuScopeAuthUrl[];
  /**
   * A recheck ran and at least one recommended scope is still ungranted: shows
   * the red verdict banner, force-opens the list, and
   * gives every permission row a verdict marker (green check if that scope came
   * back granted, red cross if still ungranted). Stays false until a recheck so
   * the rows stay neutral gray dots and we never assert a pass/fail before
   * actually checking (#222).
   */
  confirmedMissing: boolean;
  showPerms: boolean;
  onTogglePerms: () => void;
  onRecheck: () => void;
  isRechecking: boolean;
  /** Small status line under the steps (last-check / could-not-check). */
  statusLine?: ReactNode;
  /** On a step of its own, already named by its heading: it ends with the check, or without it. */
  onSkip?: () => void;
}

export function FeishuRecommendedPermissionsChecklist({
  scopes,
  authUrl,
  authUrls,
  confirmedMissing,
  showPerms,
  onTogglePerms,
  onRecheck,
  isRechecking,
  statusLine,
  onSkip,
}: ChecklistProps) {
  const open = showPerms || confirmedMissing;
  const permissionLinks = authUrls?.length
    ? authUrls
    : authUrl
      ? [{ authUrl, label: 'Recommended permissions', scopes: [] }]
      : [];
  // aria-disabled, not disabled: a focused button that turns disabled drops focus to
  // the page, out of the dialog.
  const check = (
    <Button
      variant={onSkip ? 'default' : 'outline'}
      onClick={() => {
        if (!isRechecking) onRecheck();
      }}
      aria-disabled={isRechecking}
      className={`${dialogButton} aria-disabled:cursor-not-allowed aria-disabled:opacity-50`}
    >
      <RotateCw className={`size-3.5 ${isRechecking ? 'animate-spin' : ''}`} aria-hidden="true" />
      {isRechecking ? 'Checking…' : confirmedMissing ? 'Recheck permissions' : 'Check permissions'}
    </Button>
  );
  return (
    <section className={onSkip ? '' : 'space-y-4 border-y border-border-soft py-5'}>
      {!onSkip && (
        <h4 className="font-serif text-[16px] font-semibold leading-6 text-text">Authorize Feishu permissions</h4>
      )}

      {confirmedMissing && (
        <div className={onSkip && 'mb-4'}>
          <RecheckMissingVerdict anyGranted={scopes.some((s) => s.granted)} />
        </div>
      )}

      <ol>
        <Step n={1} state="open" title="Add the permissions">
          {permissionLinks.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {permissionLinks.map((link) => (
                <a
                  key={`${link.label}:${link.authUrl}`}
                  href={link.authUrl}
                  rel="noreferrer"
                  target="_blank"
                  className={cn(buttonVariants({ variant: 'outline', className: dialogButton }))}
                >
                  {link.label} <ExternalLink className="size-3.5" aria-hidden="true" />
                </a>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={onTogglePerms}
            aria-expanded={open}
            className="flex min-h-[44px] items-center gap-1.5 font-sans text-[13px] text-text-muted hover:text-text md:min-h-0"
          >
            <ChevronRight className={`size-3.5 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
            {open ? 'Hide permissions' : 'Show permissions'}
          </button>
          {open && (
            <ul className="max-h-72 space-y-1 overflow-y-auto pr-1">
              {scopes.map((scope) => (
                <li
                  key={scope.scope}
                  className="flex items-start gap-2 font-sans text-[12px] leading-[18px] text-text-muted"
                >
                  {!confirmedMissing ? (
                    // Default / pre-check: neutral gray dot, no pass/fail claim.
                    <span className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-text-subtle/50" aria-hidden />
                  ) : scope.granted ? (
                    // Post-check, this scope came back granted: green check.
                    <Check className="mt-0.5 size-3.5 shrink-0 text-health-ok" strokeWidth={2.75} aria-hidden />
                  ) : (
                    // Post-check, still ungranted: red cross.
                    <X className="mt-0.5 size-3.5 shrink-0 text-health-error" strokeWidth={2.75} aria-hidden />
                  )}
                  <span>{feishuOfficialScopeName(scope.scope, scope.label)}</span>
                </li>
              ))}
            </ul>
          )}
        </Step>
        <Step n={2} state="open" title="Publish a new app version" last={!!onSkip}>
          {onSkip && statusLine}
        </Step>
        {!onSkip && (
          <Step n={3} state="open" title="Verify" last>
            {check}
            {statusLine}
          </Step>
        )}
      </ol>

      {onSkip && <StepActions skip={{ label: 'Skip for now', onClick: onSkip }}>{check}</StepActions>}
    </section>
  );
}
