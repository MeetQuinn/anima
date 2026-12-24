import { useId, useState, type FormEvent } from 'react';
import { ArrowRight, ExternalLink } from 'lucide-react';
import { LinearInstallRequest } from '@shared/linear';
import {
  defaultLinearAppName,
  linearAppCreationUrl,
  linearAppIconUrl,
  LinearAppName,
  type LinearSetup,
} from '@shared/linear-setup';
import { Avatar } from '@/components/ui/avatar';
import { Button, ButtonLink } from '@/components/ui/button';
import { FormField, Input } from '@/components/ui/field';
import { InlineError } from '@/components/ui/notice';
import { ButtonRow, Step, type StepState } from '@/components/ui/steps';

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
          <p className="flex items-center gap-1 type-ui text-text-muted">
            {reusedApp ? 'Already in Linear.' : 'Opened in Linear.'}
            <Button
              variant="quiet"
              size="inline"
              disabled={busy}
              onClick={() => {
                setAppReady(false);
                setReusedApp(false);
                clearSecrets();
              }}
            >
              Change
            </Button>
          </p>
        ) : (
          <div className="space-y-3">
            <ButtonRow>
              {creationUrl && !disabled ? (
                <ButtonLink href={creationUrl} onClick={() => setAppReady(true)}>
                  Create app in Linear <ExternalLink aria-hidden="true" />
                </ButtonLink>
              ) : (
                <Button disabled>Create app in Linear</Button>
              )}
              <Button
                type="button"
                variant="outline"
                disabled={disabled}
                onClick={() => {
                  setReusedApp(true);
                  setAppReady(true);
                }}
              >
                Use an existing app
              </Button>
            </ButtonRow>
            {renaming || !validName ? (
              <FormField
                label="App name in Linear"
                error={!validName && 'Use 2–80 characters, without “Linear” or a URL.'}
                className="max-w-sm"
              >
                {(field) => <Input {...field} value={name} onChange={(event) => setName(event.target.value)} />}
              </FormField>
            ) : (
              <p className="flex items-center type-ui text-text-muted">
                {iconUrl && <Avatar src={iconUrl} name={name} size={20} className="mr-2" />}
                <span className="mr-1 text-text">{name}</span>
                <Button variant="quiet" size="inline" onClick={() => setRenaming(true)}>
                  Rename
                </Button>
              </p>
            )}
          </div>
        )}
      </Step>

      <form id={`${ids}-form`} onSubmit={(event) => void install(event)} className="contents">
        <Step n={2} state={step2} title="Paste the credentials from its page in Linear">
          {appReady && (
            <div className="space-y-3">
              <FormField label="Client ID">
                {(field) => (
                  <Input
                    {...field}
                    {...notACredentialField}
                    mono
                    required
                    disabled={busy}
                    value={clientId}
                    onChange={(event) => setClientId(event.target.value)}
                  />
                )}
              </FormField>
              <FormField label="Client secret">
                {(field) => (
                  <Input
                    {...field}
                    {...notACredentialField}
                    mono
                    required
                    disabled={busy}
                    value={clientSecret}
                    onChange={(event) => setClientSecret(event.target.value)}
                  />
                )}
              </FormField>
              <FormField label="Webhook signing secret">
                {(field) => (
                  <Input
                    {...field}
                    {...notACredentialField}
                    mono
                    required
                    disabled={busy}
                    value={signingSecret}
                    onChange={(event) => setSigningSecret(event.target.value)}
                  />
                )}
              </FormField>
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
              >
                {busy ? (
                  'Opening Linear…'
                ) : (
                  <>
                    Authorize in Linear <ArrowRight aria-hidden="true" />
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
