import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';

import {
  connectAgentFeishu,
  refreshDashboardData,
  startAgentFeishuAppRegistration,
} from '@/api/agents';
import { Button } from '@/components/ui/button';
import { dialogButton, InlineError, Notice, StepActions, type StepAction } from './Connection';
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
  /** How it connected: only an app Anima made knows its owner and greets them. */
  onConnect?: (source: 'registerApp' | 'manual') => void;
}

type SetupMode = 'create' | 'existing';
type ExistingModeReason = 'manual' | 'failed';

const CREATE_APP_FALLBACK_ERROR = 'Couldn’t create your Feishu app.';

export function FeishuConnectStepper({ agentId, agentName, back, onConnect }: Props) {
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

  const useExisting = { label: 'Use an existing app', onClick: () => showExistingCredentials('manual') };
  const creating = registering || registrationActive;
  // Above the buttons: they end the step.
  const outcome = (
    <>
      {error && !(setupMode === 'existing' && existingReason === 'failed' && error === CREATE_APP_FALLBACK_ERROR) && (
        <InlineError>{error}</InlineError>
      )}
      {saved && (
        <div className="flex items-center gap-2 rounded-sm border border-health-ok/30 bg-health-ok-soft px-4 py-3">
          <Check className="h-4 w-4 text-health-ok" />
          <span className="font-serif text-[13px] text-text">Feishu app saved.</span>
        </div>
      )}
    </>
  );

  if (setupMode === 'existing')
    return (
      <ExistingCredentialsForm
        appId={appId}
        appSecret={appSecret}
        back={back}
        disabled={disabled}
        outcome={outcome}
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
    return (
      <FeishuConnectAffordances
        verificationUrl={verificationUrl}
        actions={(open) => (
          <StepActions back={back} other={useExisting}>
            {open}
          </StepActions>
        )}
      >
        {outcome}
      </FeishuConnectAffordances>
    );

  return (
    <div>
      <div className="space-y-3">
        <p className="font-sans text-[13px] leading-5 text-text-muted">
          Anima creates the app. You confirm it by scanning a code with Feishu.
        </p>
        {creating && registeringSlow && <FeishuSlowLine />}
        {outcome}
      </div>
      <StepActions back={back} other={useExisting}>
        <Button onClick={() => void handleRegisterApp()} disabled={creating}>
          {creating ? <FeishuCreatingAppLabel /> : 'Create Feishu app'}
        </Button>
      </StepActions>
    </div>
  );
}

function ExistingCredentialsForm({
  appId,
  appSecret,
  back,
  disabled,
  outcome,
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
  back?: StepAction;
  disabled: boolean;
  outcome: ReactNode;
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
        back={back}
        other={reason === 'manual' ? { label: 'Create a new app', onClick: onCreate } : undefined}
      >
        {outcome}
      </FeishuExistingCredentialsCard>
    </div>
  );
}
