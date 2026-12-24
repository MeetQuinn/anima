import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

const tones = {
  neutral: 'bg-surface-raised text-text-muted ring-border-soft',
  ok: 'bg-health-ok-soft text-health-ok ring-health-ok/20',
  warn: 'bg-health-warn-soft text-health-warn-ink ring-health-warn/30',
  error: 'bg-health-error-soft text-health-error ring-health-error/20',
};

/** One or two words on what something is or how it stands. It can't be pressed. */
export function Tag({ tone = 'neutral', className, children }: { tone?: keyof typeof tones; className?: string; children: ReactNode }) {
  return (
    <span className={cn('inline-flex h-5 shrink-0 items-center rounded-sm px-1.5 type-label ring-1 ring-inset', tones[tone], className)}>
      {children}
    </span>
  );
}
