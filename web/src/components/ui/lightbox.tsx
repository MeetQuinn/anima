import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ImageOff, X } from 'lucide-react';

import { useDialogFocus } from '@/hooks/useDialogFocus';
import { IconButton } from './button';

/**
 * A picture over the page, as large as it goes. Mounted while it is open. Escape, the X
 * and a click beside the picture close it, and focus goes back to what opened it.
 */
export function Lightbox({
  src,
  name,
  onClose,
  children,
}: {
  src: string;
  name: string;
  onClose: () => void;
  /** A line under the picture: what it is, where it came from. */
  children?: ReactNode;
}) {
  const { dialogRef, initialFocusRef } = useDialogFocus(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={name ? `Preview of ${name}` : 'Picture preview'}
      tabIndex={-1}
      onClick={(event) => {
        // The page this was opened from is still its parent, for React.
        event.stopPropagation();
        onClose();
      }}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black/80 p-4 md:p-6"
    >
      <IconButton
        ref={initialFocusRef}
        icon={X}
        label="Close preview"
        ground="spine"
        onClick={onClose}
        className="absolute right-3 top-3 z-10 bg-black/40 text-white"
      />
      {failed ? (
        <div className="flex flex-col items-center gap-2 type-ui text-white/80">
          <ImageOff className="size-6" aria-hidden="true" />
          Preview unavailable
        </div>
      ) : (
        <img
          src={src}
          alt={name}
          onError={() => setFailed(true)}
          onClick={(event) => event.stopPropagation()}
          className="min-h-0 max-w-full object-contain"
        />
      )}
      {children && (
        <div
          onClick={(event) => event.stopPropagation()}
          className="flex max-w-full shrink-0 flex-wrap items-center justify-center gap-x-3 type-ui text-white/80"
        >
          {children}
        </div>
      )}
    </div>,
    document.body,
  );
}
