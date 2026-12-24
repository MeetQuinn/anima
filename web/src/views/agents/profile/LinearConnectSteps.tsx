import { useId, useState, type FormEvent } from 'react';
import { ArrowRight, ExternalLink, Loader2 } from 'lucide-react';
import { LinearInstallRequest } from '@shared/linear';
import {
  defaultLinearAppName,
  linearAppCreationUrl,
  linearAppIconUrl,
  LinearAppName,
  type LinearSetup,
} from '@shared/linear-setup';
import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { buttonRow, dialogButton, fieldClass, InlineError, textAction } from './Connection';
import { Step, type StepState } from './Steps';

/**
 * Per-agent Linear connection: create (or reuse) an app, paste its three
 * credentials, authorize. All three steps stay visible so the whole job is
 * readable at a glance; later steps unlock as earlier ones finish. Machine
 * plumbing (public address, forwarding) is not repeated here.
 */
export function LinearConnectSteps({
  agentName,
  avatarUrl,
  setup,
  busy,
  disabled,
  retrying = false,
  error: serverError = '',
  onInstall,
}: {
  agentName: string;
  /** The agent's avatar; used as the app icon when Linear can fetch it publicly. */
  avatarUrl?: string;
  setup: LinearSetup;
  busy: boolean;
  disabled: boolean;
  /** A previous authorization failed: the app already exists, start at credentials. */
  retrying?: boolean;
  /** Why the last attempt to start authorization failed, from the parent. */
  error?: string;
  onInstall: (input: LinearInstallRequest) => Promise<void>;
}) {
  const [appReady, setAppReady] = useState(retrying);
  const [reusedApp, setReusedApp] = useState(retrying);
  const [name, setName] = useState(() => defaultLinearAppName(agentName));
  const [renaming, setRenaming] = useState(false);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [signingSecret, setSigningSecret] = useState('');
  const [error, setError] = useState('');
  const ids = useId();
  const validName = LinearAppName.safeParse(name).success;
  const callback = setup.callbackUrl ?? '';
  const iconUrl = linearAppIconUrl(avatarUrl);
  let creationUrl = '';
  if (setup.webhookUrl && validName) {
    try {
      creationUrl = linearAppCreationUrl({
        name,
        callbackUrl: callback,
        webhookUrl: setup.webhookUrl,
        iconUrl,
      });
    } catch {
      /* An invalid name keeps the link hidden; the rename field explains why. */
    }
  }
  const credentialsReady = Boolean(clientId.trim() && clientSecret.trim() && signingSecret.trim());
  const clearSecrets = () => {
    setClientSecret('');
    setSigningSecret('');
  };

  async function install(event: FormEvent) {
    event.preventDefault();
    const parsed = LinearInstallRequest.safeParse({
      clientId: clientId.trim(),
      clientSecret: clientSecret.trim(),
      signingSecret: signingSecret.trim(),
      callbackUrl: callback,
    });
    if (!parsed.success) {
      setError('Check the Client ID, Client secret, and Webhook signing secret.');
      return;
    }
    setError('');
    try {
      await onInstall(parsed.data);
    } finally {
      clearSecrets();
    }
  }

  const step1: StepState = appReady ? 'done' : 'active';
  const step2: StepState = !appReady ? 'upcoming' : credentialsReady ? 'done' : 'active';
  const step3: StepState = appReady && credentialsReady ? 'active' : 'upcoming';

  return (
    <ol aria-label="Connection steps">
      <Step
        n={1}
        state={step1}
        title={reusedApp ? 'Use your Linear app' : 'Create the app in Linear'}
      >
        {appReady ? (
          <p className="flex items-center gap-3 font-sans text-[13px] leading-5 text-text-muted">
            {reusedApp ? 'Already in Linear.' : 'Opened in Linear.'}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setAppReady(false);
                setReusedApp(false);
                clearSecrets();
              }}
              className={textAction}
            >
              Change
            </button>
          </p>
        ) : (
          <div className="space-y-3">
            <div className={buttonRow}>
              {creationUrl && !disabled ? (
                <a
                  href={creationUrl}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => setAppReady(true)}
                  className={cn(buttonVariants({ className: `${dialogButton} gap-2` }))}
                >
                  Create app in Linear <ExternalLink className="size-3.5" aria-hidden="true" />
                </a>
              ) : (
                <span
                  aria-disabled="true"
                  className={cn(buttonVariants({ className: `${dialogButton} opacity-50` }))}
                >
                  Create app in Linear
                </span>
              )}
              <Button
                type="button"
                variant="outline"
                disabled={disabled}
                onClick={() => {
                  setReusedApp(true);
                  setAppReady(true);
                }}
                className={dialogButton}
              >
                Use an existing app
              </Button>
            </div>
            {renaming || !validName ? (
              <div className="max-w-sm space-y-1">
                <label
                  htmlFor={`${ids}-name`}
                  className="block font-sans text-[13px] text-text-muted"
                >
                  App name in Linear
                </label>
                <input
                  id={`${ids}-name`}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  aria-invalid={!validName || undefined}
                  aria-describedby={!validName ? `${ids}-name-error` : undefined}
                  className={inputClass}
                />
                {!validName && (
                  <p
                    id={`${ids}-name-error`}
                    role="alert"
                    className="font-sans text-[12px] text-health-error"
                  >
                    Use 2–80 characters, without “Linear” or a URL.
                  </p>
                )}
              </div>
            ) : (
              <p className="flex items-center gap-x-2 font-sans text-[13px] leading-5 text-text-muted">
                {iconUrl && (
                  <img src={iconUrl} alt="" className="size-5 shrink-0 rounded-full object-cover" />
                )}
                <span className="text-text">{name}</span>
                <button type="button" onClick={() => setRenaming(true)} className={textAction}>
                  Rename
                </button>
              </p>
            )}
          </div>
        )}
      </Step>

      <form id={`${ids}-form`} onSubmit={(event) => void install(event)} className="contents">
        <Step n={2} state={step2} title="Paste the credentials from its page in Linear">
          {appReady && (
            <div className="space-y-3">
              <div className="space-y-3">
                <div className="min-w-0 space-y-1">
                  <label
                    htmlFor={`${ids}-client`}
                    className="block font-sans text-[13px] text-text-muted"
                  >
                    Client ID
                  </label>
                  <input
                    id={`${ids}-client`}
                    required
                    disabled={busy}
                    value={clientId}
                    onChange={(event) => setClientId(event.target.value)}
                    {...notACredentialField}
                    className={inputClass}
                  />
                </div>
                <div className="min-w-0 space-y-1">
                  <label
                    htmlFor={`${ids}-client-secret`}
                    className="block font-sans text-[13px] text-text-muted"
                  >
                    Client secret
                  </label>
                  <input
                    id={`${ids}-client-secret`}
                    required
                    disabled={busy}
                    value={clientSecret}
                    onChange={(event) => setClientSecret(event.target.value)}
                    {...notACredentialField}
                    className={inputClass}
                  />
                </div>
                <div className="min-w-0 space-y-1">
                  <label
                    htmlFor={`${ids}-secret`}
                    className="block font-sans text-[13px] text-text-muted"
                  >
                    Webhook signing secret
                  </label>
                  <input
                    id={`${ids}-secret`}
                    required
                    disabled={busy}
                    value={signingSecret}
                    onChange={(event) => setSigningSecret(event.target.value)}
                    {...notACredentialField}
                    className={inputClass}
                  />
                </div>
              </div>
            </div>
          )}
        </Step>

        <Step n={3} state={step3} title="Authorize" last>
          {appReady && (
            <div className="space-y-3">
              {(error || serverError) && <InlineError>{error || serverError}</InlineError>}
              <Button
                type="submit"
                disabled={busy || disabled || !credentialsReady}
                className={`${dialogButton} gap-2`}
              >
                {busy ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> Opening Linear…
                  </>
                ) : (
                  <>
                    Authorize in Linear <ArrowRight className="size-3.5" aria-hidden="true" />
                  </>
                )}
              </Button>
            </div>
          )}
        </Step>
      </form>
    </ol>
  );
}

/**
 * These values are pasted from Linear, not remembered by the user. A password
 * input makes browsers offer saved or generated passwords whatever
 * `autocomplete` says, so secrets are plain text fields (visible while
 * pasting, cleared on submit) and password-manager extensions are told to
 * skip them.
 */
export const notACredentialField = {
  type: 'text',
  autoComplete: 'off',
  spellCheck: false,
  'data-1p-ignore': true,
  'data-lpignore': 'true',
  'data-bwignore': true,
  'data-form-type': 'other',
} as const;

export const inputClass = `${fieldClass} font-mono`;
