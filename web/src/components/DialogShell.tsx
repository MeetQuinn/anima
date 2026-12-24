import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useDialogFocus } from '@/hooks/useDialogFocus';

const widths = {
  sm: 'md:max-w-[28rem]',
  md: 'md:max-w-[34rem]',
  lg: 'md:max-w-[42rem]',
};

/**
 * The panel every dialog on the agent page opens in: a full sheet on a phone, a
 * centred sheet of the same paper above. It owns focus and dismissal (Escape, the
 * X and the backdrop), and all three wait while `busy`.
 */
export function DialogShell({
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
  /** Stays in place under a body that scrolls. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { dialogRef, titleId, isTopmostDialog } = useDialogFocus(true, initialFocus);
  // Letting go of a text selection on the backdrop is not a click on it.
  const pressedInside = useRef(false);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      // A list, a field or a dialog above that Escape already closed keeps this one open.
      if (event.key !== 'Escape' || event.defaultPrevented || busy || !isTopmostDialog()) return;
      event.preventDefault();
      onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose, isTopmostDialog]);

  return createPortal(
    <div
      className="scrim fixed inset-0 z-50 flex items-stretch justify-center md:items-center md:p-4"
      onMouseDown={(event) => {
        pressedInside.current = event.target !== event.currentTarget;
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !pressedInside.current && !busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`dialog-panel relative flex h-full w-full flex-col overflow-hidden bg-surface outline-none md:h-auto md:max-h-[88dvh] md:rounded-xl ${widths[size]}`}
      >
        <div className="flex shrink-0 justify-end px-2 pt-2 md:absolute md:right-4 md:top-4 md:z-20 md:p-0">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label={closeLabel}
            className="flex size-11 items-center justify-center rounded-md text-text-muted outline-none transition-colors hover:bg-surface-elevated hover:text-text focus-visible:outline focus-visible:outline-accent disabled:opacity-40 md:size-8"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-6 pt-1 md:px-7 md:pb-7 md:pt-6">
          {hideTitle ? (
            <h2 id={titleId} className="sr-only">
              {title}
            </h2>
          ) : (
            <DialogHeader>
              <h2 id={titleId} className="font-serif text-[20px] font-semibold leading-8 text-text">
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
    </div>,
    document.body,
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
