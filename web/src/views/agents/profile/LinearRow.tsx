import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import {
  fetchLinearSetup,
  fetchLinearStatus,
  linearSetupKey,
  installLinear,
  openLinearAuthorization,
  removeLinear,
  reauthorizeLinear,
  saveLinearClientSecret,
} from '@/api/linear';
import { refreshAgentData } from '@/api/agents';
import { Button } from '@/components/ui/button';
import { PublicAddressForm, PublicAddressGuide, PublicAddressTrouble } from '@/components/PublicUrlSettings';
import { useNow } from '@/hooks/useNow';
import { formatRelativeShort, shortIso } from '@/lib/format';
import linearLogo from '@/assets/connections/linear.svg';
import {
  ConnectionDialog,
  ConnectionFooter,
  ConnectionHeader,
  ConnectionRow,
  dialogButton,
  Fact,
  factRow,
  Facts,
  InlineError,
  Notice,
  quietLink,
  type ConnectionNote,
} from './Connection';
import { LinearClientSecretRequest, LinearReauthorizeRequest, type LinearClientSecretResult, type LinearInstallRequest, type LinearStatus } from '@shared/linear';
import { inputClass, LinearConnectSteps, notACredentialField } from './LinearConnectSteps';

// The receiver's address is a config.json setting (linearWebhook), not a dashboard one.
const listenerFailures = {
  address_in_use: 'The local listener port is already in use. Free it, or set another port under linearWebhook in config.json.',
  permission_denied: 'Permission to bind the local listener port was denied. Check linearWebhook in config.json.',
  address_unavailable: 'The local listener address is unavailable. Check that linearWebhook in config.json uses an address on this machine.',
  other: 'The local listener couldn’t start. Check the runtime logs.',
};

// Only fixed installation reasons are safe to display; schema/storage errors
// can contain user input or local paths.
const knownInstallErrors = new Map<string, string>([
  [
    'Set the Anima public URL in Server settings and refresh the connection form.',
    'Your public address changed or was removed. Check it in Settings → Server, then refresh the page.',
  ],
  ['Use a separate Linear app for each agent.', 'Use a separate Linear app for each agent.'],
  ['Remove the installed identity before replacing it.', 'Remove the installed identity before replacing it.'],
  [
    'Linear connection changed. Refresh the page and try again.',
    'Linear connection changed. Refresh the page and try again.',
  ],
  ['Enter this app’s Client secret to authorize again.', 'Enter this app’s Client secret to authorize again.'],
]);

type Trouble = { title: string; body?: string };

// Server failure reasons in plain words. Exchange and verification failures
// carry a short technical reason in parentheses; keep it as a detail.
function failureNotice(lastError: string): Trouble {
  const detail = /\(([^)]{1,60})\)/.exec(lastError)?.[1];
  const withDetail = (body: string) => (detail ? `${body} Details: ${detail}.` : body);
  if (lastError.startsWith('Linear authorization was declined'))
    return { title: 'Authorization was declined in Linear', body: 'Authorize again whenever you’re ready.' };
  if (lastError.startsWith('Linear authorization could not be exchanged'))
    return {
      title: 'Authorization couldn’t be completed',
      body: withDetail(
        detail?.endsWith('invalid_client')
          ? 'Linear didn’t accept the Client ID and Client secret. Copy both again from the app’s page in Linear, then authorize again.'
          : 'Check the Client ID, Client secret, and this machine’s network, and make sure the app’s callback URL in Linear uses your public address. Then authorize again.',
      ),
    };
  if (lastError.startsWith('Linear app identity could not be verified'))
    return {
      title: 'Anima couldn’t verify the app',
      body: withDetail('Check the app’s settings in Linear and this machine’s network, then authorize again.'),
    };
  return { title: 'Authorization didn’t finish', body: lastError };
}

function noticeFor(data: LinearStatus | undefined): Trouble | null {
  if (!data) return null;
  if (data.state === 'revoked')
    return { title: 'Linear access was revoked', body: 'Authorize again with your existing app to reconnect.' };
  if (data.state === 'installing')
    return { title: 'Authorization wasn’t finished', body: 'Authorize again with your existing app.' };
  if (data.state === 'not_configured' && data.clientId)
    return { title: 'The last authorization expired', body: 'Authorize again with your existing app.' };
  if (data.state === 'not_configured' && data.lastError) return failureNotice(data.lastError);
  return null;
}

/** One agent's Linear connection: what it is now, and what can be done to it. */
function useLinearConnection(agentId: string) {
  const status = useQuery({
    queryKey: ['agent', agentId, 'linear'],
    queryFn: () => fetchLinearStatus(agentId),
    refetchInterval: 5000,
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const data = status.data;

  useEffect(() => {
    if (data?.state === 'connected' || data?.state === 'revoked') refreshAgentData(agentId);
  }, [data?.state, agentId]);
  useEffect(() => {
    // Back from Linear can restore this page from the back/forward cache with
    // "Opening Linear…" frozen in place; let the user act again.
    function onShow(event: PageTransitionEvent) {
      if (event.persisted) setBusy(false);
    }
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  async function install(input: LinearInstallRequest) {
    setBusy(true);
    setError('');
    try {
      const result = await installLinear(agentId, input);
      // Same tab: Linear returns through Anima's completion page to this profile.
      openLinearAuthorization(result.authorizationUrl);
    } catch (err) {
      const known = err instanceof Error ? knownInstallErrors.get(err.message) : undefined;
      setError(
        known ??
          'Couldn’t start authorization. Check the Client ID, Client secret, and Webhook signing secret. If your public address changed, refresh the page and try again.',
      );
      setBusy(false);
    }
  }
  async function reauthorize(input: LinearReauthorizeRequest) {
    setBusy(true);
    setError('');
    try {
      const result = await reauthorizeLinear(agentId, input);
      openLinearAuthorization(result.authorizationUrl);
    } catch (err) {
      const known = err instanceof Error ? knownInstallErrors.get(err.message) : undefined;
      setError(known ?? 'Couldn’t start authorization. Refresh the page and try again.');
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    setError('');
    try {
      await removeLinear(agentId);
      await status.refetch();
      refreshAgentData(agentId);
    } catch {
      setError('Couldn’t disconnect. Refresh the page and try again.');
    } finally {
      setBusy(false);
    }
  }
  return { status, busy, error, clearError: () => setError(''), install, reauthorize, remove };
}

/** The Linear dialog's body on its own, for a flow that already has a frame around it. */
export function LinearConnect({
  agentId,
  agentName,
  avatarUrl,
  onBusyChange,
}: {
  agentId: string;
  agentName: string;
  avatarUrl?: string;
  onBusyChange?: (busy: boolean) => void;
}) {
  const linear = useLinearConnection(agentId);
  useEffect(() => onBusyChange?.(linear.busy), [linear.busy, onBusyChange]);
  return <LinearDialogBody agentId={agentId} agentName={agentName} avatarUrl={avatarUrl} linear={linear} />;
}

export function LinearRow({
  agentId,
  agentName = agentId,
  avatarUrl,
  initialOpen = false,
  onArrive,
  offer,
}: {
  agentId: string;
  agentName?: string;
  /** Prefilled as the new app's icon when it is a public image. */
  avatarUrl?: string;
  /** Open the dialog on mount, e.g. when returning from Linear's authorization page. */
  initialOpen?: boolean;
  /**
   * Back from Linear, connected, and it is the first place this agent has: the page
   * moves on to where its work shows, as it does for a chat, instead of opening the dialog.
   */
  onArrive?: () => void;
  /** What the agent does in Linear, said while it isn't connected. */
  offer?: string;
}) {
  const linear = useLinearConnection(agentId);
  const { status, busy, clearError } = linear;
  const [open, setOpen] = useState(initialOpen);
  const data = status.data;
  const connected = data?.state === 'connected';
  const notice = noticeFor(data);
  const clientRejected = connected && Boolean(data.clientRejected);
  const attention =
    status.isError ||
    data?.state === 'revoked' ||
    data?.listenerStatus?.state === 'failed' ||
    clientRejected ||
    Boolean(notice && !connected);
  // An app that already heard from Linear is an old one, authorized again.
  const arrived = Boolean(
    initialOpen && onArrive && connected && !attention && !data.needsReauthorization && !data.lastSignedWebhookAt,
  );
  const left = useRef(false);
  useEffect(() => {
    if (!arrived || left.current) return;
    left.current = true;
    onArrive?.();
  }, [arrived, onArrive]);

  function close() {
    if (busy) return;
    clearError();
    setOpen(false);
  }

  const rowAction = connected ? 'Manage' : attention && data ? 'Review' : 'Connect';
  const notes: ConnectionNote[] = [];
  if (attention)
    notes.push({
      tone: 'error',
      text: status.isError
        ? 'Couldn’t check status'
        : data?.listenerStatus?.state === 'failed'
          ? 'Not receiving events'
          : clientRejected
            ? 'Credentials not accepted'
            : (notice?.title ?? 'Needs attention'),
    });
  if (connected && data.needsReauthorization) notes.push({ tone: 'warn', text: 'Authorize again for new permissions' });
  return (
    <>
      <ConnectionRow
        label="Linear"
        logo={linearLogo}
        connected={connected}
        workspace={data?.workspaceName}
        loading={status.isPending}
        status={status.isError && !data ? 'Unavailable' : attention ? undefined : offer}
        notes={notes}
        action={rowAction}
        onAction={() => setOpen(true)}
      />
      {open && !arrived && !(onArrive && status.isPending) && (
        <ConnectionDialog platform="Linear" busy={busy} onClose={close}>
          <LinearDialogBody agentId={agentId} agentName={agentName} avatarUrl={avatarUrl} linear={linear} />
        </ConnectionDialog>
      )}
    </>
  );
}

function LinearDialogBody({
  agentId,
  agentName,
  avatarUrl,
  linear,
}: {
  agentId: string;
  agentName: string;
  avatarUrl?: string;
  linear: ReturnType<typeof useLinearConnection>;
}) {
  const { status, busy, error, install: onInstall, reauthorize: onReauthorize, remove: onRemove } = linear;
  const notice = noticeFor(status.data);
  const setup = useQuery({ queryKey: linearSetupKey, queryFn: fetchLinearSetup, retry: false });
  const noticeRef = useRef<HTMLDivElement>(null);
  const data = status.data;
  // Move focus to a failure the moment it appears, so keyboard and screen
  // reader users land on the reason instead of a control that just unmounted.
  const noticeKey = notice ? `${notice.title}|${notice.body ?? ''}` : '';
  const noticeShown = Boolean(
    notice && data && data.state !== 'connected' && setup.data?.publicUrl && setup.data.callbackUrl,
  );
  useEffect(() => {
    if (!noticeKey || !noticeShown) return;
    // Deferred past the dialog's own initial focus, which runs after this
    // effect in the same commit when the dialog opens on a failure.
    const id = window.setTimeout(() => noticeRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [noticeKey, noticeShown]);

  if (status.isPending || (setup.isPending && data?.state !== 'connected'))
    return <Loading />;
  if (!data) return <ReadError alone what="Linear status" onRetry={() => void status.refetch()} />;
  if (data.state === 'connected')
    return (
      <ConnectedView
        agentId={agentId}
        agentName={agentName}
        data={data}
        busy={busy}
        error={error}
        onRemove={onRemove}
        onReauthorize={onReauthorize}
        onChanged={async () => (await status.refetch()).data}
      />
    );
  if (!setup.data) return <ReadError alone what="server settings" onRetry={() => void setup.refetch()} />;
  if (!setup.data.publicUrl || !setup.data.callbackUrl)
    return <PublicAddressStep onSaved={() => void setup.refetch()} />;
  // A background refresh failed: keep what the user typed, but pause
  // authorizing until the state it would act on can be read again.
  const stale = status.isError ? 'Linear status' : setup.isError ? 'server settings' : '';
  return (
    <div className="space-y-5">
      <ConnectionHeader logo={linearLogo} title={`Connect ${agentName} to Linear`} />
      {stale && (
        <ReadError
          what={stale}
          refresh
          onRetry={() => void (status.isError ? status.refetch() : setup.refetch())}
        />
      )}
      {notice && (
        <Notice ref={noticeRef} tabIndex={-1} title={notice.title}>
          {notice.body}
        </Notice>
      )}
      <LinearConnectSteps
        key={notice ? 'retry' : 'new'}
        agentName={agentName}
        avatarUrl={avatarUrl}
        setup={setup.data}
        busy={busy}
        disabled={Boolean(stale)}
        retrying={Boolean(notice)}
        error={error}
        onInstall={onInstall}
      />
      <PublicAddressTrouble publicUrl={setup.data.publicUrl}>
        <p className="flex flex-wrap items-baseline gap-x-2 font-sans text-[13px] leading-5 text-text-muted">
          <span>Public address</span>
          <span className="break-all font-mono text-[12px] text-text">{setup.data.publicUrl}</span>
          <a href="/settings/server#public-url" aria-label="Change public address" className={quietLink}>
            Change
          </a>
        </p>
      </PublicAddressTrouble>
      {data.state !== 'not_configured' && (
        <ConnectionFooter>
          <Button variant="outline" disabled={busy} onClick={() => void onRemove()} className={dialogButton}>
            Disconnect from Linear
          </Button>
        </ConnectionFooter>
      )}
    </div>
  );
}

function PublicAddressStep({ onSaved }: { onSaved: () => void }) {
  return (
    <div className="space-y-5">
      <ConnectionHeader logo={linearLogo} title="Give Anima a public address">
        Linear needs an HTTPS address that reaches this machine. Every agent uses the same one.
      </ConnectionHeader>
      <PublicAddressForm autoFocus onSaved={onSaved} />
      <p className="font-sans text-[13px] leading-5 text-text-muted">
        <PublicAddressGuide />
      </p>
    </div>
  );
}

function ConnectedView({
  agentId,
  agentName,
  data,
  busy,
  error,
  onReauthorize,
  onRemove,
  onChanged,
}: {
  agentId: string;
  agentName: string;
  data: LinearStatus;
  busy: boolean;
  error: string;
  onReauthorize: (input: LinearReauthorizeRequest) => Promise<void>;
  onRemove: () => Promise<void>;
  onChanged: () => Promise<LinearStatus | undefined>;
}) {
  const [confirming, setConfirming] = useState(false);
  const now = useNow();
  const listener = data.listenerStatus;
  const authorizationNeedsAttention = data.needsReauthorization || data.reauthorizing || Boolean(data.lastError) || data.clientRejected;
  const formKey = `${data.installationId}:${data.clientSecretSaved}`;
  // Local receiver state only. The public address has its own check in Server
  // settings; "Last event" is the evidence that Linear reaches this machine.
  const events =
    listener?.state === 'listening'
      ? 'Listening'
      : listener?.state === 'failed'
        ? 'Failed'
        : listener?.state === 'stopped'
          ? 'Stopped'
          : 'Unknown';
  return (
    <div className="space-y-5">
      <ConnectionHeader logo={linearLogo} problem={data.clientRejected} title={`Connected to ${data.workspaceName ?? 'Linear'}`}>
        {/* Nothing has come from Linear yet: say how the first piece of work reaches it. */}
        {!authorizationNeedsAttention && !data.lastSignedWebhookAt && `Assign ${agentName} an issue, or mention it in a comment.`}
      </ConnectionHeader>

      {listener?.state === 'failed' && (
        <Notice title="Anima can’t receive Linear events">{listenerFailures[listener.reason ?? 'other']}</Notice>
      )}

      {data.clientRejected && (
        <Notice title="Linear didn’t accept this app’s credentials">
          {data.clientSecretSaved
            ? 'Check the Client ID and Client secret on the app’s page in Linear, and replace the secret below if it changed.'
            : 'Copy the Client secret from the app’s page in Linear and add it below.'}
        </Notice>
      )}

      {authorizationNeedsAttention && (
        <ReauthorizeForm key={formKey} data={data} busy={busy} onAuthorize={onReauthorize} />
      )}

      {data.signatureFailures ? (
        <p className="font-sans text-[13px] leading-5 text-health-warn-ink">
          {data.signatureFailures} incoming {data.signatureFailures === 1 ? 'request' : 'requests'} claiming this app
          failed webhook signature verification and {data.signatureFailures === 1 ? 'was' : 'were'} rejected.
        </p>
      ) : null}

      <details open={data.clientRejected || undefined} className="group/connection">
        <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-1.5 font-sans text-[13px] text-text-muted hover:text-text md:min-h-0 [&::-webkit-details-marker]:hidden">
          <ChevronRight className="size-3.5 shrink-0 transition-transform group-open/connection:rotate-90" aria-hidden="true" />
          Connection details
        </summary>
        <div className="mt-3">
          <Facts>
            <Fact label="Local listener" value={events} tone={listener?.state === 'failed' ? 'error' : undefined} />
            <Fact
              label="Last event"
              value={data.lastSignedWebhookAt ? formatRelativeShort(data.lastSignedWebhookAt, now) : 'None yet'}
              title={data.lastSignedWebhookAt ? shortIso(data.lastSignedWebhookAt) : undefined}
            />
            <Fact label="Client ID" value={data.clientId ?? '—'} mono />
            <ClientSecretFact agentId={agentId} data={data} disabled={busy} onChanged={onChanged} />
            {!authorizationNeedsAttention && (
              <ReauthorizeForm key={formKey} asFact data={data} busy={busy} onAuthorize={onReauthorize} />
            )}
          </Facts>
        </div>
      </details>

      {error && <InlineError>{error}</InlineError>}

      <ConnectionFooter>
        {confirming ? (
          <>
            <p className="w-full pb-1 font-sans text-[13px] leading-5 text-text-muted">
              Disconnect? The app stays in Linear.
            </p>
            <Button variant="destructive" disabled={busy} onClick={() => void onRemove()} className={dialogButton}>
              {busy ? 'Disconnecting…' : 'Disconnect'}
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => setConfirming(false)} className={dialogButton}>
              Cancel
            </Button>
          </>
        ) : (
          <Button variant="outline" disabled={busy} onClick={() => setConfirming(true)} className={dialogButton}>
            Disconnect
          </Button>
        )}
      </ConnectionFooter>
    </div>
  );
}

function ReauthorizeForm({
  asFact = false,
  data,
  busy,
  onAuthorize,
}: {
  /** Nothing is wrong: one row among the connection details. */
  asFact?: boolean;
  data: LinearStatus;
  busy: boolean;
  onAuthorize: (input: LinearReauthorizeRequest) => Promise<void>;
}) {
  const [askingSecret, setAskingSecret] = useState(false);
  const [starting, setStarting] = useState(false);
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const id = useId();
  const notice = data.lastError ? failureNotice(data.lastError) : null;
  async function authorize(event: FormEvent) {
    event.preventDefault();
    if (!data.clientSecretSaved && !askingSecret) {
      setAskingSecret(true);
      return;
    }
    const input: LinearReauthorizeRequest = { installationId: data.installationId! };
    if (!data.clientSecretSaved) input.clientSecret = secret;
    if (!LinearReauthorizeRequest.safeParse(input).success) {
      setError('Paste the Client secret exactly as Linear shows it.');
      return;
    }
    setSecret('');
    setError('');
    setStarting(true);
    try { await onAuthorize(input); } finally { setStarting(false); }
  }
  const askSecret = askingSecret && !data.clientSecretSaved;
  if (asFact && !askSecret)
    return (
      <form onSubmit={(event) => void authorize(event)} className={factRow}>
        <dt className="font-sans text-[13px] leading-6 text-text-muted">Permissions</dt>
        <dd className="flex min-w-0 items-center justify-between gap-3">
          <span className="font-serif text-[15px] leading-6 text-text">Up to date</span>
          <button type="submit" disabled={busy || !data.installationId} className={quietLink}>
            {starting ? 'Opening Linear…' : 'Authorize again'}
          </button>
        </dd>
      </form>
    );
  return (
    <form
      onSubmit={(event) => void authorize(event)}
      className={asFact ? 'space-y-3 py-3' : 'space-y-3'}
    >
      <div className="space-y-1">
        <h4 className="font-serif text-[16px] font-semibold leading-6 text-text">Permissions</h4>
        {data.needsReauthorization && (
          <p className="font-sans text-[13px] leading-5 text-text-muted">
            This connection is missing some. Your Linear history stays.
          </p>
        )}
      </div>
      {data.reauthorizing && (
        <p role="status" className="font-sans text-[13px] leading-5 text-text-muted">
          Waiting for you in Linear. If you closed it, authorize again.
        </p>
      )}
      {notice && (
        <div role="alert" className="space-y-1 font-sans text-[13px] leading-5 text-health-error">
          <p>{notice.title}</p>
          {notice.body && <p>{notice.body}</p>}
        </div>
      )}
      {askSecret && (
        <div className="space-y-2">
          <label htmlFor={id} className="block font-sans text-[13px] text-text-muted">
            Client secret
          </label>
          <input
            id={id}
            autoFocus
            value={secret}
            disabled={busy}
            onChange={(event) => setSecret(event.target.value)}
            className={inputClass}
            {...notACredentialField}
          />
          <p className="font-sans text-[13px] leading-5 text-text-muted">
            Copy it from this app’s page in Linear.
          </p>
        </div>
      )}
      {error && <InlineError>{error}</InlineError>}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          variant="outline"
          disabled={busy || !data.installationId}
          className={dialogButton}
        >
          {starting ? 'Opening Linear…' : askingSecret ? 'Authorize in Linear' : 'Authorize again'}
        </Button>
        {askingSecret && (
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setAskingSecret(false);
              setSecret('');
              setError('');
            }}
            className={dialogButton}
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}

// Only invalid_client says the secret is wrong; every other outcome left
// nothing stored and says so.
const clientSecretResults: Record<Exclude<LinearClientSecretResult, 'saved'>, string> = {
  rejected: 'Linear didn’t accept this Client secret. Check that it belongs to the app with this Client ID.',
  expired: 'Linear no longer accepts this authorization. Authorize again to reconnect.',
  unavailable: 'Couldn’t verify this secret with Linear. Nothing was saved. Try again.',
  unsaved: 'Couldn’t save the updated credentials. Try again. If Linear ended this authorization, you’ll be asked to authorize again.',
  changed: 'This connection changed while you were editing, so nothing was saved. Refresh and try again.',
};

/**
 * Installations made before Anima kept the client secret can add it here.
 * Linear checks it before anything is stored, so a typo changes nothing.
 */
function ClientSecretFact({
  agentId,
  data,
  disabled,
  onChanged,
}: {
  agentId: string;
  data: LinearStatus;
  disabled: boolean;
  onChanged: () => Promise<LinearStatus | undefined>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const ids = useId();
  const saved = Boolean(data.clientSecretSaved);
  const action = !saved ? 'Add' : data.clientRejected ? 'Replace' : '';

  async function submit(event: FormEvent) {
    event.preventDefault();
    const parsed = LinearClientSecretRequest.safeParse({ installationId: data.installationId, clientSecret: value.trim() });
    if (!parsed.success) {
      setMessage({ ok: false, text: 'Paste the Client secret exactly as Linear shows it.' });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const { result } = await saveLinearClientSecret(agentId, parsed.data);
      if (result === 'saved') setEditing(false);
      setMessage(result === 'saved' ? { ok: true, text: 'Client secret saved.' } : { ok: false, text: clientSecretResults[result] });
      void onChanged();
    } catch {
      // The answer was lost, not necessarily the save. Re-read what is stored:
      // a stored secret Linear accepts leaves nothing to try again.
      const now = await onChanged().catch(() => undefined);
      if (now?.clientSecretSaved && !now.clientRejected) setEditing(false);
      else setMessage({ ok: false, text: 'Couldn’t save the Client secret. Try again.' });
    } finally {
      setValue('');
      setSaving(false);
    }
  }

  return (
    <div className={factRow}>
      <dt className="font-sans text-[13px] leading-6 text-text-muted">Client secret</dt>
      <dd className="min-w-0 space-y-2">
        <div className="flex min-w-0 items-center justify-between gap-3">
          <span className={`font-serif text-[15px] leading-6 ${saved ? 'text-text' : 'text-text-muted'}`}>
            {saved ? 'Stored on this machine' : 'Not stored'}
          </span>
          {action && !editing && (
            <button
              type="button"
              disabled={disabled}
              aria-label={`${action} Client secret`}
              onClick={() => {
                setMessage(null);
                setEditing(true);
              }}
              className={quietLink}
            >
              {action}
            </button>
          )}
        </div>
        {editing && (
          <form onSubmit={(event) => void submit(event)} className="space-y-2">
            <label htmlFor={`${ids}-client-secret`} className="sr-only">
              Client secret
            </label>
            <input
              id={`${ids}-client-secret`}
              autoFocus
              required
              disabled={saving}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              aria-describedby={`${ids}-client-secret-help`}
              {...notACredentialField}
              className={inputClass}
            />
            <p id={`${ids}-client-secret-help`} className="font-sans text-[12px] leading-relaxed text-text-subtle">
              Copy it from the app’s page in Linear.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" disabled={saving || disabled || !value.trim()} className={dialogButton}>
                {saving ? 'Checking…' : 'Save'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={saving}
                onClick={() => {
                  setEditing(false);
                  setValue('');
                  setMessage(null);
                }}
                className={dialogButton}
              >
                Cancel
              </Button>
            </div>
          </form>
        )}
        {message && (
          <p
            role={message.ok ? 'status' : 'alert'}
            className={`font-sans text-[13px] leading-5 ${message.ok ? 'text-health-ok' : 'text-health-error'}`}
          >
            {message.text}
          </p>
        )}
      </dd>
    </div>
  );
}

function Loading() {
  return (
    <ConnectionHeader logo={linearLogo} title="Linear">
      <span role="status">Loading…</span>
    </ConnectionHeader>
  );
}

function ReadError({
  what,
  refresh = false,
  alone = false,
  onRetry,
}: {
  what: string;
  refresh?: boolean;
  /** Nothing else to show: the dialog opens with this. */
  alone?: boolean;
  onRetry: () => void;
}) {
  const line = (
    <p role="alert" className="font-sans text-[13px] leading-5 text-health-error">
      Couldn’t {refresh ? 'refresh' : 'load'} {what}.{' '}
      <button type="button" onClick={onRetry} className="inline-flex min-h-[44px] items-center px-1 underline underline-offset-2 md:min-h-0">
        Retry
      </button>
    </p>
  );
  if (!alone) return line;
  return (
    <ConnectionHeader logo={linearLogo} title="Linear">
      {line}
    </ConnectionHeader>
  );
}
