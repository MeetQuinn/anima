import type { ReactNode, Ref } from 'react';

import { Pressable } from '@/components/ui/button';
import { Turn } from '@/components/ui/disclosure';

/** The quiet line a timeline folds things behind: an agent's steps, what was said before a question. */
export function FoldToggle({ open, onToggle, children, ref }: {
  open: boolean; onToggle: () => void; children: ReactNode; ref?: Ref<HTMLButtonElement>;
}) {
  // 32px to press; the negative margins keep it out of the dense timeline's rhythm.
  return (
    <Pressable
      ref={ref}
      onClick={onToggle}
      aria-expanded={open}
      className="type-label -mb-1.5 -ml-2 -mt-1 inline-flex items-center gap-1 rounded-md p-2 font-semibold text-text-subtle transition-colors hover:text-accent"
    >
      <Turn open={open} className="size-3 text-current" />
      {children}
    </Pressable>
  );
}
