import { useState } from 'react';
import { Plus, Undo2, X } from 'lucide-react';
import {
  providerSupportsFastMode,
  type ProviderAvailability,
  type ProviderCatalogEntry,
} from '@shared/provider-catalog';
import type { AgentConfig, AgentUpdateProviderRequest } from '@shared/agent-config';
import { Button, IconButton } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Disclosure } from '@/components/ui/disclosure';
import { Checkbox, Input, Textarea } from '@/components/ui/field';
import { InlineError } from '@/components/ui/notice';
import { Editable, Row, RowNote, Rows } from '@/components/ui/rows';
import { Tag } from '@/components/ui/tag';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import {
  ConfirmRestartModal,
  RESERVED_ENV_KEYS,
  defaultEffortForModel,
  draftRowsFor,
  envPatchFromDraft,
  type EnvDraftRow,
} from './AgentFields';
import {
  effortOptionsForSelectedModel,
  preferredEffort,
  providerModelAuthorityLabel,
  providerReady,
  providerUnavailableHint,
  providerUnavailableLabel,
} from '@/lib/provider-availability';
import { renderInlineCode } from '@/lib/inline-code';
import { providerKindLabel, providerValueLabel } from '@/lib/provider-display';
import { runtimeArgsFromEditor } from '@/components/usage/format';
import { errorText } from '@/lib/error-text';

type AgentProvider = NonNullable<AgentConfig['provider']>;

// ── RuntimeRow ────────────────────────────────────────────────────────────────

// Task #183: one "Runtime" ledger group merging the old Provider and Launch env
// rows, plus the agent-level runtime command/args overrides (PR #663 aligned).
// Read-only: the provider line always shows; the command and environment lines
// show ONLY when something is set. Editing happens in one modal, saved as one
// atomic provider update.
export function RuntimeRow({
  provider,
  providerOptions,
  providerAvailability,
  isActive,
  onCommit,
}: {
  provider: AgentProvider;
  providerOptions: ProviderCatalogEntry[];
  providerAvailability?: ProviderAvailability[] | null;
  isActive: boolean;
  onCommit: (update: AgentUpdateProviderRequest, opts: { envOnly: boolean }) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const effort = 'reasoningEffort' in provider ? (provider.reasoningEffort ?? '') : '';
  const currentEntry = providerOptions.find((option) => option.kind === provider.kind);
  const hasEffort =
    effortOptionsForSelectedModel(currentEntry, provider.model, providerAvailability).length > 0;
  const showEffort = hasEffort && Boolean(effort);
  const fastMode = 'fastMode' in provider && provider.fastMode === true;
  const commandSet = Boolean(provider.runtimeCommand) || (provider.runtimeArgs?.length ?? 0) > 0;
  const envKeys = Object.keys(provider.env ?? {}).sort();
  const commandLine = [provider.runtimeCommand ?? currentEntry?.command ?? provider.kind]
    .concat(provider.runtimeArgs ?? [])
    .join(' ');

  return (
    <Row label="Runtime">
      <Editable onEdit={() => setOpen(true)}>
        <span className="flex min-w-0 flex-col gap-y-0.5">
          <span className="flex flex-wrap items-baseline">
            <span className="type-name text-text-muted">
              {providerKindLabel(provider.kind, providerOptions)}
            </span>
            <span className="type-ui mx-1.5 text-text-subtle">·</span>
            <span className="type-name text-text">
              {providerValueLabel(provider.model, currentEntry) || '—'}
            </span>
            {(showEffort || fastMode) && (
              // The per-model settings travel as one group. On phones it takes
              // its own line, so a separator never dangles at a line end; from
              // md up it runs inline after a dot.
              <span className="flex basis-full items-baseline md:basis-auto">
                <span className="type-ui mx-1.5 hidden text-text-subtle md:inline">
                  ·
                </span>
                {showEffort && (
                  <span className="type-name text-text-muted">
                    {providerValueLabel(effort)}
                  </span>
                )}
                {fastMode && (
                  // A setting tag, like the effort before it: this surface shows
                  // config, not provider-side availability for the account and
                  // model, so the full name and the hover both say "requested".
                  <span title="Fast mode requested. Availability depends on your account and model." className={showEffort ? 'ml-2' : undefined}>
                    <Tag>
                      Fast <span className="sr-only">mode requested</span>
                    </Tag>
                  </span>
                )}
              </span>
            )}
          </span>
          {/* Unset lines stay hidden (totoday 08-15: 如果command和env没设置就不要出). */}
          {commandSet && (
            <span
              className="max-w-md truncate type-code text-text-muted"
              title={commandLine}
            >
              {commandLine}
            </span>
          )}
          {envKeys.length > 0 && (
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="shrink-0 type-ui text-text-muted">
                {envKeys.length} env var{envKeys.length === 1 ? '' : 's'}
              </span>
              <span className="max-w-sm truncate type-code text-text-subtle">
                {envKeys.join(', ')}
              </span>
            </span>
          )}
        </span>
      </Editable>
      {open && (
        <RuntimeModal
          provider={provider}
          providerOptions={providerOptions}
          providerAvailability={providerAvailability}
          isActive={isActive}
          onCommit={onCommit}
          onClose={() => setOpen(false)}
        />
      )}
    </Row>
  );
}

// ── RuntimeModal ──────────────────────────────────────────────────────────────

// One modal, three groups (Provider / Command / Environment), one atomic save.
// Launch-affecting changes (provider selection, command, args) go through the
// existing reload confirm; an env-only change saves directly, matching the old
// Launch env row. Full-screen sheet under md, centered card above.
function RuntimeModal({
  provider,
  providerOptions,
  providerAvailability,
  isActive,
  onCommit,
  onClose,
}: {
  provider: AgentProvider;
  providerOptions: ProviderCatalogEntry[];
  providerAvailability?: ProviderAvailability[] | null;
  isActive: boolean;
  onCommit: (update: AgentUpdateProviderRequest, opts: { envOnly: boolean }) => Promise<void>;
  onClose: () => void;
}) {
  const currentEffortOptions = effortOptionsForSelectedModel(
    providerOptions.find((option) => option.kind === provider.kind),
    provider.model,
    providerAvailability,
  );
  const currentEffort =
    'reasoningEffort' in provider && currentEffortOptions.length > 0
      ? (provider.reasoningEffort ?? '')
      : '';
  // The level on disk, whether or not the current menu offers it.
  const savedEffort = 'reasoningEffort' in provider ? (provider.reasoningEffort ?? null) : null;

  const hadCommandOverride =
    Boolean(provider.runtimeCommand) || (provider.runtimeArgs?.length ?? 0) > 0;
  // Absent and false are the same launch (the server injects nothing for
  // either), so the checkbox draft folds them together; an untouched box
  // sends no key.
  const currentFastMode = 'fastMode' in provider && (provider.fastMode ?? false);
  const hadOverrides = hadCommandOverride || currentFastMode;

  // Drafts (initialised on mount; the modal is conditionally rendered).
  const [draftKind, setDraftKind] = useState(provider.kind as string);
  const [draftModel, setDraftModel] = useState(provider.model);
  const [draftEffort, setDraftEffort] = useState(currentEffort);
  // Set when the operator picks a level from the menu; a model or kind change clears it.
  const [effortPicked, setEffortPicked] = useState(false);
  const [draftCommand, setDraftCommand] = useState(provider.runtimeCommand ?? '');
  const [draftArgs, setDraftArgs] = useState((provider.runtimeArgs ?? []).join('\n'));
  const [draftFastMode, setDraftFastMode] = useState(currentFastMode);
  // The launch override is an expert feature almost nobody sets (totoday,
  // 08-15: the terminal card dominated the modal), so it lives at the bottom
  // behind an Advanced disclosure, collapsed unless this agent already has an
  // override. Collapsing back with dirty drafts is safe: launch-affecting
  // saves still route through ConfirmRestartModal, and re-expanding shows the
  // drafts untouched. Future expert settings join this section.
  const [advancedOpen, setAdvancedOpen] = useState(hadOverrides);
  const [envRows, setEnvRows] = useState<EnvDraftRow[]>(() => draftRowsFor(provider.env));
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  // The update itself is rebuilt on confirm: a live menu can arrive while it is open.
  const [confirming, setConfirming] = useState<{ sessionBoundaryChanged: boolean } | null>(null);

  const draftEntry = providerOptions.find((option) => option.kind === draftKind);
  const draftModelOptions = draftEntry?.models ?? [];
  const draftEffortOptions = effortOptionsForSelectedModel(
    draftEntry,
    draftModel,
    providerAvailability,
  );
  const hasDraftEffort = draftEffortOptions.length > 0;
  const kindChanged = draftKind !== provider.kind;
  const draftUnavailableHint = providerAvailability
    ? providerUnavailableHint(draftEntry, providerAvailability)
    : undefined;
  const draftAuthority = providerModelAuthorityLabel(draftEntry, providerAvailability);
  const draftInstalled =
    !providerAvailability || !draftEntry || providerReady(draftEntry, providerAvailability);

  const modelChanged = kindChanged || draftModel !== provider.model;
  // A live list can change after a pick. A model picked in this dialog must still be on
  // the provider's list to save; the saved model stays as it is, listed or not.
  const draftModelMissing = modelChanged && !draftModelOptions.includes(draftModel ?? '');
  // The live menu can also change after a pick. A level for a newly picked model, or one
  // picked by hand, follows the model's latest menu, both shown and sent: the preferred
  // level while the menu has one, else null, which clears the saved level. An untouched
  // level on the saved model is not sent (undefined), so it stays as saved.
  const effortTouched = modelChanged || effortPicked;
  const effortTarget: string | null | undefined = !effortTouched
    ? undefined
    : hasDraftEffort
      ? preferredEffort(draftEffortOptions, draftEffort)
      : null;
  const selectedEffort = effortTouched ? (effortTarget ?? '') : currentEffort;
  const providerChanged =
    modelChanged || (effortTarget !== undefined && effortTarget !== savedEffort);
  const saveBlocked = draftModelMissing || (providerChanged && !draftInstalled);
  // When a Select's value leaves its item list, Base UI moves it back to the value the
  // Select opened with (or null) and reports that through onValueChange, which reads as an
  // operator's pick: a dropped Astra would turn back into the saved Sol. A value that is
  // not listed is passed as null, so Base UI leaves it alone; the triggers show the drafts.
  const modelSelectValue = draftModelOptions.includes(draftModel ?? '') ? draftModel : null;
  const effortSelectValue = draftEffortOptions.includes(selectedEffort) ? selectedEffort : null;

  function providerSelectable(option: ProviderCatalogEntry): boolean {
    if (option.kind === provider.kind) return true;
    if (!providerAvailability) return true;
    return providerReady(option, providerAvailability);
  }

  function handleKindChange(next: string | null) {
    if (!next) return;
    const nextEntry = providerOptions.find((option) => option.kind === next);
    if (!nextEntry || !providerSelectable(nextEntry)) return;
    setDraftKind(nextEntry.kind);
    setDraftModel(nextEntry.defaultModel);
    setDraftEffort(defaultEffortForModel(nextEntry, nextEntry.defaultModel, providerAvailability));
    setEffortPicked(false);
    // A launch override written for the old provider's CLI does not transfer
    // (server drops it on kind change); the drafts mirror that. Fast mode is
    // provider-specific and is also dropped rather than transferred.
    setDraftCommand('');
    setDraftArgs('');
    setDraftFastMode(false);
    setError(undefined);
  }

  function handleModelChange(next: string | null) {
    if (!next || !draftEntry) return;
    setDraftModel(next);
    setDraftEffort(defaultEffortForModel(draftEntry, next, providerAvailability));
    setEffortPicked(false);
    setError(undefined);
  }

  function updateEnvRow(id: string, patch: Partial<EnvDraftRow>) {
    setEnvRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
    setError(undefined);
  }

  function addEnvRow() {
    setEnvRows((current) => [
      ...current,
      { id: `new-${Date.now()}-${current.length}`, key: '', value: '' },
    ]);
    setError(undefined);
  }

  function buildUpdate():
    | { update: AgentUpdateProviderRequest; launchAffecting: boolean }
    | { error: string } {
    const update: AgentUpdateProviderRequest = {};

    if (providerChanged) {
      update.kind = draftKind;
      update.model = draftModel;
      // null when the menu is empty: a hidden level must not ride along.
      if (effortTarget !== undefined) update.reasoningEffort = effortTarget;
    }

    const commandDraft = draftCommand.trim();
    const nextArgs = runtimeArgsFromEditor(draftArgs);
    let launchAffecting = providerChanged;
    if (kindChanged) {
      // The server drops old-kind overrides; only send values the operator
      // typed for the NEW kind. fastMode must NEVER ride along to a provider
      // that does not support it — the server 400s the whole atomic update.
      if (commandDraft) update.runtimeCommand = commandDraft;
      if (nextArgs.length > 0) update.runtimeArgs = nextArgs;
      if (providerSupportsFastMode(draftKind) && draftFastMode) update.fastMode = true;
    } else {
      const currentCommand = provider.runtimeCommand ?? '';
      const currentArgs = provider.runtimeArgs ?? [];
      if (commandDraft !== currentCommand) {
        // Empty = inherit the Providers-page value (null clears the override).
        update.runtimeCommand = commandDraft || null;
        launchAffecting = true;
      }
      if (JSON.stringify(nextArgs) !== JSON.stringify(currentArgs)) {
        update.runtimeArgs = nextArgs.length > 0 ? nextArgs : null;
        launchAffecting = true;
      }
      if (providerSupportsFastMode(draftKind) && draftFastMode !== currentFastMode) {
        // Toggling changes provider launch config, so it routes through the
        // restart confirm like command/args.
        update.fastMode = draftFastMode;
        launchAffecting = true;
      }
    }

    const envResult = envPatchFromDraft(envRows);
    if ('error' in envResult) return { error: envResult.error };
    if (Object.keys(envResult.patch).length > 0) update.env = envResult.patch;

    return { update, launchAffecting };
  }

  async function commit(update: AgentUpdateProviderRequest, envOnly: boolean) {
    setBusy(true);
    setError(undefined);
    try {
      await onCommit(update, { envOnly });
      onClose();
    } catch (e) {
      setError(errorText(e));
      setConfirming(null);
    } finally {
      setBusy(false);
    }
  }

  function handleSave() {
    if (busy || saveBlocked) return;
    const result = buildUpdate();
    if ('error' in result) {
      setError(result.error);
      return;
    }
    const { update, launchAffecting } = result;
    if (Object.keys(update).length === 0) {
      onClose();
      return;
    }
    if (launchAffecting) {
      setConfirming({ sessionBoundaryChanged: kindChanged });
    } else {
      void commit(update, true);
    }
  }

  // Sends what the drafts build now, under the lists and menus as they are now. When
  // those changed under the confirm so the save is blocked, it returns to the editor.
  function handleConfirm() {
    if (busy) return;
    const result = saveBlocked ? undefined : buildUpdate();
    if (!result || 'error' in result) {
      setConfirming(null);
      if (result) setError(result.error);
      return;
    }
    if (Object.keys(result.update).length === 0) {
      setConfirming(null);
      onClose();
      return;
    }
    void commit(result.update, !result.launchAffecting);
  }

  return (
    // While a save is pending the editor stays: a rejection renders inline, with the drafts intact.
    <Dialog
      title="Runtime"
      size="lg"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          {error && (
            <InlineError className="mr-auto min-w-0 py-1">{error}</InlineError>
          )}
          <Button variant="quiet" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={busy || saveBlocked} onClick={handleSave}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <Rows labels="over" className="mt-2">
        <Row label="Provider" field>
          <div className="space-y-2.5 type-ui">
            {/* Stack fields on phones so model names and menu arrows stay readable. */}
            <div className="grid grid-cols-1 items-center gap-2 md:flex md:flex-wrap">
              <Select value={draftKind} onValueChange={handleKindChange}>
                <SelectTrigger
                  className="md:w-36"
                  aria-label="Provider"
                  disabled={busy}
                >
                  {providerKindLabel(draftKind, providerOptions)}
                </SelectTrigger>
                <SelectContent>
                  {providerOptions.map((opt) => {
                    const unavailableLabel = providerAvailability
                      ? providerUnavailableLabel(opt, providerAvailability)
                      : undefined;
                    return (
                      <SelectItem
                        key={opt.kind}
                        value={opt.kind}
                        disabled={!providerSelectable(opt)}
                      >
                        {opt.label}
                        {unavailableLabel ? ` · ${unavailableLabel}` : ''}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
              <Select value={modelSelectValue} onValueChange={handleModelChange}>
                <SelectTrigger
                  className="md:w-auto md:min-w-48 md:flex-1"
                  aria-label="Model"
                  disabled={busy}
                >
                  {draftModelMissing ? (
                    <span className="text-text-subtle">Pick a model</span>
                  ) : (
                    providerValueLabel(draftModel, draftEntry)
                  )}
                </SelectTrigger>
                <SelectContent>
                  {draftModelOptions.map((opt) => (
                    <SelectItem key={opt} value={opt}>
                      {providerValueLabel(opt, draftEntry)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {hasDraftEffort && !draftModelMissing && (
                <Select
                  value={effortSelectValue}
                  onValueChange={(v) => {
                    if (!v) return;
                    setDraftEffort(v);
                    setEffortPicked(true);
                  }}
                >
                  <SelectTrigger
                    className="md:w-28"
                    aria-label="Reasoning effort"
                    disabled={busy}
                  >
                    {selectedEffort ? (
                      providerValueLabel(selectedEffort)
                    ) : (
                      <span className="text-text-subtle">Effort</span>
                    )}
                  </SelectTrigger>
                  <SelectContent>
                    {draftEffortOptions.map((opt) => (
                      <SelectItem key={opt} value={opt}>
                        {providerValueLabel(opt)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            {draftUnavailableHint && (
              <RowNote>{renderInlineCode(draftUnavailableHint)}</RowNote>
            )}
            {draftModelMissing && !draftUnavailableHint && (
              <RowNote className="text-health-warn-ink">
                {draftModel
                  ? `${providerValueLabel(draftModel, draftEntry)} is no longer in the model list. Pick another model.`
                  : 'Pick a model.'}
              </RowNote>
            )}
            {draftAuthority && !draftUnavailableHint && (
              <RowNote className="text-text-subtle">{draftAuthority}</RowNote>
            )}
            {kindChanged && (
              <RowNote>
                Starts a fresh session. Memory, notes, and history stay intact.
                {hadCommandOverride ? ' The previous command override was cleared.' : ''}
                {currentFastMode ? ' Fast mode was turned off.' : ''}
              </RowNote>
            )}
          </div>
        </Row>

        <Row label="Environment" field>
          <div className="space-y-2.5">
            {envRows.length > 0 && (
              <div className="space-y-1.5">
                {envRows.map((row) => (
                  <div key={row.id} className={row.deleted ? 'opacity-45' : ''}>
                    {/* KEY = value reads as the assignment it becomes. */}
                    <div className="flex items-center gap-2">
                      <Input
                        mono
                        aria-label="Variable name"
                        value={row.key}
                        disabled={busy || row.deleted}
                        placeholder="KEY"
                        onChange={(e) => updateEnvRow(row.id, { key: e.currentTarget.value })}
                        className={`w-36 shrink-0 sm:w-44 ${row.deleted ? 'line-through' : ''}`}
                      />
                      <span
                        aria-hidden
                        className="select-none type-code text-text-subtle"
                      >
                        =
                      </span>
                      <Input
                        mono
                        aria-label={`Value of ${row.key || 'the new variable'}`}
                        value={row.value}
                        disabled={busy || row.deleted}
                        placeholder={row.originalKey ? 'unchanged' : 'value'}
                        onChange={(e) => updateEnvRow(row.id, { value: e.currentTarget.value })}
                        className="flex-1"
                      />
                      <IconButton
                        icon={row.deleted ? Undo2 : X}
                        size="sm"
                        disabled={busy}
                        label={
                          row.deleted
                            ? 'Keep this variable'
                            : row.originalKey
                              ? 'Remove on save'
                              : 'Discard'
                        }
                        onClick={() => {
                          if (row.originalKey) updateEnvRow(row.id, { deleted: !row.deleted });
                          else
                            setEnvRows((current) =>
                              current.filter((candidate) => candidate.id !== row.id),
                            );
                        }}
                      />
                    </div>
                    {RESERVED_ENV_KEYS.has(row.key.trim()) && !row.deleted && (
                      <RowNote className="mt-1 text-health-warn-ink">
                        {row.key.trim()} is managed by Anima and cannot be set here.
                      </RowNote>
                    )}
                  </div>
                ))}
              </div>
            )}
            <Button variant="outline" disabled={busy} onClick={addEnvRow}>
              <Plus aria-hidden="true" />
              Add variable
            </Button>
            {/* Reserved-key rejection surfaces inline per row. Saved values
                  never read back (placeholder says "unchanged") — totoday cut
                  the hint line explaining that; the placeholder carries it. */}
          </div>
        </Row>
      </Rows>

      <div className="border-t border-border-soft/60 pt-2">
        <Disclosure open={advancedOpen} onClick={() => setAdvancedOpen((open) => !open)}>
          Advanced
        </Disclosure>
        {advancedOpen && (
          <Rows labels="over">
            {providerSupportsFastMode(draftKind) && (
              <Row label="Fast mode" field>
                <Checkbox
                  checked={draftFastMode}
                  disabled={busy}
                  onChange={(e) => {
                    setDraftFastMode(e.currentTarget.checked);
                    setError(undefined);
                  }}
                  note={
                    draftKind === 'claude-code'
                      ? 'Needs fast mode and usage credits in your Anthropic organization. Claude can still run at standard speed.'
                      : 'On supported models and accounts. Costs more: 2.5× quota, 2× credits, or Priority API pricing.'
                  }
                >
                  Request fast mode
                </Checkbox>
              </Row>
            )}
            <Row label="Command" field>
              <div className="space-y-2">
                <Input
                  mono
                  aria-label="Command"
                  value={draftCommand}
                  disabled={busy}
                  autoCapitalize="off"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={draftEntry?.command ?? draftKind}
                  onChange={(e) => {
                    setDraftCommand(e.currentTarget.value);
                    setError(undefined);
                  }}
                />
                <Textarea
                  mono
                  aria-label="Arguments"
                  value={draftArgs}
                  disabled={busy}
                  autoCapitalize="off"
                  autoComplete="off"
                  spellCheck={false}
                  rows={3}
                  placeholder={draftKind === 'claude-code' ? '--chrome' : '--flag'}
                  onChange={(e) => {
                    setDraftArgs(e.currentTarget.value);
                    setError(undefined);
                  }}
                />
                <RowNote>One argument per line. Blank uses the defaults.</RowNote>
              </div>
            </Row>
          </Rows>
        )}
      </div>

      {confirming && (
        <ConfirmRestartModal
          isActive={isActive}
          sessionBoundaryChanged={confirming.sessionBoundaryChanged}
          saving={busy}
          onConfirm={handleConfirm}
          onCancel={() => setConfirming(null)}
        />
      )}
    </Dialog>
  );
}
