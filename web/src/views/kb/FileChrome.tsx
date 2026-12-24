import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Code2, Copy, Download, ExternalLink, Link2, List, MoreHorizontal } from 'lucide-react';
import { Button, IconButton, onHover } from '@/components/ui/button';
import { useCopy } from '@/components/ui/copy';
import { Menu, MenuItem, MenuLink, MenuNote, MenuSeparator } from '@/components/ui/menu';
import { copyTextToClipboard } from '@/lib/clipboard';
import { formatBytes } from '@/lib/format';
import { cn } from '@/lib/utils';
import { headingHref, replaceLocationHash } from './lib/markdown-toc';
import type { TocEntry } from './lib/markdown-toc';

/** Copies a block of text. It floats over the block until the pointer is there, or stands in a bar of its own. */
export function CopyButton({ text, variant = 'floating' }: { text: string; variant?: 'floating' | 'inline' }) {
  const { copy, copied } = useCopy(text);
  const label = copied ? 'Copied' : 'Copy';
  return (
    <Button
      variant="quiet"
      size="xs"
      onClick={() => void copy()}
      title={label}
      aria-label={label}
      className={variant === 'floating' ? cn('absolute right-2 top-2 bg-surface-sunken/80', onHover) : undefined}
    >
      <Copy aria-hidden="true" />
      {copied && 'Copied'}
    </Button>
  );
}

export function HeadingAnchor({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout>>(null);

  const handleCopy = useCallback(
    (event: React.MouseEvent) => {
      // Don't let the click bubble to the heading's own hash handler twice.
      event.stopPropagation();
      event.preventDefault();
      replaceLocationHash(id);
      copyTextToClipboard(headingHref(id))
        .then(() => {
          setCopied(true);
          if (timeoutRef.current) clearTimeout(timeoutRef.current);
          timeoutRef.current = setTimeout(() => setCopied(false), 1500);
        })
        .catch(() => {});
    },
    [id],
  );

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  // Touch devices have no hover to reveal the anchor and the left-gutter slot
  // sits off the text column at 375px: flow inline after the heading instead,
  // always visible (same [@media(hover:none)] convention as CopyButton).
  return (
    <a
      href={`#${id}`}
      onClick={handleCopy}
      aria-label={copied ? 'Link copied' : 'Copy link to this section'}
      title={copied ? 'Link copied' : 'Copy link to this section'}
      contentEditable={false}
      className="absolute right-full top-[0.1em] mr-1 inline-flex items-center px-1 text-text-subtle no-underline opacity-0 transition-opacity duration-100 hover:text-accent focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:static [@media(hover:none)]:ml-1 [@media(hover:none)]:mr-0 [@media(hover:none)]:px-1.5 [@media(hover:none)]:opacity-60"
    >
      <Link2 className="h-[0.7em] w-[0.7em]" aria-hidden="true" />
    </a>
  );
}

export function FileOverflowMenu({
  filePath,
  size,
  rawUrl,
  downloadUrl,
  onViewSource,
}: {
  filePath: string;
  size?: number;
  rawUrl: string;
  /** Null where there is no download, in an agent's home. */
  downloadUrl: string | null;
  onViewSource?: () => void;
}) {
  const { copy, copied } = useCopy(filePath);
  return (
    <Menu trigger={<IconButton icon={MoreHorizontal} label="More actions" />}>
      {onViewSource && (
        <MenuItem icon={Code2} onClick={onViewSource}>
          View source
        </MenuItem>
      )}
      <MenuItem icon={copied ? Check : Copy} keepOpen onClick={() => void copy()}>
        {copied ? 'Path copied' : 'Copy path'}
      </MenuItem>
      <MenuLink icon={ExternalLink} href={rawUrl} target="_blank" rel="noreferrer">
        Open raw
      </MenuLink>
      {downloadUrl && (
        <MenuLink icon={Download} href={downloadUrl} download>
          Download
        </MenuLink>
      )}
      {size !== undefined && (
        <>
          <MenuSeparator />
          <MenuNote>{formatBytes(size)}</MenuNote>
        </>
      )}
    </Menu>
  );
}

/** The document's headings, where the page is too narrow to list them beside it. */
export function TocButton({ entries }: { entries: TocEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <Menu trigger={<IconButton icon={List} label="Table of contents" />} className="max-h-120 w-72">
      {entries.map((entry) => (
        <MenuItem key={entry.line} onClick={() => goToHeading(entry.id)}>
          <span style={{ paddingLeft: `${(entry.depth - 1) * 0.75}rem` }}>{entry.text}</span>
        </MenuItem>
      ))}
    </Menu>
  );
}

function goToHeading(id: string) {
  replaceLocationHash(id);
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
}
