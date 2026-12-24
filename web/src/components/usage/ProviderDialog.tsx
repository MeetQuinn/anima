import { useState } from 'react';

import type { ProviderCliRow } from '@shared/provider-cli';
import type { ProviderContextLimitRow } from '@shared/provider-context-limits';
import type { ProviderLoginMode, ProviderLoginRow } from '@shared/provider-login';
import type { ProviderRuntimeCommandRow } from '@shared/provider-runtime-commands';
import type { ProviderUsageRow } from '@shared/provider-usage';
import { Button } from '@/components/ui/button';
import { CopyButton, useCopy } from '@/components/ui/copy';
import { Dialog, DialogHeader } from '@/components/ui/dialog';
import { Disclosure } from '@/components/ui/disclosure';
import { FormField, Input, Textarea } from '@/components/ui/field';
import { InlineError, Loading } from '@/components/ui/notice';
import { Row, RowNote, Rows } from '@/components/ui/rows';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import { renderInlineCode } from '@/lib/inline-code';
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
    <Dialog title={label} hideTitle closeLabel={`Close ${label}`} onClose={onClose}>
      <div className="space-y-5">
        <DialogHeader>
          <div className="flex items-center gap-4">
            <BrandIcon provider={management.provider} label={label} />
            <h3 className="type-title text-text">{label}</h3>
          </div>
        </DialogHeader>
        <Rows ruled>
          <Version management={management} locked={updateLocked} onUpdate={onUpdate} />
          {connection && connection.method !== 'subscription' && (
            <Row label="Connection">
              {connectionLabel(connection)}
              {connection.endpoint && <RowNote>{connection.endpoint}</RowNote>}
              {connection.credential === 'helper' && <RowNote>Through a credential helper</RowNote>}
            </Row>
          )}
          {trouble && (
            <Row label="Usage">
              {trouble}
              {why && <RowNote>{renderInlineCode(why)}</RowNote>}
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
              {login.state === 'unknown' && login.detail && <RowNote>{login.detail}</RowNote>}
            </Row>
          )}
          {agents.length > 0 && <Row label="Used by">{agents.join(', ')}</Row>}
          {contextLimit && (
            <Row label="Context limit" field>
              <Select
                value={String(contextLimit.maxTokens ?? NO_LIMIT)}
                onValueChange={(value) => onContextLimitChange(value === NO_LIMIT ? null : Number(value))}
              >
                <SelectTrigger
                  aria-label={`${label} context limit`}
                  disabled={contextLimitSaving}
                  className="w-full md:w-56"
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
              <RowNote className="mt-1.5">Every agent on {label}, from its next session.</RowNote>
              {contextLimitError && <InlineError>{contextLimitError}</InlineError>}
            </Row>
          )}
        </Rows>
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
    </Dialog>
  );
}

function contextLimitLabel(tokens: number | null, recommended: number): string {
  if (tokens === null) return 'No Anima limit';
  return `${formatContextTokens(tokens)}${tokens === recommended ? ' · recommended' : ''}`;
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
    <Row
      label="Version"
      action={
        offer &&
        management.updateMode === 'managed' && (
          <Button size="row" disabled={locked} onClick={onUpdate}>
            Update
          </Button>
        )
      }
    >
      {installedVersion ?? 'Version unknown'}
      {installing && <RowNote>Installing…</RowNote>}
      {offer && <RowNote>{latestVersion ? `${latestVersion} is available` : 'An update is available'}</RowNote>}
      {operation?.status === 'failed' && <InlineError>{operation.error ?? 'Couldn’t update it.'}</InlineError>}
      {offer && management.updateMode === 'manual' && manualCommand && (
        <ManualUpdate key={manualCommand} command={manualCommand} detail={management.sourceDetail} />
      )}
      {oldSessions && (
        <RowNote>
          New sessions use {installedVersion}. Existing sessions keep their current version until restart.
        </RowNote>
      )}
    </Row>
  );
}

function ManualUpdate({ command, detail }: { command: string; detail?: string }) {
  const copy = useCopy(command);
  return (
    <div className="mt-2 space-y-2 type-ui text-text-muted">
      <p>
        Run <code className="select-text break-all type-code text-text">{command}</code> on this machine to
        update.
      </p>
      {detail && <p className="text-text-subtle">{detail}</p>}
      <CopyButton copy={copy}>Copy update command</CopyButton>
      {copy.failed && <InlineError>Couldn’t copy. Select the command and copy it by hand.</InlineError>}
      {copy.copied && <p role="status" className="sr-only">Command copied.</p>}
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
  return (
    <div>
      <Disclosure open={open} onClick={() => setOpen(!open)}>
        Advanced
      </Disclosure>
      {open && !stored && (
        error ? <InlineError className="mt-3">{error}</InlineError> : <Loading />
      )}
      {open && stored && (
        <form
          className="mt-3 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            onSave(nextCommand, nextArgs);
          }}
        >
          <FormField label="Command">
            {(field) => (
              <Input
                {...field}
                mono
                aria-label={`${label} command`}
                autoCapitalize="off"
                autoComplete="off"
                disabled={saving}
                onChange={(event) => setEdit({ ...draft, command: event.currentTarget.value })}
                placeholder={stored.defaultCommand}
                spellCheck={false}
                value={draft.command}
              />
            )}
          </FormField>
          <FormField label="Arguments, one per line">
            {(field) => (
              <Textarea
                {...field}
                mono
                aria-label={`${label} arguments`}
                autoCapitalize="off"
                autoComplete="off"
                disabled={saving}
                onChange={(event) => setEdit({ ...draft, args: event.currentTarget.value })}
                placeholder={stored.provider === 'claude-code' ? '--chrome' : '--flag'}
                rows={2}
                spellCheck={false}
                value={draft.args}
              />
            )}
          </FormField>
          <div className="flex items-center justify-between gap-4">
            <p className="type-ui text-text-subtle">
              For agents that don’t set their own command.
            </p>
            <Button type="submit" disabled={!changed || saving}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </div>
          {error && <InlineError>{error}</InlineError>}
        </form>
      )}
    </div>
  );
}
