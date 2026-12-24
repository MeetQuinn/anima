import { createContext, useContext, type ReactNode } from 'react';
import { Check } from 'lucide-react';

import { cn } from '@/lib/utils';
import { BackButton, Button } from './button';

/** `open` is a step of a job the user does elsewhere: always readable, never ticked off here. */
export type StepState = 'done' | 'active' | 'upcoming' | 'open';

/** One numbered step, tied to the next by a line. */
export function Step({
  n,
  state,
  title,
  last = false,
  children,
}: {
  n: number;
  state: StepState;
  title: string;
  last?: boolean;
  children?: ReactNode;
}) {
  return (
    <li
      aria-current={state === 'active' ? 'step' : undefined}
      className={`relative grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3.5 ${last ? '' : 'pb-6'}`}
    >
      {!last && (
        <span
          aria-hidden="true"
          className={`absolute bottom-0 left-[0.75rem] top-7 w-px -translate-x-1/2 ${state === 'done' ? 'bg-health-ok/40' : 'bg-border-soft'}`}
        />
      )}
      <span
        aria-hidden="true"
        className={[
          'relative mt-px flex size-6 items-center justify-center rounded-full border type-meta font-semibold',
          state === 'done'
            ? 'border-health-ok bg-health-ok-soft text-health-ok'
            : state === 'upcoming'
              ? 'border-border-soft bg-surface text-text-subtle'
              : 'border-text bg-surface text-text',
        ].join(' ')}
      >
        {state === 'done' ? <Check className="size-3.5" /> : n}
      </span>
      <div className="min-w-0 space-y-2">
        <h4
          className={`type-name font-semibold ${state === 'upcoming' ? 'text-text-subtle' : 'text-text'}`}
        >
          <span className="sr-only">Step {n}{state === 'done' ? ', done' : ''}: </span>
          {title}
        </h4>
        {children}
      </div>
    </li>
  );
}

/** True where steps are the page itself, not a dialog over one. */
export const OwnPage = createContext(false);

export interface StepAction {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}

/**
 * What a step ends with, in the three weights of `Button`.
 * On a page of its own they fill the column, one under the other. In a dialog they sit
 * at the bottom right, where every dialog has them, and the way back is on the left; on
 * a phone a dialog is a page too, and they stack.
 * On a page the way back is above the step (`PageBack`).
 */
export function StepActions({
  back,
  skip,
  other,
  children,
}: {
  back?: StepAction;
  /** Goes on without it. */
  skip?: StepAction;
  /** Another way that also gets there. */
  other?: StepAction;
  /** The one that moves on. */
  children?: ReactNode;
}) {
  const own = useContext(OwnPage);
  const second = other && (
    <Button variant="outline" disabled={other.disabled} onClick={other.onClick}>
      {other.label}
    </Button>
  );
  const leave = (action: StepAction, className?: string) => (
    <Button variant="quiet" disabled={action.disabled} onClick={action.onClick} className={className}>
      {action.label}
    </Button>
  );
  if (own)
    return children || second || skip ? (
      <div className="mt-7 grid gap-2.5 [&>*]:h-11 md:[&>*]:h-11 [&>*]:w-full">
        {children}
        {second}
        {skip && leave(skip)}
      </div>
    ) : null;
  return (
    <div className="-mx-5 -mb-6 mt-6 flex flex-col-reverse gap-2 border-t border-border-soft px-5 py-3.5 md:-mx-7 md:-mb-7 md:flex-row md:items-center md:justify-end md:px-7">
      {back && leave(back, 'md:-ml-4 md:mr-auto')}
      {skip && leave(skip, cn(!children && !second && 'md:-mr-4'))}
      {second}
      {children}
    </div>
  );
}

/** Two buttons that belong to a step, side by side; on a phone each fills the line. */
export function ButtonRow({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('flex flex-col gap-2 sm:flex-row sm:items-center', className)}>{children}</div>;
}

/** A step on a page of its own opens at the page's scale: its mark, then the headline under it. */
export function PageHeading({ mark, title, children }: { mark: ReactNode; title: string; children?: ReactNode }) {
  return (
    <header className="pb-2">
      <span className="flex size-14 items-center">{mark}</span>
      <h1 className="mt-5 text-balance type-page text-text">{title}</h1>
      {children && <div className="mt-2.5 type-body text-text-muted">{children}</div>}
    </header>
  );
}

/** Back, over a page's mark: it stays there from step to step and moves nothing under it. */
export function PageBack({ disabled, onClick }: Omit<StepAction, 'label'>) {
  return (
    <BackButton disabled={disabled} onClick={onClick} className="absolute bottom-full left-0 mb-3" />
  );
}
