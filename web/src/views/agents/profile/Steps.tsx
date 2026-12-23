import type { ReactNode } from 'react';
import { Check } from 'lucide-react';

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
          'relative mt-px flex size-6 items-center justify-center rounded-full border font-sans text-[11px] font-semibold',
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
          className={`font-serif text-[15px] font-semibold leading-6 ${state === 'upcoming' ? 'text-text-subtle' : 'text-text'}`}
        >
          <span className="sr-only">Step {n}{state === 'done' ? ', done' : ''}: </span>
          {title}
        </h4>
        {children}
      </div>
    </li>
  );
}
