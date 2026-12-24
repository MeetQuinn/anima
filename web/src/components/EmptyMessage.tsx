import type { ReactNode } from 'react';

/** Said in the middle of a timeline that has nothing in it, in the upper third of it. */
export function EmptyMessage({ children }: { children: ReactNode }) {
  return (
    <div className="mt-20 text-center">
      <p className="type-ui text-text-subtle">{children}</p>
    </div>
  );
}
