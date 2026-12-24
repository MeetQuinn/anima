import { useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { PageActionSlot } from './page-slot';

/** What the page offers as a whole, beside its title. */
export function PageAction({ children }: { children: ReactNode }) {
  const slot = useContext(PageActionSlot);
  if (slot === undefined) return <div>{children}</div>;
  return slot && createPortal(children, slot);
}
