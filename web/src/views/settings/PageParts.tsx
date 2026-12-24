import { useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/button';
import { PageActionSlot } from './page-slot';

/** What the page offers as a whole, beside its title. */
export function PageAction({ children }: { children: ReactNode }) {
  const slot = useContext(PageActionSlot);
  if (slot === undefined) return <div>{children}</div>;
  return slot && createPortal(children, slot);
}

/** The button at the end of a row. */
export function RowButton(props: React.ComponentProps<typeof Button>) {
  return <Button variant="outline" size="row" {...props} />;
}

/** One fact: what it is, what it says, and what can be done about it. */
export function SettingRow({
  label,
  action,
  children,
}: {
  label: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 py-3 md:grid-cols-[7rem_minmax(0,1fr)_auto]">
      <dt className="col-span-2 type-ui text-text-muted md:col-span-1 md:self-start">
        {label}
      </dt>
      <dd className="min-w-0 break-words type-name text-text">{children}</dd>
      {action && <dd className="flex items-center justify-end self-start">{action}</dd>}
    </div>
  );
}

/** A second line under a row's value. */
export function RowNote({ children }: { children: ReactNode }) {
  return <div className="type-ui text-text-muted">{children}</div>;
}
