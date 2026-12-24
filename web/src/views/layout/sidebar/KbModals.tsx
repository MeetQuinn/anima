import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { addKb } from '@/api/kb';
import ConfirmModal from '@/components/ConfirmModal';
import { DialogShell } from '@/components/DialogShell';
import FolderDialog from '@/components/FolderDialog';
import { Button } from '@/components/ui/button';
import { InlineError, fieldClass } from '@/views/agents/profile/Connection';
import { slugify, basename } from './utils';
import type { KbView } from '@shared/kb';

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
      setError(cause instanceof Error ? cause.message : 'Could not add knowledge base');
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
    <DialogShell
      title="Rename knowledge base"
      size="sm"
      busy={busy}
      initialFocus={nameRef}
      onClose={onCancel}
      footer={
        <>
          <Button variant="outline" disabled={busy} onClick={onCancel} className="px-4 md:h-9">
            Cancel
          </Button>
          <Button type="submit" form={form} disabled={busy || !next || next === kb.label} className="px-4 md:h-9">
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
        <input
          ref={nameRef}
          aria-label="Name"
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          onFocus={(event) => event.target.select()}
          disabled={busy}
          autoComplete="off"
          className={fieldClass}
        />
        {error && <InlineError>{error}</InlineError>}
      </form>
    </DialogShell>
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
    <ConfirmModal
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

/** What the ⋯ on a knowledge base opens: the same floating card as the team menu. */
export function KebabDropdown({
  anchorRect,
  onRename,
  onDelete,
  onClose,
}: {
  anchorRect: DOMRect;
  onRename: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const close = () => onClose();
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const item =
    'flex w-full items-center rounded-lg px-3 py-2 text-left font-sans text-[13.5px] font-medium leading-tight transition-colors hover:bg-white/[0.07] focus-visible:bg-white/[0.07] focus-visible:outline-none';
  return createPortal(
    <div
      className="fixed z-40 min-w-[136px] rounded-xl border border-spine-border bg-spine-elevated p-1.5 shadow-deep animate-in fade-in slide-in-from-top-1 duration-150"
      style={{
        top: anchorRect.bottom + 4,
        right: window.innerWidth - anchorRect.right,
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button type="button" onClick={onRename} className={`${item} text-text-on-spine`}>
        Rename
      </button>
      <button type="button" onClick={onDelete} className={`${item} text-health-error-on-spine`}>
        Remove
      </button>
    </div>,
    document.body,
  );
}
