import { useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';

import type { ProviderLoginMode, ProviderLoginRow } from '@shared/provider-login';
import { copyTextToClipboard } from '@/lib/clipboard';

// Sign-in block for one provider. Anima only relays what the provider CLI
// prints: a link (browser flow, completes on this machine) or a link plus a
// one-time code (device flow, completes on any device). A paste flow goes the
// other way too: the sign-in page shows a code and the panel hands it to the
// CLI. The credential itself never passes through the dashboard.
export function ProviderSignIn({
  busy = false,
  error,
  label,
  login,
  onCancel,
  onStart,
  onSubmitCode,
}: {
  busy?: boolean;
  error?: string;
  label: string;
  login: ProviderLoginRow;
  onCancel: () => void;
  onStart: (mode: ProviderLoginMode) => void;
  onSubmitCode: (code: string) => void;
}) {
  const operation = login.operation;
  // What a mode runs, as one line for a tooltip or the note under the block.
  const commandFor = (mode: ProviderLoginMode): string | undefined => {
    const option = login.modes.find((candidate) => candidate.mode === mode);
    return option ? [login.command, ...option.args].join(' ') : undefined;
  };
  const browserCommand = commandFor('browser');
  const deviceCommand = commandFor('device');
  const pasteCommand = commandFor('paste');
  // The command named under the block: the one running, else the provider's first mode.
  const loginCommand =
    (operation.status === 'running' && operation.mode ? commandFor(operation.mode) : undefined) ??
    browserCommand ??
    deviceCommand ??
    pasteCommand ??
    `${login.command} login`;
  const [pasted, setPasted] = useState('');
  const [codeCopy, setCodeCopy] = useState<{ code: string; status: 'copied' | 'failed' }>();
  const copyStatus = codeCopy?.code === operation.code ? codeCopy?.status : undefined;

  async function copyCode(): Promise<void> {
    const code = operation.code!;
    setCodeCopy(undefined);
    try {
      await copyTextToClipboard(code);
      setCodeCopy({ code, status: 'copied' });
    } catch {
      setCodeCopy({ code, status: 'failed' });
    }
  }
  const running = operation.status === 'running';
  // Signed-in providers show only the status line (totoday 08-29). When the
  // credential expires the CLI reports signed_out and the controls return.
  const controlsVisible = login.state !== 'signed_in';
  const stateLabel =
    login.state === 'signed_in' ? 'Signed in' : login.state === 'signed_out' ? 'Not signed in' : 'Unknown';
  const stateTone =
    login.state === 'signed_in' ? 'text-text' : login.state === 'signed_out' ? 'text-health-warn' : 'text-text-muted';
  const expires = operation.expiresAt ? new Date(operation.expiresAt) : undefined;

  return (
    <div className="space-y-1.5" data-testid={`provider-sign-in-${login.provider}`}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="font-sans text-[10px] font-medium uppercase tracking-[0.08em] text-text-subtle">Sign-in</span>
        <span className={`font-sans text-[12px] ${stateTone}`} title={login.state === 'signed_in' ? login.detail : undefined}>{stateLabel}</span>
        {login.detail && login.state !== 'signed_out' && login.state !== 'signed_in' && (
          <span className="min-w-0 truncate font-mono text-[10px] text-text-subtle" title={login.detail}>
            {login.detail}
          </span>
        )}
      </div>

      {running ? (
        <div className="space-y-2 rounded-sm border border-border-soft bg-surface-elevated px-3 py-2.5">
          <p className="font-sans text-[11px] leading-relaxed text-text-muted">
            {operation.mode === 'device'
              ? `Open the link on any device, enter the code, and sign in to ${label}.`
              : operation.mode === 'paste'
                ? `Open the link on any device and sign in to ${label}. The page then shows a code: paste it here.`
                : 'Finish signing in on this machine’s browser. This updates automatically when you’re done.'}
          </p>
          {operation.url ? (
            <a
              className="inline-flex min-h-[44px] md:min-h-[36px] items-center gap-1.5 font-mono text-[11px] text-accent underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              href={operation.url}
              rel="noreferrer"
              target="_blank"
            >
              <ExternalLink className="h-3 w-3 shrink-0" />
              <span className="break-all">{operation.url}</span>
            </a>
          ) : (
            <p className="font-sans text-[11px] text-text-subtle">Waiting for sign-in link…</p>
          )}
          {operation.mode === 'device' && operation.code && (
            <div className="flex flex-wrap items-center gap-2">
              <code
                aria-label={`${label} one-time code`}
                className="rounded-sm bg-surface px-2.5 py-1.5 font-mono text-[18px] font-semibold tracking-[0.12em] text-text"
              >
                {operation.code}
              </code>
              <button
                type="button"
                className="flex min-h-[44px] md:min-h-[36px] items-center gap-1 rounded-sm border border-border-soft px-2.5 font-sans text-[11px] text-text-muted hover:border-border hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                onClick={() => void copyCode()}
                title="Copy code"
              >
                {copyStatus === 'copied' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {copyStatus === 'copied' ? 'Copied' : 'Copy'}
              </button>
            </div>
          )}
          {copyStatus === 'failed' && (
            <p role="alert" className="font-sans text-[11px] text-health-error">Could not copy. Select and copy the code manually.</p>
          )}
          {operation.mode === 'paste' && operation.url && !operation.codeSubmittedAt && (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const code = pasted.trim();
                if (code) onSubmitCode(code);
              }}
            >
              <input
                aria-label={`${label} sign-in code`}
                autoCapitalize="off"
                autoComplete="off"
                className="min-h-[44px] md:min-h-[36px] min-w-0 flex-1 rounded-sm border border-border-soft bg-surface px-3 font-mono text-[12px] text-text placeholder:text-text-subtle focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-wait disabled:opacity-60"
                disabled={busy}
                onChange={(event) => setPasted(event.currentTarget.value)}
                placeholder="Code from the sign-in page"
                spellCheck={false}
                value={pasted}
              />
              <button type="submit" className="min-h-[44px] md:min-h-[36px] rounded-sm border border-border-soft px-3 font-sans text-[11px] font-medium text-text-muted hover:border-border hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40" disabled={busy || !pasted.trim()}>
                Submit code
              </button>
            </form>
          )}
          {operation.mode === 'paste' && operation.codeSubmittedAt && (
            <p className="font-sans text-[11px] text-text-muted">{`Code sent. Waiting for ${label} to finish…`}</p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {expires ? (
              <span className="font-sans text-[10px] text-text-subtle">
                {`Expires at ${expires.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
              </span>
            ) : (
              <span aria-hidden />
            )}
            <button
              type="button"
              className="min-h-[44px] md:min-h-[36px] rounded-sm border border-border-soft px-3 font-sans text-[11px] font-medium text-text-muted hover:border-border hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40"
              disabled={busy}
              onClick={onCancel}
            >
              Cancel sign-in
            </button>
          </div>
        </div>
      ) : !controlsVisible ? null : (
        <div className="flex flex-wrap items-center gap-2">
          {browserCommand && (
            <button
              type="button"
              className="min-h-[44px] md:min-h-[36px] rounded-sm border border-border-soft px-3 font-sans text-[11px] font-medium text-text-muted hover:border-border hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40"
              disabled={busy}
              onClick={() => onStart('browser')}
              title={`Runs ${browserCommand} and opens the sign-in page in a browser on this machine`}
            >
              Sign in on this machine
            </button>
          )}
          {deviceCommand && (
            <button
              type="button"
              className="min-h-[44px] md:min-h-[36px] rounded-sm border border-border-soft px-3 font-sans text-[11px] font-medium text-text-muted hover:border-border hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40"
              disabled={busy}
              onClick={() => onStart('device')}
              title={`Runs ${deviceCommand} to sign in on any device with a one-time code`}
            >
              Sign in with a code
            </button>
          )}
          {pasteCommand && (
            <button
              type="button"
              className="min-h-[44px] md:min-h-[36px] rounded-sm border border-border-soft px-3 font-sans text-[11px] font-medium text-text-muted hover:border-border hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40"
              disabled={busy}
              onClick={() => {
                setPasted('');
                onStart('paste');
              }}
              title={`Runs ${pasteCommand} and shows its sign-in link; you paste back the code the page gives you`}
            >
              Sign in
            </button>
          )}
        </div>
      )}

      {operation.status === 'failed' && operation.error && (
        <p className="font-sans text-[10px] leading-relaxed text-health-error">{operation.error}</p>
      )}
      {operation.status === 'cancelled' && !error && (
        <p className="font-sans text-[10px] leading-relaxed text-text-subtle">Sign-in canceled.</p>
      )}
      {error && <p className="font-sans text-[10px] leading-relaxed text-health-error">{error}</p>}
      {(running || controlsVisible) && (
        <p className="font-sans text-[10px] leading-relaxed text-text-subtle">
          Runs <code className="font-mono">{loginCommand}</code> on this machine. {label} stores your
          credentials, and all agents using {label} share them.
        </p>
      )}
    </div>
  );
}
