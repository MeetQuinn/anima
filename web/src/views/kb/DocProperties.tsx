import { useState } from 'react';

import { Pressable } from '@/components/ui/button';
import { dedentBlock, stripQuotes } from '@shared/frontmatter';
import type { FrontmatterEntry } from '@shared/frontmatter';

const SHORT = 60;

function valueOf(entry: FrontmatterEntry): string {
  if (!entry.block) return (entry.value ?? '').trim();
  const lines = dedentBlock(entry.block).map((line) => line.trim()).filter(Boolean);
  return lines.every((line) => /^-\s+/.test(line))
    ? lines.map((line) => stripQuotes(line.replace(/^-\s+/, ''))).join(', ')
    : lines.join('\n');
}

const nameOf = (key: string) => {
  const words = key.replace(/[-_]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

function LongProperty({ name, value }: { name: string; value: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Pressable
      onClick={() => setOpen(!open)}
      aria-expanded={open}
      title={open ? undefined : 'Show all'}
      className="flex w-full items-baseline gap-2"
    >
      <span className="shrink-0 text-text-subtle">{name}</span>
      <span className={open ? 'whitespace-pre-wrap break-words' : 'min-w-0 truncate'}>{value}</span>
    </Pressable>
  );
}

/** What the document says about itself, on a quiet line under its title. */
export function DocProperties({ entries }: { entries: FrontmatterEntry[] }) {
  const shown = entries
    .filter((entry) => entry.key.toLowerCase() !== 'title')
    .map((entry) => ({ name: nameOf(entry.key), value: valueOf(entry) }))
    .filter((entry) => entry.value);
  if (shown.length === 0) return null;
  const short = shown.filter((entry) => entry.value.length <= SHORT && !entry.value.includes('\n'));
  const long = shown.filter((entry) => !short.includes(entry));
  return (
    <div className="mb-8 space-y-1 type-body text-text-muted">
      {short.length > 0 && (
        <div className="flex flex-wrap gap-x-6">
          {short.map((entry) => (
            <span key={entry.name} className="break-words">
              <span className="mr-2 text-text-subtle">{entry.name}</span>
              {entry.value}
            </span>
          ))}
        </div>
      )}
      {long.map((entry) => (
        <LongProperty key={entry.name} {...entry} />
      ))}
    </div>
  );
}
