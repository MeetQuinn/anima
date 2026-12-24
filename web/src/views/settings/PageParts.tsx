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
export function RowButton({ className = '', ...props }: React.ComponentProps<typeof Button>) {
  return <Button variant="outline" className={`h-11 rounded-md px-3 md:h-8 ${className}`} {...props} />;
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
      <dt className="col-span-2 font-sans text-[13px] leading-6 text-text-muted md:col-span-1 md:self-start md:leading-8">
        {label}
      </dt>
      <dd className="min-w-0 break-words font-serif text-[15px] leading-6 text-text md:leading-8">{children}</dd>
      {action && <dd className="flex items-center justify-end self-start">{action}</dd>}
    </div>
  );
}

/** A second line under a row's value. */
export function RowNote({ children }: { children: ReactNode }) {
  return <div className="font-sans text-[13px] leading-5 text-text-muted">{children}</div>;
}
