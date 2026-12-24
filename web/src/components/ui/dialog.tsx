import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

import { useDialogFocus } from '@/hooks/useDialogFocus';
import { Button, IconButton } from './button';
import { InlineError } from './notice';

/** Escape closes the dialog on top, and waits while it is busy. */
function useEscape(open: boolean, busy: boolean, isTopmostDialog: () => boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      // A list, a field or a dialog above that Escape already closed keeps this one open.
      if (event.key !== 'Escape' || event.defaultPrevented || busy || !isTopmostDialog()) return;
      event.preventDefault();
      onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onClose, isTopmostDialog]);
}

/** The shade behind a dialog. A click on it closes, unless it is where a text selection ended. */
function Backdrop({
  className,
  busy,
  onClose,
  children,
}: {
  className: string;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const pressedInside = useRef(false);
  return createPortal(
    <div
      role="presentation"
      className={`scrim fixed inset-0 flex justify-center ${className}`}
      onMouseDown={(event) => {
        pressedInside.current = event.target !== event.currentTarget;
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !pressedInside.current && !busy) onClose();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

const widths = {
  sm: 'md:max-w-112',
  md: 'md:max-w-136',
  lg: 'md:max-w-168',
};

/**
 * The panel every dialog opens in: a full sheet on a phone, a centred sheet of the same
 * paper above. It owns focus and dismissal (Escape, the X and the backdrop), and all
 * three wait while `busy`.
 */
export function Dialog({
  title,
  hideTitle = false,
  size = 'md',
  busy = false,
  closeLabel = 'Close',
  initialFocus,
  onClose,
  footer,
  children,
}: {
  /** Names the dialog. */
  title: string;
  /** The body opens with its own DialogHeader; the title is only announced. */
  hideTitle?: boolean;
  size?: keyof typeof widths;
  busy?: boolean;
  closeLabel?: string;
  /** The field a form opens on. Without one, focus rests on the panel. */
  initialFocus?: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** Its buttons, at the bottom right. They stay in place under a body that scrolls. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { dialogRef, titleId, isTopmostDialog } = useDialogFocus(true, initialFocus);
  useEscape(true, busy, isTopmostDialog, onClose);

  return (
    <Backdrop className="z-50 items-stretch md:items-center md:p-4" busy={busy} onClose={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`dialog-panel relative flex h-full w-full flex-col overflow-hidden bg-surface md:h-auto md:max-h-[88dvh] md:rounded-lg ${widths[size]}`}
      >
        <div className="flex shrink-0 justify-end px-2 pt-2 md:absolute md:right-4 md:top-4 md:z-20 md:p-0">
          <IconButton icon={X} label={closeLabel} disabled={busy} onClick={onClose} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6 pt-1 md:px-7 md:pb-7 md:pt-6">
          {hideTitle ? (
            <h2 id={titleId} className="sr-only">
              {title}
            </h2>
          ) : (
            <DialogHeader>
              <h2 id={titleId} className="type-title text-text">
                {title}
              </h2>
            </DialogHeader>
          )}
          {children}
        </div>
        {footer && (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border-soft px-5 py-3.5 md:px-7">
            {footer}
          </div>
        )}
      </div>
    </Backdrop>
  );
}

/** Opens a dialog's body and stays put, clear of the X, while the rest scrolls under it. */
export function DialogHeader({ children }: { children: ReactNode }) {
  return (
    <header className="md:sticky md:-top-6 md:z-10 md:-mx-7 md:-mt-6 md:bg-surface md:px-7 md:pb-1 md:pr-16 md:pt-6 md:after:pointer-events-none md:after:absolute md:after:inset-x-0 md:after:top-full md:after:h-4 md:after:bg-linear-to-b md:after:from-surface md:after:to-transparent">
      {children}
    </header>
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  /** The question: "Remove Kai?" */
  title: string;
  /** What happens then, and what stays. */
  description: ReactNode;
  busy?: boolean;
  error?: string | null;
  /** The verb of the question: "Remove". */
  confirmLabel?: string;
  busyLabel?: string;
  /** The safe answer, where "Cancel" would not say what stays. */
  cancelLabel?: string;
  /**
   * Red is for what can't be undone; everything else confirms in ink. `quiet` is for what
   * we advise against ("Skip anyway"): the safe answer is then the one in ink, at the end.
   */
  confirmVariant?: 'destructive' | 'default' | 'quiet';
  /** Something to read, with nothing to decide: one button, no Cancel. */
  hideCancel?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Asks before something happens. It can open over another dialog, and focus starts on the safe answer. */
export function ConfirmDialog({
  open,
  title,
  description,
  busy = false,
  error,
  confirmLabel = 'Confirm',
  busyLabel = 'Saving…',
  cancelLabel = 'Cancel',
  confirmVariant = 'default',
  hideCancel = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const { dialogRef, initialFocusRef, titleId, descriptionId, isTopmostDialog } = useDialogFocus(open);
  useEscape(open, busy, isTopmostDialog, onCancel);

  if (!open) return null;

  const advised = confirmVariant !== 'quiet';
  const confirm = (
    <Button
      key="confirm"
      ref={hideCancel ? initialFocusRef : undefined}
      variant={confirmVariant}
      disabled={busy}
      onClick={onConfirm}
    >
      {busy ? busyLabel : confirmLabel}
    </Button>
  );
  const cancel = !hideCancel && (
    <Button
      key="cancel"
      ref={initialFocusRef}
      variant={advised ? 'quiet' : 'default'}
      disabled={busy}
      onClick={onCancel}
    >
      {cancelLabel}
    </Button>
  );

  return (
    <Backdrop className="z-60 items-center p-4" busy={busy} onClose={onCancel}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="dialog-panel w-full max-w-md rounded-lg bg-surface p-6"
      >
        <h2 id={titleId} className="type-title text-text">
          {title}
        </h2>
        <div id={descriptionId} className="mt-1.5 type-body text-text-muted">
          {description}
        </div>
        {error && <InlineError className="mt-2.5">{error}</InlineError>}
        <div className="mt-6 flex justify-end gap-2">{advised ? [cancel, confirm] : [confirm, cancel]}</div>
      </div>
    </Backdrop>
  );
}
