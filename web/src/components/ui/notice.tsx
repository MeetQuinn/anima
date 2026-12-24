import type { ComponentProps, ReactNode, Ref } from 'react';
import { AlertTriangle, Check, Loader2, X } from 'lucide-react';

import { cn } from '@/lib/utils';
import { Button, IconButton } from './button';

/** Something the user has to know before the rest makes sense. */
export function Notice({
  tone = 'error',
  title,
  children,
  ref,
  ...props
}: { tone?: 'error' | 'warn'; title?: string; children?: ReactNode; ref?: Ref<HTMLDivElement> } & Omit<
  ComponentProps<'div'>,
  'title'
>) {
  const error = tone === 'error';
  return (
    <div
      ref={ref}
      role="alert"
      className={`flex gap-3 rounded-md px-3.5 py-3 type-ui ${error ? 'bg-health-error-soft/50' : 'bg-health-warn-soft/70'}`}
      {...props}
    >
      <AlertTriangle
        className={`mt-0.5 size-4 shrink-0 ${error ? 'text-health-error' : 'text-health-warn-ink'}`}
        aria-hidden="true"
      />
      <div className="min-w-0 space-y-0.5">
        {title && <p className={`font-medium ${error ? 'text-health-error' : 'text-health-warn-ink'}`}>{title}</p>}
        {children && <div className="text-text-muted">{children}</div>}
      </div>
    </div>
  );
}

const strips = {
  accent: 'border-border-soft bg-accent-soft/40',
  warn: 'border-border-soft bg-health-warn-soft/60',
  error: 'border-health-error/30 bg-health-error-soft text-health-error',
};

/** Across the top of a page, about all of what is under it. */
export function Strip({
  tone,
  onDismiss,
  children,
}: {
  tone: keyof typeof strips;
  onDismiss?: () => void;
  children: ReactNode;
}) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn('flex shrink-0 items-start gap-3 border-b px-4 py-2.5 type-ui text-text md:px-10', strips[tone])}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {onDismiss && (
        // Taller than the line it stands on, which keeps its height.
        <IconButton icon={X} label="Dismiss" size="sm" onClick={onDismiss} className="-my-3 -mr-3 md:-my-1 md:-mr-1" />
      )}
    </div>
  );
}

/** A line of trouble under the control it belongs to. */
export function InlineError({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <p role="alert" className={cn('type-ui text-health-error', className)}>
      {children}
    </p>
  );
}

/** Something didn't come, and asking again may bring it. */
export function LoadError({
  onRetry,
  className,
  children,
}: {
  onRetry: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('flex items-center gap-3', className)}>
      <InlineError>{children}</InlineError>
      <Button variant="outline" size="row" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

/** It worked, where nothing else on the page shows that. */
export function Done({ className, children, ...props }: ComponentProps<'p'>) {
  return (
    <p role="status" className={cn('flex items-center gap-1.5 type-ui text-health-ok', className)} {...props}>
      <Check className="size-3.5 shrink-0" aria-hidden="true" />
      {children}
    </p>
  );
}

/** Said where a list or a pane has nothing in it. */
export function Empty({ className, children }: { className?: string; children: ReactNode }) {
  return <p className={cn('type-ui text-text-subtle', className)}>{children}</p>;
}

/** Something was started, and this is where it says how it goes: "Checking with Slack…". */
export function Working({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <p role="status" className={cn('flex items-center gap-1.5 type-ui text-text-muted', className)}>
      <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
      {children}
    </p>
  );
}

/** Something is on its way, and there is nothing to show until it comes. */
export function Loading({ label = 'Loading', className }: { label?: string; className?: string }) {
  return (
    <div role="status" className={cn('flex justify-center py-8', className)}>
      <Loader2 className="size-4 animate-spin text-text-subtle" aria-label={label} />
    </div>
  );
}
