import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';

import { fetchAgentFeishuScopeStatus } from '@/api/agents';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Working } from '@/components/ui/notice';
import { Step, StepActions } from '@/components/ui/steps';
import {
  FEISHU_PERMISSION_STEPS,
  FeishuPermissionSteps,
  recommendedScopesForDisplay,
} from './FeishuRecommendedPermissionsChecklist';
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
          {!granted && <Working>Checking permissions…</Working>}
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
                <div className="break-words type-ui text-text-subtle">
                  Last check: {data.recommended.message}
                </div>
              )}
              {isError && !data?.recommended.message && (
                <div className="type-ui text-text-subtle">
                  Couldn’t check Feishu permissions.
                </div>
              )}
            </>
          }
        />
      </ol>
      <StepActions skip={{ label: 'Skip for now', onClick: () => setSkipModal(true) }} />

      {/* Mounted only here: once the permissions come through, this branch goes and takes the question with it. */}
      {skipModal && (
        <ConfirmDialog
          open
          title="Skip recommended permissions?"
          description="Your bot can still send and receive messages, but it won’t show teammate names, find people by email or phone, work fully in group chats with people and other bots, or use Feishu Drive and Docs until you add these permissions and publish a new app version. You can finish this anytime in the agent’s profile."
          confirmLabel="Skip anyway"
          confirmVariant="quiet"
          cancelLabel="Continue setup"
          onCancel={() => setSkipModal(false)}
          onConfirm={() => {
            setSkipModal(false);
            onContinue();
          }}
        />
      )}
    </>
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
