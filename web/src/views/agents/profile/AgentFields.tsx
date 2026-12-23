import { useRef, useState } from 'react';
import { type ProviderAvailability, type ProviderCatalogEntry } from '@shared/provider-catalog';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import ConfirmModal from '@/components/ConfirmModal';
import { DialogShell } from '@/components/DialogShell';
import DirectoryPicker from '@/components/DirectoryPicker';
import { EditAffordance, ErrorHint, Field, SavedHint } from './Primitives';
import { ANIMA_MANAGED_PROVIDER_ENV_KEYS } from '@shared/agent-config';
import type { TeamConfig } from '@shared/server-settings';
import { effortOptionsForSelectedModel, preferredEffort } from '@/lib/provider-availability';
export const RESERVED_ENV_KEYS = new Set<string>(ANIMA_MANAGED_PROVIDER_ENV_KEYS);

// ── WorkspacePickerModal ──────────────────────────────────────────────────────

// Named by its visible title. Focus rests on the panel, not on a first control:
// the picker asks nothing, so nothing in it is a safe answer.
function WorkspacePickerModal({
  startPath,
  onChoose,
  onClose,
}: {
  startPath?: string;
  onChoose: (path: string) => void;
  onClose: () => void;
}) {
  return (
    <DialogShell title="Choose home folder" size="lg" onClose={onClose}>
      <div className="mt-4">
        <DirectoryPicker startPath={startPath} onChoose={onChoose} onCancel={onClose} confirmLabel="Choose" />
      </div>
    </DialogShell>
  );
}

// ── HomeRow ─────────────────────────────────────────────────────────────

// Home row — hover-reveal Change affordance.
// Clicking opens a modal folder-picker; the agent applies the saved home when idle.
export function HomeRow({ value, onCommit }: { value: string; onCommit: (next: string) => Promise<void> }) {
  const [showPicker, setShowPicker] = useState(false);
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [saved, setSaved] = useState(false);

  async function confirm() {
    if (!pendingPath || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await onCommit(pendingPath);
      setPendingPath(null);
      setSaved(true);
      setTimeout(() => setSaved(false), 4000);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function openPicker() {
    setSaved(false);
    setError(undefined);
    setShowPicker(true);
  }

  return (
    <>
      <Field label="Home">
        {pendingPath !== null ? (
          <div className="space-y-3">
            <div>
              <span className="block break-words font-mono text-[13px] text-text">{pendingPath}</span>
              <span className="font-sans text-[11px] tracking-wide text-text-muted">
                Applies when this agent is idle.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={busy} onClick={() => void confirm()} className="min-h-[44px]">
                {busy ? 'Saving…' : 'Save'}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setPendingPath(null)}
                className="min-h-[44px]"
              >
                Cancel
              </Button>
              {error && <ErrorHint message={error} />}
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <EditAffordance onEdit={openPicker}>
              {value ? (
                <span className="block break-words font-serif text-[15px] leading-6 text-text">{value}</span>
              ) : (
                <span className="font-serif text-[15px] italic leading-6 text-text-subtle">Not configured</span>
              )}
            </EditAffordance>
            {saved && <SavedHint />}
            {error && <ErrorHint message={error} />}
          </div>
        )}
      </Field>

      {showPicker && (
        <WorkspacePickerModal
          startPath={value || undefined}
          onChoose={(path) => {
            setShowPicker(false);
            setPendingPath(path);
          }}
          onClose={() => setShowPicker(false)}
        />
      )}
    </>
  );
}

// ── TeamRow ───────────────────────────────────────────────────────────────

// Team row — reassign an existing agent to another team (add-existing-agent-to-
// team). Label-only: the agent's home is never moved. Hidden until a second team
// exists (progressive disclosure), so a single-team install shows no team chrome.
export function TeamRow({
  teams,
  value,
  onCommit,
}: {
  teams: TeamConfig[];
  value: string;
  onCommit: (teamId: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [saved, setSaved] = useState(false);
  // Distinguishes "picked a team" (commit runs, keep the row until it resolves)
  // from "dismissed the menu" (close edit mode). Both fire onOpenChange(false),
  // and the `busy` state hasn't flushed yet when it does, so we track it in a ref.
  const committingRef = useRef(false);

  if (teams.length <= 1) return null;

  async function change(next: string) {
    if (!next || next === value) {
      setEditing(false);
      return;
    }
    if (busy) return;
    committingRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await onCommit(next);
      setSaved(true);
      setTimeout(() => setSaved(false), 4000);
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      // Stay in edit mode so the error is visible next to the control.
    } finally {
      setBusy(false);
      committingRef.current = false;
    }
  }

  const currentName = teams.find((t) => t.id === value)?.name ?? value;

  return (
    <Field label="Team">
      {editing ? (
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={value}
            defaultOpen
            onValueChange={(v) => v && void change(v)}
            onOpenChange={(open) => {
              if (!open && !committingRef.current) setEditing(false);
            }}
          >
            <SelectTrigger className="h-[44px] w-52 font-sans text-[13px] md:h-8" disabled={busy}>
              {currentName}
            </SelectTrigger>
            <SelectContent>
              {teams.map((t) => (
                <SelectItem key={t.id} value={t.id} className="font-sans text-[13px]">
                  {t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {error && <ErrorHint message={error} />}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <EditAffordance onEdit={() => setEditing(true)}>
            <span className="font-serif text-[15px] leading-6 text-text">{currentName}</span>
          </EditAffordance>
          {saved && <SavedHint />}
        </div>
      )}
    </Field>
  );
}

// ── ProviderInlineRow ─────────────────────────────────────────────────────────

// Provider row — single line `kind · model · effort` in the top block.
// Kind changes reset model/effort because provider sessions cannot cross engines.
export function defaultEffortForModel(
  provider: ProviderCatalogEntry,
  model: string | undefined,
  availability: ProviderAvailability[] | null | undefined,
): string {
  return preferredEffort(effortOptionsForSelectedModel(provider, model, availability));
}

// ── ProviderEnvRow ──────────────────────────────────────────────────────────

export interface EnvDraftRow {
  deleted?: boolean;
  id: string;
  key: string;
  originalKey?: string;
  value: string;
}

// ── ConfirmRestartModal ───────────────────────────────────────────────────────

// Confirms changes that require this agent provider to reload before they apply.
export function ConfirmRestartModal({
  isActive,
  sessionBoundaryChanged = false,
  saving,
  onConfirm,
  onCancel,
}: {
  isActive: boolean;
  sessionBoundaryChanged?: boolean;
  saving: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const sessionCopy = sessionBoundaryChanged
    ? ' It starts a fresh session. Memory and notes stay.'
    : '';
  return (
    <ConfirmModal
      open={true}
      title={isActive ? 'Save and apply when idle?' : 'Apply runtime changes?'}
      description={
        isActive
          ? `The agent is working. Changes apply once it finishes.${sessionCopy}`
          : `The agent reloads to apply them.${sessionCopy}`
      }
      busy={saving}
      confirmLabel="Save"
      busyLabel="Saving…"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

export function draftRowsFor(env?: Record<string, string>): EnvDraftRow[] {
  return Object.keys(env ?? {})
    .sort()
    .map((key) => ({
      id: `existing-${key}`,
      key,
      originalKey: key,
      value: '',
    }));
}

export function envPatchFromDraft(rows: EnvDraftRow[]): { patch: Record<string, string | null> } | { error: string } {
  const patch: Record<string, string | null> = {};
  const seen = new Set<string>();
  for (const row of rows) {
    const key = row.key.trim();
    const originalKey = row.originalKey;
    if (row.deleted) {
      if (originalKey) patch[originalKey] = null;
      continue;
    }
    if (!key && !row.value.trim() && !originalKey) continue;
    if (!key) return { error: 'Every variable needs a key.' };
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      return { error: `${key} is not a valid environment variable key.` };
    }
    if (RESERVED_ENV_KEYS.has(key)) {
      return { error: `${key} is managed by Anima and cannot be set here.` };
    }
    if (seen.has(key)) return { error: `${key} is listed more than once.` };
    seen.add(key);

    const value = row.value;
    if (originalKey && originalKey !== key) {
      if (!value) return { error: `Enter a value to rename ${originalKey}.` };
      patch[originalKey] = null;
      patch[key] = value;
      continue;
    }
    if (!originalKey && !value) return { error: `Enter a value for ${key}.` };
    if (value) patch[key] = value;
  }
  return { patch };
}
