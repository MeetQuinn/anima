import type { ComponentProps } from 'react';

import { cn } from '@/lib/utils';

const look = 'underline underline-offset-2 transition-colors';
const tones = {
  /** Beside a page's own text. */
  quiet: 'decoration-text-subtle/40 hover:text-text hover:decoration-text-muted',
  /** In what someone wrote, and where the link is what the sentence is about. */
  accent: 'text-accent decoration-accent/40 hover:decoration-accent',
};

export function linkVariants({ tone = 'quiet', className }: { tone?: keyof typeof tones; className?: string } = {}) {
  return cn(look, tones[tone], className);
}

/** Opens another page. Underlined, so it is never taken for a button; elsewhere opens a tab. */
export function TextLink({ tone, className, ...props }: ComponentProps<'a'> & { tone?: keyof typeof tones }) {
  const elsewhere = /^https?:/.test(props.href ?? '') ? { target: '_blank', rel: 'noreferrer' } : {};
  return <a className={linkVariants({ tone, className })} {...elsewhere} {...props} />;
}
