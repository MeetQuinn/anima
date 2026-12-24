import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ExternalLink, Loader2 } from 'lucide-react';
import {
  connectAgentSlack,
  refreshDashboardData,
  validateAgentSlackTokens,
} from '@/api/agents';
import type { SlackTokenValidation, SlackValidateResponse } from '@/api/agents';
import { Button } from '@/components/ui/button';
import { buttonRow, dialogButton, fieldClass, InlineError, textAction } from './Connection';
import { Step } from './Steps';

// ---------------------------------------------------------------------------
// Copy — user-facing strings for each reason code
// (iris owns these; placeholders will be swapped in when her copy table lands)
// ---------------------------------------------------------------------------

const REASON_COPY: Record<NonNullable<SlackTokenValidation['reason']>, string> = {
  missing_token: '', // quiet — no red while mid-typing
  wrong_token_type: '', // handled inline with routing hint — see reasonMessage()
  unknown_token_type:
    'This doesn’t look like a Slack token. App-Level Tokens start with xapp- and Bot User OAuth Tokens start with xoxb-.',
  invalid_token:
    'Slack didn’t recognize this token. Check that you copied it completely and that the app is installed.',
  missing_connections_write:
    'This App-Level Token is missing the connections:write scope. Regenerate it under App-Level Tokens with connections:write selected.',
  not_bot_token:
    'This isn’t a Bot User OAuth Token. Copy it from OAuth & Permissions in Slack (starts with xoxb-).',
  slack_api_error: 'Couldn’t reach Slack to check this token. Try again in a moment.',
};

const MISMATCH_COPY =
  'These tokens belong to different Slack apps. Copy both from the same app.';

// ---------------------------------------------------------------------------
// Types & helpers
// ---------------------------------------------------------------------------

type FieldState =
  | { status: 'idle' }
  | { status: 'pending' }
  | { status: 'verified'; result: SlackTokenValidation }
  | { status: 'failed'; result: SlackTokenValidation };

function fieldStateFrom(v: SlackTokenValidation): FieldState {
  return v.valid ? { status: 'verified', result: v } : { status: 'failed', result: v };
}

function reasonMessage(result: SlackTokenValidation, field: 'app' | 'bot'): string {
  if (!result.reason || result.reason === 'missing_token') return '';
  if (result.reason === 'wrong_token_type') {
    return field === 'app'
      ? 'That’s a Bot User OAuth Token (xoxb-…). Paste the App-Level Token (xapp-…) here.'
      : 'That’s an App-Level Token (xapp-…). Paste the Bot User OAuth Token (xoxb-…) here.';
  }
  return REASON_COPY[result.reason] || 'Couldn’t verify this token. Try again.';
}

// ---------------------------------------------------------------------------
// TokenField — one token: pasted, checked with Slack, then put away
// ---------------------------------------------------------------------------

const copied = 'font-sans text-[13px] leading-5 text-text-muted';
const mono = 'font-mono text-[12px] text-text';

function TokenField({
  field,
  label,
  placeholder,
  value,
  state,
  disabled,
  onChange,
  onCheck,
  onReset,
}: {
  field: 'app' | 'bot';
  label: string;
  placeholder: string;
  value: string;
  state: FieldState;
  disabled: boolean;
  onChange: (value: string) => void;
  onCheck: (token: string) => void;
  onReset: () => void;
}) {
  if (state.status === 'verified') {
    const { botName, workspaceName } = state.result;
    return (
      <p className={`flex items-center gap-3 ${copied}`}>
        <span className="text-text">{field === 'bot' && botName ? `@${botName}` : (workspaceName ?? 'Verified')}</span>
        <button type="button" disabled={disabled} onClick={onReset} className={textAction}>
          Change
        </button>
      </p>
    );
  }
  const reason = state.status === 'failed' ? reasonMessage(state.result, field) : '';
  return (
    <div className="space-y-2">
      <input
        aria-label={label}
        aria-invalid={reason ? true : undefined}
        autoComplete="off"
        autoFocus
        data-1p-ignore
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={() => {
          const token = value.trim();
          if (token.length > 20 && state.status === 'idle') onCheck(token);
        }}
        placeholder={placeholder}
        disabled={disabled}
        spellCheck={false}
        className={`${fieldClass} font-mono`}
      />
      {state.status === 'pending' && (
        <p role="status" className={`flex items-center gap-1.5 ${copied}`}>
          <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          Checking with Slack…
        </p>
      )}
      {reason && <InlineError>{reason}</InlineError>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// SlackConnectStepper
// ---------------------------------------------------------------------------

interface Props {
  agentId: string;
  /** Checking the tokens or connecting: no leaving until it is known how that ended. */
  onBusyChange?: (busy: boolean) => void;
  onConnect?: () => void;
}

export function SlackConnectStepper({ agentId, onBusyChange, onConnect }: Props) {
  const [step1Done, setStep1Done] = useState(false);
  const [reusedApp, setReusedApp] = useState(false);
  const [appToken, setAppToken] = useState('');
  const [botToken, setBotToken] = useState('');
  const [appState, setAppState] = useState<FieldState>({ status: 'idle' });
  const [botState, setBotState] = useState<FieldState>({ status: 'idle' });
  const [connectionResult, setConnectionResult] = useState<SlackValidateResponse['connection'] | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | undefined>();
  const [connected, setConnected] = useState(false);

  const validateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    onBusyChange?.(connecting);
    return () => onBusyChange?.(false);
  }, [connecting, onBusyChange]);

  const appVerified = appState.status === 'verified';
  const botVerified = botState.status === 'verified';

  // ---------------------------------------------------------------------------
  // Validation helpers
  // ---------------------------------------------------------------------------

  const validateApp = useCallback(
    async (token: string) => {
      if (!token.trim()) return;
      setAppState({ status: 'pending' });
      setConnectionResult(null);
      try {
        const res = await validateAgentSlackTokens(agentId, { appToken: token.trim() });
        if (res.app) setAppState(fieldStateFrom(res.app));
      } catch {
        setAppState({ status: 'failed', result: { valid: false, expected: 'app', reason: 'slack_api_error' } });
      }
    },
    [agentId],
  );

  const validateBot = useCallback(
    async (token: string) => {
      if (!token.trim()) return;
      setBotState({ status: 'pending' });
      setConnectionResult(null);
      try {
        const res = await validateAgentSlackTokens(agentId, { botToken: token.trim() });
        if (res.bot) setBotState(fieldStateFrom(res.bot));
      } catch {
        setBotState({ status: 'failed', result: { valid: false, expected: 'bot', reason: 'slack_api_error' } });
      }
    },
    [agentId],
  );

  async function handleConnect() {
    try {
      await connectAgentSlack(agentId, { appToken: appToken.trim(), botToken: botToken.trim() });
      setConnected(true);
      refreshDashboardData();
      onConnect?.();
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : 'Couldn’t connect to Slack. Try again.');
      setConnectionResult(null);
    }
  }

  async function checkConnection() {
    setConnecting(true);
    setConnectError(undefined);
    try {
      const res = await validateAgentSlackTokens(agentId, {
        appToken: appToken.trim(),
        botToken: botToken.trim(),
      });
      if (res.connection.valid) {
        setConnectionResult(res.connection);
        await handleConnect();
      } else if (res.connection.reason === 'app_mismatch') {
        setConnectError(MISMATCH_COPY);
        setAppState({ status: 'idle' });
        setBotState({ status: 'idle' });
        setConnectionResult(null);
      } else if (res.connection.reason === 'incomplete') {
        // Quiet — waiting on the other token; no red
      } else {
        setConnectError('Couldn’t connect. Try again.');
      }
    } catch {
      setConnectError('Couldn’t reach Slack to verify your tokens. Try again in a moment.');
    } finally {
      setConnecting(false);
    }
  }

  // Once both tokens are individually verified, validate the pair.
  useEffect(() => {
    if (!appVerified || !botVerified || connecting || connected) return;
    const timer = setTimeout(() => void checkConnection(), 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appVerified, botVerified]);

  function scheduleValidateApp(token: string) {
    if (validateTimerRef.current) clearTimeout(validateTimerRef.current);
    const trimmed = token.trim();
    if (trimmed.length <= 20) return;
    // Validate immediately on wrong-type paste for fast routing hint; small delay otherwise.
    const delay = trimmed.startsWith('xoxb-') ? 300 : 600;
    validateTimerRef.current = setTimeout(() => void validateApp(trimmed), delay);
  }

  function scheduleValidateBot(token: string) {
    if (validateTimerRef.current) clearTimeout(validateTimerRef.current);
    const trimmed = token.trim();
    if (trimmed.length <= 20) return;
    const delay = trimmed.startsWith('xapp-') ? 300 : 600;
    validateTimerRef.current = setTimeout(() => void validateBot(trimmed), delay);
  }

  function handleAppTokenChange(value: string) {
    setAppToken(value);
    setAppState({ status: 'idle' });
    setConnectionResult(null);
    setConnectError(undefined);
    scheduleValidateApp(value);
  }

  function handleBotTokenChange(value: string) {
    setBotToken(value);
    setBotState({ status: 'idle' });
    setConnectionResult(null);
    setConnectError(undefined);
    scheduleValidateBot(value);
  }

  // ---------------------------------------------------------------------------
  // Connect
  // ---------------------------------------------------------------------------

  function openInstall() {
    window.open(
      `/api/agents/${encodeURIComponent(agentId)}/slack/install`,
      '_blank',
      'noopener,noreferrer',
    );
    setStep1Done(true);
  }

  function resetApp() {
    setAppToken('');
    setAppState({ status: 'idle' });
    setConnectError(undefined);
    setConnectionResult(null);
  }

  function resetBot() {
    setBotToken('');
    setBotState({ status: 'idle' });
    setConnectError(undefined);
    setConnectionResult(null);
  }

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  const busy = connecting || connected;
  return (
    <ol aria-label="Connection steps">
      <Step n={1} state={step1Done ? 'done' : 'active'} title={reusedApp ? 'Use your Slack app' : 'Create its app in Slack'}>
        {step1Done ? (
          <p className={`flex items-center gap-3 ${copied}`}>
            {reusedApp ? 'Turn on Interactivity in its settings.' : 'Opened in Slack.'}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setStep1Done(false);
                setReusedApp(false);
                resetApp();
                resetBot();
              }}
              className={textAction}
            >
              Change
            </button>
          </p>
        ) : (
          <div className="space-y-3">
            <p className={copied}>Pick your workspace, then click Create. The settings are already filled in.</p>
            <div className={buttonRow}>
              <Button onClick={openInstall} className={`${dialogButton} gap-2`}>
                Create app in Slack <ExternalLink className="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setReusedApp(true);
                  setStep1Done(true);
                }}
                className={dialogButton}
              >
                Use an existing app
              </Button>
            </div>
          </div>
        )}
      </Step>

      <Step n={2} state={appVerified ? 'done' : step1Done ? 'active' : 'upcoming'} title="Paste its App-Level Token">
        {step1Done && (
          <div className="space-y-3">
            {!appVerified && (
              <p className={copied}>
                In Slack, open Basic Information → App-Level Tokens and generate one with the scope{' '}
                <span className={mono}>connections:write</span>.
              </p>
            )}
            <TokenField
              field="app"
              label="App-Level Token"
              placeholder="xapp-…"
              value={appToken}
              state={appState}
              disabled={busy}
              onChange={handleAppTokenChange}
              onCheck={(token) => void validateApp(token)}
              onReset={resetApp}
            />
          </div>
        )}
      </Step>

      <Step
        n={3}
        last
        state={connected ? 'done' : step1Done && appVerified ? 'active' : 'upcoming'}
        title="Paste its Bot User OAuth Token"
      >
        {step1Done && appVerified && (
          <div className="space-y-3">
            {!botVerified && (
              <p className={copied}>
                In Slack, open OAuth &amp; Permissions, click Install to Workspace, then copy the token.
              </p>
            )}
            <TokenField
              field="bot"
              label="Bot User OAuth Token"
              placeholder="xoxb-…"
              value={botToken}
              state={botState}
              disabled={busy}
              onChange={handleBotTokenChange}
              onCheck={(token) => void validateBot(token)}
              onReset={resetBot}
            />
            {connecting && (
              <p role="status" className={`flex items-center gap-1.5 ${copied}`}>
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                <span>Connecting…</span>
              </p>
            )}
            {connectError && <InlineError>{connectError}</InlineError>}
            {connected && connectionResult?.valid && (
              <p role="status" className="flex items-center gap-1.5 font-sans text-[13px] leading-5 text-health-ok">
                <Check className="size-3.5 shrink-0" aria-hidden="true" />
                <span>Connected to {connectionResult.workspaceName ?? 'your workspace'}</span>
              </p>
            )}
          </div>
        )}
      </Step>
    </ol>
  );
}
