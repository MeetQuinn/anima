import { useEffect, useRef, useState } from 'react';

import {
  connectAgentFeishu,
  refreshDashboardData,
  startAgentFeishuAppRegistration,
} from '@/api/agents';
import { Button } from '@/components/ui/button';
import { buttonRow, dialogButton, InlineError, Notice, StepActions, type StepAction } from './Connection';
import { RecommendedPermissionsState } from './FeishuPermissionsStep';
import { FEISHU_PERMISSION_STEPS } from './FeishuRecommendedPermissionsChecklist';
import { Step } from './Steps';
import {
  isFeishuRegistrationActive,
  useFeishuRegistrationPoll,
} from '@/hooks/useFeishuRegistrationPoll';
import {
  FEISHU_CONNECT_SLOW_SOFTEN_MS,
  FeishuConnectAffordances,
  FeishuCreatingAppLabel,
  FeishuExistingCredentialsCard,
  FeishuSlowLine,
} from './feishu-connect-shared';
import type { AgentFeishuRegisterAppStatus } from '@shared/agent-config';

interface Props {
  agentId: string;
  agentName?: string;
  /** To the choice of places. */
  back?: StepAction;
  /** The agent is in Feishu and the dashboard knows it: on to the permissions. */
  connected?: boolean;
  /** Saving an existing app: no leaving until it is known how that ended. */
  onBusyChange?: (busy: boolean) => void;
  /** How it connected: only an app Anima made knows its owner and greets them. */
  onConnect?: (source: 'registerApp' | 'manual') => void;
  onDone?: () => void;
}

type SetupMode = 'create' | 'existing';
type ExistingModeReason = 'manual' | 'failed';

const CREATE_APP_FALLBACK_ERROR = 'Couldn’t create your Feishu app.';

export function FeishuConnectStepper({ agentId, agentName, back, connected = false, onBusyChange, onConnect, onDone }: Props) {
  const defaultBotName = agentName?.trim() || 'Anima {user}';
  const [setupMode, setSetupMode] = useState<SetupMode>('create');
  const [existingReason, setExistingReason] = useState<ExistingModeReason>('manual');
  const [appId, setAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [registration, setRegistration] = useState<AgentFeishuRegisterAppStatus | null>(null);
  const [registering, setRegistering] = useState(false);
  const [registeringSlow, setRegisteringSlow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const createRunRef = useRef(0);
  const mountedRef = useRef(true);
  const slowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const disabled = saving || !appId.trim() || !appSecret.trim();
  const registrationActive = Boolean(isFeishuRegistrationActive(registration));
  const verificationUrl = registration?.verificationUrl;
  const showingQr = Boolean(registrationActive && verificationUrl);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      createRunRef.current += 1;
      clearSlowTimer();
    };
  }, []);

  useEffect(() => {
    onBusyChange?.(saving);
    return () => onBusyChange?.(false);
  }, [saving, onBusyChange]);

  useFeishuRegistrationPoll({
    agentId,
    enabled: registrationActive,
    registration,
    onStatus: (next) => {
      setRegistration(next);
      if (next.verificationUrl) clearSlowTimer();
      if (next.state === 'connected') {
        setSaved(true);
        clearSlowTimer();
        refreshDashboardData();
        onConnect?.('registerApp');
      }
      if (next.state === 'failed') {
        clearSlowTimer();
        setExistingReason('failed');
        setError(next.error?.description ?? next.error?.message);
        setSetupMode('existing');
      }
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : 'Couldn’t check Feishu app setup status. Try again.');
    },
  });

  function clearSlowTimer() {
    if (slowTimerRef.current === null) return;
    clearTimeout(slowTimerRef.current);
    slowTimerRef.current = null;
  }

  function startSlowTimer() {
    clearSlowTimer();
    setRegisteringSlow(false);
    slowTimerRef.current = setTimeout(() => {
      setRegisteringSlow(true);
    }, FEISHU_CONNECT_SLOW_SOFTEN_MS);
  }

  function isCurrentCreateRun(runId: number): boolean {
    return mountedRef.current && createRunRef.current === runId;
  }

  async function handleRegisterApp() {
    if (registering) return;
    const runId = createRunRef.current + 1;
    createRunRef.current = runId;
    setRegistering(true);
    startSlowTimer();
    setError(undefined);
    setSaved(false);
    try {
      const next = await startAgentFeishuAppRegistration(agentId, {
        botName: defaultBotName,
      });
      if (!isCurrentCreateRun(runId)) return;
      setRegistration(next);
      if (next.state === 'connected') {
        setSaved(true);
        clearSlowTimer();
        refreshDashboardData();
        onConnect?.('registerApp');
      } else if (next.state === 'failed') {
        clearSlowTimer();
        setExistingReason('failed');
        setError(next.error?.description ?? next.error?.message);
        setSetupMode('existing');
      } else if (next.verificationUrl) {
        clearSlowTimer();
      }
    } catch (err) {
      if (!isCurrentCreateRun(runId)) return;
      clearSlowTimer();
      setError(err instanceof Error && err.message ? err.message : CREATE_APP_FALLBACK_ERROR);
      setExistingReason('failed');
      setSetupMode('existing');
    } finally {
      if (isCurrentCreateRun(runId)) setRegistering(false);
    }
  }

  async function handleConnect() {
    if (disabled) return;
    createRunRef.current += 1;
    clearSlowTimer();
    setRegistration(null);
    setRegistering(false);
    setRegisteringSlow(false);
    setSaving(true);
    setError(undefined);
    try {
      await connectAgentFeishu(agentId, {
        appId: appId.trim(),
        appSecret: appSecret.trim(),
      });
      setSaved(true);
      setAppSecret('');
      refreshDashboardData();
      onConnect?.('manual');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Couldn’t connect to Feishu. Check your App ID and App Secret and try again.',
      );
    } finally {
      setSaving(false);
    }
  }

  function showExistingCredentials(reason: ExistingModeReason) {
    setExistingReason(reason);
    setSetupMode('existing');
  }

  function showCreate() {
    setSetupMode('create');
    setError(undefined);
  }

  function retryCreateApp() {
    clearSlowTimer();
    setRegistration(null);
    setError(undefined);
    setExistingReason('manual');
    setSetupMode('create');
    void handleRegisterApp();
  }

  const creating = registering || registrationActive;
  const useExisting = (
    <Button type="button" variant="outline" className={dialogButton} onClick={() => showExistingCredentials('manual')}>
      Use an existing app
    </Button>
  );
  // The app is made: from here on the rest is about its permissions.
  const made = saved || connected;

  function appStep() {
    if (setupMode === 'existing')
      return (
        <ExistingCredentialsForm
          appId={appId}
          appSecret={appSecret}
          disabled={disabled}
          reason={existingReason}
          saving={saving}
          onAppId={setAppId}
          onAppSecret={setAppSecret}
          onCreate={showCreate}
          onRetry={retryCreateApp}
          onSubmit={() => void handleConnect()}
        />
      );
    if (showingQr && verificationUrl)
      return <FeishuConnectAffordances verificationUrl={verificationUrl}>{useExisting}</FeishuConnectAffordances>;
    return (
      <>
        <p className="font-sans text-[13px] leading-5 text-text-muted">
          Anima creates it. You confirm it by scanning a code with Feishu.
        </p>
        <div className={`${buttonRow} pt-1`}>
          <Button className={dialogButton} onClick={() => void handleRegisterApp()} disabled={creating}>
            {creating ? <FeishuCreatingAppLabel /> : 'Create Feishu app'}
          </Button>
          {useExisting}
        </div>
        {creating && registeringSlow && <FeishuSlowLine />}
      </>
    );
  }

  const first = (
    <Step
      n={1}
      state={made ? 'done' : 'active'}
      title={setupMode === 'existing' ? 'Use your Feishu app' : 'Create its app in Feishu'}
    >
      {!made && appStep()}
      {!made && error && !(setupMode === 'existing' && existingReason === 'failed' && error === CREATE_APP_FALLBACK_ERROR) && (
        <InlineError>{error}</InlineError>
      )}
    </Step>
  );

  if (connected)
    return (
      <RecommendedPermissionsState agentId={agentId} onContinue={() => onDone?.()}>
        {first}
      </RecommendedPermissionsState>
    );

  return (
    <div>
      <ol>
        {first}
        <Step n={2} state="upcoming" title={FEISHU_PERMISSION_STEPS[0]} />
        <Step n={3} state="upcoming" title={FEISHU_PERMISSION_STEPS[1]} last />
      </ol>
      {back && !made && <StepActions back={back} />}
    </div>
  );
}

function ExistingCredentialsForm({
  appId,
  appSecret,
  disabled,
  onAppId,
  onAppSecret,
  onCreate,
  onRetry,
  onSubmit,
  reason,
  saving,
}: {
  appId: string;
  appSecret: string;
  disabled: boolean;
  onAppId: (value: string) => void;
  onAppSecret: (value: string) => void;
  onCreate: () => void;
  onRetry: () => void;
  onSubmit: () => void;
  reason: ExistingModeReason;
  saving: boolean;
}) {
  return (
    <div className="space-y-5">
      {reason === 'failed' && (
        <Notice title="Anima couldn’t create the app">
          <p>Try again, or connect an app you already have.</p>
          <Button type="button" variant="outline" className={`${dialogButton} mt-2.5`} onClick={onRetry} disabled={saving}>
            Try again
          </Button>
        </Notice>
      )}
      <FeishuExistingCredentialsCard
        appId={appId}
        appSecret={appSecret}
        disabled={disabled}
        saving={saving}
        onAppId={onAppId}
        onAppSecret={onAppSecret}
        onSubmit={onSubmit}
      >
        {reason === 'manual' && (
          <Button type="button" variant="outline" className={dialogButton} onClick={onCreate}>
            Create a new app
          </Button>
        )}
      </FeishuExistingCredentialsCard>
    </div>
  );
}
