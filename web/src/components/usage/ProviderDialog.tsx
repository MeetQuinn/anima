import { useState, type ReactNode } from 'react';
import { Check, ChevronRight, Copy } from 'lucide-react';

import type { ProviderCliRow } from '@shared/provider-cli';
import type { ProviderContextLimitRow } from '@shared/provider-context-limits';
import type { ProviderLoginMode, ProviderLoginRow } from '@shared/provider-login';
import type { ProviderRuntimeCommandRow } from '@shared/provider-runtime-commands';
import type { ProviderUsageRow } from '@shared/provider-usage';
import { DialogHeader, DialogShell } from '@/components/DialogShell';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import { copyTextToClipboard } from '@/lib/clipboard';
import { renderInlineCode } from '@/lib/inline-code';
import { Facts, InlineError, dialogButton, factRow, fieldClass } from '@/views/agents/profile/Connection';
import { BrandIcon } from './BrandIcon';
import { usableLogin } from './ProviderRow';
import { ProviderSignIn } from './ProviderSignIn';
import {
  connectionLabel,
  extraValue,
  formatContextTokens,
  providerUsageErrorMessage,
  runtimeArgsFromEditor,
  splitExtras,
  usageTrouble,
} from './format';

const NO_LIMIT = 'no-anima-limit';

/**
 * Everything about one provider that its row doesn't say: which version and how
 * to update it, how it signs in, who uses it, and how Anima starts it.
 */
export function ProviderDialog({
  management,
  usage,
  login: anyLogin,
  loginBusy,
  loginError,
  onLoginStart,
  onLoginCancel,
  onLoginCode,
  updateLocked,
  onUpdate,
  contextLimit,
  contextLimitError,
  contextLimitSaving,
  onContextLimitChange,
  runtimeCommand,
  runtimeCommandError,
  runtimeCommandSaving,
  onRuntimeCommandSave,
  onClose,
}: {
  management: ProviderCliRow;
  usage?: ProviderUsageRow;
  login?: ProviderLoginRow;
  loginBusy: boolean;
  loginError?: string;
  onLoginStart: (mode: ProviderLoginMode) => void;
  onLoginCancel: () => void;
  onLoginCode: (code: string) => void;
  updateLocked: boolean;
  onUpdate: () => void;
  contextLimit?: ProviderContextLimitRow;
  contextLimitError?: string;
  contextLimitSaving: boolean;
  onContextLimitChange: (maxTokens: number | null) => void;
  /** Missing until the saved command is known: an unanswered question must not look like "nothing saved". */
  runtimeCommand?: ProviderRuntimeCommandRow;
  runtimeCommandError?: string;
  runtimeCommandSaving: boolean;
  onRuntimeCommandSave: (command: string | null, args: string[]) => void;
  onClose: () => void;
}) {
  const { label } = management;
  const login = usableLogin(anyLogin, usage);
  const connection = usage?.connection;
  const { plan, rest } = splitExtras(usage?.extras ?? []);
  const trouble = usage ? usageTrouble(usage) : 'Not configured';
  const why = usage && trouble ? providerUsageErrorMessage(usage) : null;
  const agents = management.agents.filter((agent) => agent.enabled).map((agent) => agent.name);
  return (
    <DialogShell title={label} hideTitle closeLabel={`Close ${label}`} onClose={onClose}>
      <div className="space-y-5">
        <DialogHeader>
          <div className="flex items-center gap-4">
            <BrandIcon provider={management.provider} label={label} />
            <h3 className="font-serif text-[20px] font-semibold leading-7 text-text">{label}</h3>
          </div>
        </DialogHeader>
        <Facts>
          <Version management={management} locked={updateLocked} onUpdate={onUpdate} />
          {connection && connection.method !== 'subscription' && (
            <Row label="Connection">
              {connectionLabel(connection)}
              {connection.endpoint && <Aside>{connection.endpoint}</Aside>}
              {connection.credential === 'helper' && <Aside>Through a credential helper</Aside>}
            </Row>
          )}
          {trouble && (
            <Row label="Usage">
              {trouble}
              {why && <Aside>{renderInlineCode(why)}</Aside>}
            </Row>
          )}
          {usage?.account && <Row label="Account">{usage.account}</Row>}
          {plan && <Row label="Plan">{plan}</Row>}
          {rest.map((extra) => (
            <Row key={extra.label} label={extra.label}>
              {extraValue(extra)}
            </Row>
          ))}
          {login && login.state !== 'signed_in' && (
            <Row label="Sign-in">
              {login.state === 'signed_out' ? 'Not signed in' : 'Unknown'}
              {login.state === 'unknown' && login.detail && <Aside>{login.detail}</Aside>}
            </Row>
          )}
          {agents.length > 0 && <Row label="Used by">{agents.join(', ')}</Row>}
          {contextLimit && (
            <Row label="Context limit">
              <Select
                value={String(contextLimit.maxTokens ?? NO_LIMIT)}
                onValueChange={(value) => onContextLimitChange(value === NO_LIMIT ? null : Number(value))}
              >
                <SelectTrigger
                  aria-label={`${label} context limit`}
                  disabled={contextLimitSaving}
                  className="!h-[44px] w-full md:-my-1.5 md:!h-9 md:w-56"
                >
                  {contextLimitLabel(contextLimit.maxTokens, contextLimit.recommended)}
                </SelectTrigger>
                <SelectContent>
                  {[null, ...contextLimit.presets].map((preset) => (
                    <SelectItem key={preset ?? NO_LIMIT} value={String(preset ?? NO_LIMIT)}>
                      {contextLimitLabel(preset, contextLimit.recommended)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <span className="mt-1.5 block font-sans text-[13px] leading-5 text-text-muted md:mt-2.5">
                Every agent on {label}, from its next session.
              </span>
              {contextLimitError && <InlineError>{contextLimitError}</InlineError>}
            </Row>
          )}
        </Facts>
        {login && (
          <ProviderSignIn
            busy={loginBusy}
            error={loginError}
            label={label}
            login={login}
            onCancel={onLoginCancel}
            onStart={onLoginStart}
            onSubmitCode={onLoginCode}
          />
        )}
        <LaunchCommand
          label={label}
          stored={runtimeCommand}
          error={runtimeCommandError}
          saving={runtimeCommandSaving}
          onSave={onRuntimeCommandSave}
        />
      </div>
    </DialogShell>
  );
}

function contextLimitLabel(tokens: number | null, recommended: number): string {
  if (tokens === null) return 'No Anima limit';
  return `${formatContextTokens(tokens)}${tokens === recommended ? ' · recommended' : ''}`;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={factRow}>
      <dt className="font-sans text-[13px] leading-6 text-text-muted">{label}</dt>
      <dd className="min-w-0 break-words font-serif text-[15px] leading-6 text-text">{children}</dd>
    </div>
  );
}

/** A quieter line under a value. */
function Aside({ children }: { children: ReactNode }) {
  return <span className="block break-words font-sans text-[13px] leading-5 text-text-muted">{children}</span>;
}

function Version({ management, locked, onUpdate }: { management: ProviderCliRow; locked: boolean; onUpdate: () => void }) {
  const { installedVersion, latestVersion, manualCommand } = management;
  const operation = management.operation.provider === management.provider ? management.operation : undefined;
  const installing = operation?.status === 'running';
  const offer = !installing && management.updateAvailable;
  const oldSessions =
    operation?.status === 'succeeded' &&
    management.agents.some((agent) => agent.runningVersion && agent.runningVersion !== installedVersion);
  return (
    <Row label="Version">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {installedVersion ?? 'Version unknown'}
          {installing && <Aside>Installing…</Aside>}
          {offer && <Aside>{latestVersion ? `${latestVersion} is available` : 'An update is available'}</Aside>}
        </div>
        {offer && management.updateMode === 'managed' && (
          <Button className="h-11 rounded-md px-3 md:h-8" disabled={locked} onClick={onUpdate}>
            Update
          </Button>
        )}
      </div>
      {operation?.status === 'failed' && <InlineError>{operation.error ?? 'Update failed'}</InlineError>}
      {offer && management.updateMode === 'manual' && manualCommand && (
        <ManualUpdate key={manualCommand} command={manualCommand} detail={management.sourceDetail} />
      )}
      {oldSessions && (
        <Aside>
          New sessions use {installedVersion}. Existing sessions keep their current version until restart.
        </Aside>
      )}
    </Row>
  );
}

function ManualUpdate({ command, detail }: { command: string; detail?: string }) {
  const [copy, setCopy] = useState<'copied' | 'failed'>();
  return (
    <div className="mt-2 space-y-2 font-sans text-[13px] leading-5 text-text-muted">
      <p>
        Run <code className="select-text break-all font-mono text-[12px] text-text">{command}</code> on this machine to
        update.
      </p>
      {detail && <p className="text-text-subtle">{detail}</p>}
      <Button
        variant="outline"
        className={dialogButton}
        onClick={() => {
          setCopy(undefined);
          copyTextToClipboard(command).then(
            () => setCopy('copied'),
            () => setCopy('failed'),
          );
        }}
      >
        {copy === 'copied' ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        {copy === 'copied' ? 'Copied' : 'Copy update command'}
      </Button>
      {copy === 'failed' && <InlineError>Could not copy. Select the command and copy it manually.</InlineError>}
      {copy === 'copied' && <p role="status" className="sr-only">Command copied.</p>}
    </div>
  );
}

/**
 * How Anima starts the provider. Rarely touched, so it waits behind Advanced.
 * Saving writes both fields, so there is nothing to edit until the saved ones are
 * here, and a draft lasts only as long as the saved values it was made from.
 */
function LaunchCommand({
  label,
  stored,
  error,
  saving,
  onSave,
}: {
  label: string;
  stored?: ProviderRuntimeCommandRow;
  error?: string;
  saving: boolean;
  onSave: (command: string | null, args: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const source = JSON.stringify([stored?.command, stored?.args]);
  const saved = { source, command: stored?.command ?? '', args: stored?.args.join('\n') ?? '' };
  const [edit, setEdit] = useState(saved);
  const draft = edit.source === source ? edit : saved;
  const nextCommand = draft.command.trim() || null;
  const nextArgs = runtimeArgsFromEditor(draft.args);
  const changed = JSON.stringify([nextCommand, nextArgs]) !== source;
  const field = 'block font-sans text-[13px] leading-5 text-text-muted';
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-11 items-center gap-1.5 rounded-md font-sans text-[13px] leading-5 text-text-muted outline-none transition-colors hover:text-text focus-visible:outline focus-visible:outline-accent md:min-h-0"
      >
        <ChevronRight aria-hidden className={`size-3.5 transition-transform ${open ? 'rotate-90' : ''}`} />
        Advanced
      </button>
      {open && !stored && (
        <div className="mt-3">
          {error ? <InlineError>{error}</InlineError> : <p role="status" className={field}>Loading…</p>}
        </div>
      )}
      {open && stored && (
        <form
          className="mt-3 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            onSave(nextCommand, nextArgs);
          }}
        >
          <label className={field}>
            Command
            <input
              aria-label={`${label} command`}
              autoCapitalize="off"
              autoComplete="off"
              className={`${fieldClass} mt-1.5 font-mono`}
              disabled={saving}
              onChange={(event) => setEdit({ ...draft, command: event.currentTarget.value })}
              placeholder={stored.defaultCommand}
              spellCheck={false}
              value={draft.command}
            />
          </label>
          <label className={field}>
            Arguments, one per line
            <textarea
              aria-label={`${label} arguments`}
              autoCapitalize="off"
              autoComplete="off"
              className={`${fieldClass} mt-1.5 !h-auto min-h-[72px] resize-y py-2 font-mono leading-relaxed`}
              disabled={saving}
              onChange={(event) => setEdit({ ...draft, args: event.currentTarget.value })}
              placeholder={stored.provider === 'claude-code' ? '--chrome' : '--flag'}
              rows={2}
              spellCheck={false}
              value={draft.args}
            />
          </label>
          <div className="flex items-center justify-between gap-4">
            <p className="font-sans text-[13px] leading-5 text-text-subtle">
              For agents that don’t set their own command.
            </p>
            <Button type="submit" className={dialogButton} disabled={!changed || saving}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </div>
          {error && <InlineError>{error}</InlineError>}
        </form>
      )}
    </div>
  );
}
