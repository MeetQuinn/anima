import { useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';

import type { ProviderLoginMode, ProviderLoginRow } from '@shared/provider-login';
import { copyTextToClipboard } from '@/lib/clipboard';
import { Button } from '@/components/ui/button';
import { InlineError, dialogButton, fieldClass } from '@/views/agents/profile/Connection';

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
  const expires = operation.expiresAt ? new Date(operation.expiresAt) : undefined;

  if (login.state === 'signed_in' && !running && operation.status !== 'failed' && !error) return null;

  return (
    <div className="space-y-3 font-sans text-[13px] leading-5" data-testid={`provider-sign-in-${login.provider}`}>
      {running ? (
        <div className="space-y-3 rounded-lg bg-surface-elevated px-4 py-3.5">
          <p className="text-text-muted">
            {operation.mode === 'device'
              ? `Open the link on any device, enter the code, and sign in to ${label}.`
              : operation.mode === 'paste'
                ? `Open the link on any device and sign in to ${label}. The page then shows a code: paste it here.`
                : 'Finish signing in on this machine’s browser. This updates automatically when you’re done.'}
          </p>
          {operation.url ? (
            <a
              className="inline-flex min-h-11 items-center gap-1.5 text-accent underline-offset-2 outline-none hover:underline focus-visible:outline focus-visible:outline-accent md:min-h-0"
              href={operation.url}
              rel="noreferrer"
              target="_blank"
            >
              <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="line-clamp-2 break-all">{operation.url}</span>
            </a>
          ) : (
            <p className="text-text-subtle">Waiting for sign-in link…</p>
          )}
          {operation.mode === 'device' && operation.code && (
            <div className="flex flex-wrap items-center gap-3">
              <code
                aria-label={`${label} one-time code`}
                className="font-mono text-[20px] font-semibold tracking-[0.12em] text-text"
              >
                {operation.code}
              </code>
              <Button variant="outline" className={dialogButton} onClick={() => void copyCode()} title="Copy code">
                {copyStatus === 'copied' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                {copyStatus === 'copied' ? 'Copied' : 'Copy'}
              </Button>
            </div>
          )}
          {copyStatus === 'failed' && <InlineError>Could not copy. Select and copy the code manually.</InlineError>}
          {operation.mode === 'paste' && operation.url && !operation.codeSubmittedAt && (
            <form
              className="flex items-center gap-2"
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
                className={`${fieldClass} flex-1`}
                disabled={busy}
                onChange={(event) => setPasted(event.currentTarget.value)}
                placeholder="Code from the sign-in page"
                spellCheck={false}
                value={pasted}
              />
              <Button type="submit" className={dialogButton} disabled={busy || !pasted.trim()}>
                Submit code
              </Button>
            </form>
          )}
          {operation.mode === 'paste' && operation.codeSubmittedAt && (
            <p className="text-text-muted">{`Code sent. Waiting for ${label} to finish…`}</p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="outline" className={dialogButton} disabled={busy} onClick={onCancel}>
              Cancel sign-in
            </Button>
            {expires && (
              <span className="text-text-subtle">
                {`Expires at ${expires.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
              </span>
            )}
          </div>
        </div>
      ) : (
        login.state !== 'signed_in' && (
          <div className="flex flex-wrap items-center gap-2">
            {browserCommand && (
              <Button
                className={dialogButton}
                disabled={busy}
                onClick={() => onStart('browser')}
                title={`Runs ${browserCommand} and opens the sign-in page in a browser on this machine`}
              >
                Sign in on this machine
              </Button>
            )}
            {deviceCommand && (
              <Button
                variant={browserCommand ? 'outline' : 'default'}
                className={dialogButton}
                disabled={busy}
                onClick={() => onStart('device')}
                title={`Runs ${deviceCommand} to sign in on any device with a one-time code`}
              >
                Sign in with a code
              </Button>
            )}
            {pasteCommand && (
              <Button
                variant={browserCommand || deviceCommand ? 'outline' : 'default'}
                className={dialogButton}
                disabled={busy}
                onClick={() => {
                  setPasted('');
                  onStart('paste');
                }}
                title={`Runs ${pasteCommand} and shows its sign-in link; you paste back the code the page gives you`}
              >
                Sign in
              </Button>
            )}
          </div>
        )
      )}

      {operation.status === 'failed' && operation.error && <InlineError>{operation.error}</InlineError>}
      {operation.status === 'cancelled' && !error && <p className="text-text-subtle">Sign-in canceled.</p>}
      {error && <InlineError>{error}</InlineError>}
      {login.state !== 'signed_in' && (
        <p className="text-text-subtle">
          Runs <code className="font-mono text-[12px]">{loginCommand}</code> on this machine. {label} keeps the
          sign-in, and every agent on {label} uses it.
        </p>
      )}
    </div>
  );
}
