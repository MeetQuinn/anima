import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CircleAlert, Loader2 } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';

import { fetchAgentFeishuScopeStatus } from '@/api/agents';
import { Button } from '@/components/ui/button';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import {
  FEISHU_PERMISSION_STEPS,
  FeishuPermissionSteps,
  recommendedScopesForDisplay,
} from './FeishuRecommendedPermissionsChecklist';
import { dialogButton, StepActions } from './Connection';
import { Step } from './Steps';
import { queryKeys } from '@/lib/query-keys';
import { FEISHU_RECOMMENDED_SCOPES, type AgentFeishuScopeStatus } from '@shared/agent-config';

/**
 * The rest of connecting Feishu, once there is an app (`children`, the step that made it):
 * the permissions Feishu only gives by hand. Moves on by itself once they are there, so
 * nobody has to confirm that nothing is left to do.
 */
export function RecommendedPermissionsState({
  agentId,
  onContinue,
  preview,
  children,
}: {
  agentId: string;
  onContinue: () => void;
  preview?: boolean;
  children?: ReactNode;
}) {
  const [recheckResult, setRecheckResult] = useState<'granted' | 'missing' | null>(null);
  const [showPerms, setShowPerms] = useState(false);
  const [skipModal, setSkipModal] = useState(false);
  const scopeQuery = useQuery({
    queryKey: queryKeys.agentFeishuScopes(agentId),
    queryFn: () => fetchAgentFeishuScopeStatus(agentId),
    enabled: !preview,
  });
  const { isError, isFetching, refetch } = scopeQuery;
  const data = preview ? previewRecommendedScopeStatus() : scopeQuery.data;
  const state = data?.recommended.state;
  const effectiveState = recheckResult ?? state;

  async function handleRecheck() {
    setRecheckResult(null);
    const result = await refetch();
    const nextState = result.data?.recommended.state;
    if (nextState === 'granted' || nextState === 'missing') setRecheckResult(nextState);
  }

  const granted = effectiveState === 'granted';
  const continued = useRef(false);
  useEffect(() => {
    if (!granted || continued.current) return;
    continued.current = true;
    onContinue();
  }, [granted, onContinue]);

  if (granted || (!data && !isError)) {
    return (
      <ol>
        {children}
        <Step n={2} state={granted ? 'done' : 'active'} title={FEISHU_PERMISSION_STEPS[0]}>
          {!granted && (
            <p className="flex items-center gap-2 font-sans text-[13px] leading-5 text-text-muted">
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              Checking permissions…
            </p>
          )}
        </Step>
        <Step n={3} state={granted ? 'done' : 'upcoming'} title={FEISHU_PERMISSION_STEPS[1]} last />
      </ol>
    );
  }

  const authUrl = data?.recommended.authUrl;
  const authUrls = data?.recommended.authUrls;
  const scopes = recommendedScopesForDisplay(data);
  const confirmedMissing = recheckResult === 'missing';
  return (
    <>
      <ol>
        {children}
        <FeishuPermissionSteps
          from={2}
          primary
          scopes={scopes}
          authUrl={authUrl}
          authUrls={authUrls}
          confirmedMissing={confirmedMissing}
          showPerms={showPerms}
          onTogglePerms={() => setShowPerms((v) => !v)}
          onRecheck={() => void handleRecheck()}
          isRechecking={isFetching}
          statusLine={
            <>
              {data?.recommended.message && recheckResult !== 'missing' && (
                <div className="break-words font-sans text-[12px] leading-[18px] text-text-subtle">
                  Last check: {data.recommended.message}
                </div>
              )}
              {isError && !data?.recommended.message && (
                <div className="font-sans text-[12px] leading-[18px] text-text-subtle">
                  Couldn’t check Feishu permissions.
                </div>
              )}
            </>
          }
        />
      </ol>
      <StepActions skip={{ label: 'Skip for now', onClick: () => setSkipModal(true) }} />

      {skipModal && (
        <SkipWarningDialog
          onKeepSettingUp={() => setSkipModal(false)}
          onSkipAnyway={() => {
            setSkipModal(false);
            onContinue();
          }}
        />
      )}
    </>
  );
}

/**
 * The skip warning, as its own mounted component.
 *
 * It is a separate component so that its focus registration cannot outlive the
 * node it belongs to. Calling `useDialogFocus(skipModal)` from the parent looked
 * equivalent and was not: the parent returns early while the permissions query
 * is loading and again once the scopes read `granted`, and neither of those
 * returns clears `skipModal`. A background refetch that flips the step to
 * granted therefore removed the dialog while the hook stayed registered with
 * `open === true` — a layer in the focus stack with nothing rendered under it,
 * which never pops and holds focus ownership for the rest of the session.
 *
 * The alternative was to recompute the parent's early-return conditions into the
 * hook's `open` argument. That is the same condition written twice, and the copy
 * in the hook call is the one nobody updates when a branch is added. Mounting is
 * the condition, so the hook reads it by being here.
 */
function SkipWarningDialog({
  onKeepSettingUp,
  onSkipAnyway,
}: {
  onKeepSettingUp: () => void;
  onSkipAnyway: () => void;
}) {
  // Mounted only while open, so `open` is constant true for this instance.
  const { dialogRef, initialFocusRef, titleId, descriptionId } = useDialogFocus(true);

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
    >
      <div className="w-full max-w-sm space-y-4 rounded-lg border border-border-soft bg-surface px-5 py-4 shadow-lg">
        <div className="flex items-start gap-2.5">
          <CircleAlert className="mt-0.5 h-[18px] w-[18px] shrink-0 text-health-error" aria-hidden />
          <div className="space-y-1.5">
            <div
              id={titleId}
              className="font-serif text-[14px] font-semibold leading-tight text-text"
            >
              Skip recommended permissions?
            </div>
            <p id={descriptionId} className="font-serif text-[13px] leading-relaxed text-text-muted">
              Your bot can still send and receive messages, but it won’t show teammate names, find
              people by email or phone, work fully in group chats with people and other bots, or use
              Feishu Drive and Docs until you add these permissions and publish a new app version.
              You can finish this anytime in the agent’s profile.
            </p>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2 pt-0.5">
          <Button variant="ghost" className={`${dialogButton} text-text-muted`} onClick={onSkipAnyway}>
            Skip anyway
          </Button>
          <Button ref={initialFocusRef} className={dialogButton} onClick={onKeepSettingUp}>
            Continue setup
          </Button>
        </div>
      </div>
    </div>
  );
}

function previewRecommendedScopeStatus(): AgentFeishuScopeStatus {
  const scopes = FEISHU_RECOMMENDED_SCOPES.map((scope) => ({
    capability: scope.capability,
    description: scope.description,
    granted: false,
    label: scope.label,
    scope: scope.scope,
  }));
  return {
    appId: 'cli_preview',
    connected: true,
    profileName: {
      authUrl: 'https://open.feishu.cn/app/cli_preview/auth?preview=recommended-scopes',
      granted: false,
      scope: 'contact:user.basic_profile:readonly',
      state: 'missing',
    },
    recommended: {
      authUrl: 'https://open.feishu.cn/app/cli_preview/auth?preview=recommended-scopes',
      authUrls: [{
        authUrl: 'https://open.feishu.cn/app/cli_preview/auth?preview=recommended-scopes',
        label: 'Recommended permissions',
        scopes: scopes.map((scope) => scope.scope),
      }],
      granted: false,
      missingScopes: scopes.map((scope) => scope.scope),
      scopes,
      state: 'missing',
    },
  };
}
