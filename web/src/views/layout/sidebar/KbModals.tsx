import { useId, useRef, useState } from 'react';
import { addKb } from '@/api/kb';
import FolderDialog from '@/components/FolderDialog';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/field';
import { InlineError } from '@/components/ui/notice';
import { slugify, basename } from './utils';
import type { KbView } from '@shared/kb';
import { errorText } from '@/lib/error-text';

/** A knowledge base is a folder: picking one adds it, under the folder's name. */
export function AddKbModal({
  teamId,
  onClose,
  onAdded,
}: {
  // The team this KB is created under — the current working team in the sidebar.
  teamId: string;
  onClose: () => void;
  onAdded: (newId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add(path: string) {
    const label = basename(path);
    const id = slugify(label);
    setBusy(true);
    setError(null);
    try {
      await addKb({ id, label, path, teamId });
      onAdded(id);
      onClose();
    } catch (cause) {
      setError(errorText(cause, 'Couldn’t add the knowledge base.'));
      setBusy(false);
    }
  }

  return (
    <FolderDialog
      title="Add knowledge base"
      confirmLabel={busy ? 'Adding…' : 'Add'}
      busy={busy}
      error={error}
      onChoose={(path) => void add(path)}
      onClose={onClose}
    />
  );
}

export function RenameKbModal({
  kb,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  kb: KbView;
  busy: boolean;
  error: string | null;
  onConfirm: (newLabel: string) => void;
  onCancel: () => void;
}) {
  const [label, setLabel] = useState(kb.label);
  const next = label.trim();
  const nameRef = useRef<HTMLInputElement>(null);
  const form = useId();

  return (
    <Dialog
      title="Rename knowledge base"
      size="sm"
      busy={busy}
      initialFocus={nameRef}
      onClose={onCancel}
      footer={
        <>
          <Button variant="quiet" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" form={form} disabled={busy || !next || next === kb.label}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </>
      }
    >
      <form
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          if (next && next !== kb.label && !busy) onConfirm(next);
        }}
        className="space-y-3 pt-4"
      >
        <Input
          ref={nameRef}
          aria-label="Name"
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          onFocus={(event) => event.target.select()}
          disabled={busy}
          autoComplete="off"
        />
        {error && <InlineError>{error}</InlineError>}
      </form>
    </Dialog>
  );
}

export function ConfirmDeleteModal({
  kb,
  busy,
  onConfirm,
  onCancel,
}: {
  kb: KbView;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <ConfirmDialog
      open
      title={`Remove ${kb.label}?`}
      description="It leaves the sidebar. The folder and its files stay on disk."
      busy={busy}
      confirmLabel="Remove"
      busyLabel="Removing…"
      confirmVariant="destructive"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
