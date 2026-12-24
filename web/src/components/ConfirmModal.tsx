import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { Button } from './ui/button';

export interface ConfirmModalProps {
  open: boolean;
  title: string;
  description: ReactNode;
  size?: 'default' | 'large';
  busy?: boolean;
  error?: string | null;
  confirmLabel?: string;
  busyLabel?: string;
  /** Red is for what can't be undone; everything else confirms in ink. */
  confirmVariant?: 'destructive' | 'default';
  /** Notice mode: a single acknowledge button, no Cancel (nothing to decide). */
  hideCancel?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Shared confirm overlay — fixed backdrop, Esc/click-outside to cancel,
 * title + description + optional error, Confirm/Cancel buttons.
 *
 * Default size is a compact modal (max-w-md) for per-agent actions.
 * Large size (max-w-xl) is for global decisions like service restart.
 */
export default function ConfirmModal({
  open,
  title,
  description,
  size = 'default',
  busy = false,
  error,
  confirmLabel = 'Confirm',
  busyLabel = 'Saving…',
  confirmVariant = 'default',
  hideCancel = false,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  const { dialogRef, initialFocusRef, titleId, descriptionId, isTopmostDialog } = useDialogFocus(open);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.defaultPrevented || busy || !isTopmostDialog()) return;
      // The dialog under this one hears the same key.
      e.preventDefault();
      onCancel();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel, isTopmostDialog]);

  if (!open) return null;

  const isLarge = size === 'large';

  return createPortal(
    <div
      className="scrim fixed inset-0 z-[60] flex items-center justify-center p-4"
      onClick={() => {
        if (!busy) onCancel();
      }}
      role="presentation"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className={`dialog-panel w-full rounded-xl bg-surface outline-none ${isLarge ? 'max-w-xl p-7' : 'max-w-md p-6'}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          id={titleId}
          className={`font-serif font-semibold leading-7 text-text ${isLarge ? 'text-[20px]' : 'text-[18px]'}`}
        >
          {title}
        </div>
        <div
          id={descriptionId}
          className={`mt-1.5 font-sans leading-relaxed text-text-muted ${isLarge ? 'text-[15px]' : 'text-[14px]'}`}
        >
          {description}
        </div>
        {error && (
          <div role="alert" className="mt-2.5 font-sans text-[13px] leading-5 text-health-error">{error}</div>
        )}
        <div className="mt-6 flex justify-end gap-2">
          {/* Focus contract: initial focus rests on the safe answer — Cancel
              normally; in notice mode the single acknowledge button IS it. */}
          {!hideCancel && (
            <Button
              ref={initialFocusRef}
              disabled={busy}
              onClick={onCancel}
              variant="outline"
              className="px-4 md:h-9"
            >
              Cancel
            </Button>
          )}
          <Button
            ref={hideCancel ? initialFocusRef : undefined}
            disabled={busy}
            onClick={onConfirm}
            variant={confirmVariant}
            className="px-4 md:h-9"
          >
            {busy ? busyLabel : confirmLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
