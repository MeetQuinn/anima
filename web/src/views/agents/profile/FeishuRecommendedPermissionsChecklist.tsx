import { Check, ChevronRight, ExternalLink, RotateCw, X } from 'lucide-react';
import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import {
  FEISHU_RECOMMENDED_SCOPES,
  type AgentFeishuRecommendedScopeStatusItem,
  type AgentFeishuScopeAuthUrl,
  type AgentFeishuScopeStatus,
} from '@shared/agent-config';
import { buttonRow, dialogButton, Notice, quietLink } from './Connection';
import { feishuOfficialScopeName } from './feishu-scope-names';
import { Step } from './Steps';

// What Feishu only gives by hand: add the permissions there, publish a new app
// version, then check. The connect flow and the Feishu row's dialog both show these
// steps, so the two stay identical; they differ only in what is around them.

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

export const FEISHU_PERMISSION_STEPS = ['Add the permissions', 'Publish a new app version'] as const;

interface PermissionStepsProps {
  /** The number of the first of the two: they follow whatever came before them. */
  from?: number;
  /** The check is what the reader is here for, not one thing in a dialog among others. */
  primary?: boolean;
  scopes: AgentFeishuRecommendedScopeStatusItem[];
  authUrl?: string;
  authUrls?: AgentFeishuScopeAuthUrl[];
  /**
   * A recheck ran and at least one recommended scope is still ungranted: shows
   * the red verdict and gives every permission row a marker (green check if that
   * scope came back granted, red cross if still ungranted). Stays false until a
   * recheck so the rows stay neutral gray dots and we never assert a pass/fail
   * before actually checking (#222). The list stays as the reader left it: opening
   * it here would push the verdict and the button they just pressed out of view.
   */
  confirmedMissing: boolean;
  showPerms: boolean;
  onTogglePerms: () => void;
  onRecheck: () => void;
  isRechecking: boolean;
  /** Small status line under the check (last-check / could-not-check). */
  statusLine?: ReactNode;
}

/** Two steps of a list: what to add in Feishu, and the publish that makes it count, with the check. */
export function FeishuPermissionSteps({
  from = 1,
  primary = false,
  scopes,
  authUrl,
  authUrls,
  confirmedMissing,
  showPerms,
  onTogglePerms,
  onRecheck,
  isRechecking,
  statusLine,
}: PermissionStepsProps) {
  const links = authUrls?.length
    ? authUrls
    : authUrl
      ? [{ authUrl, label: 'Recommended permissions', scopes: [] }]
      : [];
  return (
    <>
      <Step n={from} state="open" title={FEISHU_PERMISSION_STEPS[0]}>
        {links.length > 1 && (
          <p className="font-sans text-[13px] leading-5 text-text-muted">Open each group and approve it in Feishu.</p>
        )}
        {links.length > 0 && (
          <ul className="flex flex-col items-start md:gap-1.5">
            {links.map((link) => (
              <li key={`${link.label}:${link.authUrl}`}>
                <a href={link.authUrl} rel="noreferrer" target="_blank" className={`${quietLink} gap-1.5 !text-text`}>
                  {link.label} <ExternalLink className="size-3 text-text-muted" aria-hidden="true" />
                </a>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          onClick={onTogglePerms}
          aria-expanded={showPerms}
          className="flex min-h-[44px] items-center gap-1.5 font-sans text-[13px] text-text-muted hover:text-text md:min-h-0"
        >
          <ChevronRight className={`size-3.5 transition-transform ${showPerms ? 'rotate-90' : ''}`} aria-hidden="true" />
          {showPerms ? 'Hide permissions' : 'Show permissions'}
        </button>
        {showPerms && (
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
      <Step n={from + 1} state="open" title={FEISHU_PERMISSION_STEPS[1]} last>
        <p className="font-sans text-[13px] leading-5 text-text-muted">The permissions don’t work until you do.</p>
        {confirmedMissing && <RecheckMissingVerdict anyGranted={scopes.some((s) => s.granted)} />}
        {/* aria-disabled, not disabled: a focused button that turns
            disabled drops focus to the page, out of the dialog. */}
        <div className={buttonRow}>
          <Button
            variant={primary ? 'default' : 'outline'}
            onClick={() => {
              if (!isRechecking) onRecheck();
            }}
            aria-disabled={isRechecking}
            className={`${dialogButton} aria-disabled:cursor-not-allowed aria-disabled:opacity-50`}
          >
            <RotateCw className={`size-3.5 ${isRechecking ? 'animate-spin' : ''}`} aria-hidden="true" />
            {isRechecking ? 'Checking…' : confirmedMissing ? 'Recheck permissions' : 'Check permissions'}
          </Button>
        </div>
        {statusLine}
      </Step>
    </>
  );
}

/** The same two steps on their own, for an agent that is already in Feishu. */
export function FeishuRecommendedPermissionsChecklist(props: PermissionStepsProps) {
  return (
    <section className="space-y-4 border-y border-border-soft py-5">
      <h4 className="font-serif text-[16px] font-semibold leading-6 text-text">Authorize Feishu permissions</h4>
      <ol>
        <FeishuPermissionSteps {...props} />
      </ol>
    </section>
  );
}
