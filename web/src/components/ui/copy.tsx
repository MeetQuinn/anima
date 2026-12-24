import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { Check, Copy } from 'lucide-react';

import { copyTextToClipboard } from '@/lib/clipboard';
import { Button } from './button';

const SAID_FOR_MS = 2_500;

/** Copies `text`, and knows how that went until the text is another one. */
export function useCopy(text: string) {
  const [result, setResult] = useState<{ text: string; ok: boolean }>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    clearTimeout(timer.current);
    setResult(undefined);
    try {
      await copyTextToClipboard(text);
      setResult({ text, ok: true });
      timer.current = setTimeout(() => setResult(undefined), SAID_FOR_MS);
    } catch {
      setResult({ text, ok: false });
    }
  }
  const current = result?.text === text ? result : undefined;
  return { copy, copied: current?.ok === true, failed: current?.ok === false };
}

/** Copies, and says "Copied" in its own place. What to do when it can't is the page's to say (`copy.failed`). */
export function CopyButton({
  copy,
  children = 'Copy',
  variant = 'outline',
  ...props
}: { copy: ReturnType<typeof useCopy> } & Omit<ComponentProps<typeof Button>, 'onClick'>) {
  return (
    <Button variant={variant} onClick={() => void copy.copy()} {...props}>
      {copy.copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      {copy.copied ? 'Copied' : children}
    </Button>
  );
}
