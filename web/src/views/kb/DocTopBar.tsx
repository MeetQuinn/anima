import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

import type { AgentHomeFile } from '@shared/kb';
import { IconButton, Pressable } from '@/components/ui/button';
import { dateTimeFull, formatRelativeShort } from '@/lib/format';

import { nameOf } from './DocLists';

/** Where the open document is, when it was last written, and what can be done with it. */
export function DocTopBar({
  file,
  now,
  onBack,
  onOpen,
  children,
}: {
  file: AgentHomeFile | undefined;
  now: Date;
  onBack: () => void;
  onOpen: (path: string) => void;
  children?: ReactNode;
}) {
  const trail = file?.trail ?? [];
  return (
    <div className="flex h-14 shrink-0 items-center gap-1 pl-1 pr-3 type-body text-text-muted md:h-12 md:pl-5">
      <IconButton icon={ChevronLeft} label="Back to all documents" onClick={onBack} className="md:hidden" />
      <nav aria-label="Where this document is" className="flex min-w-0 flex-1 items-center">
        {trail.map((node) => (
          <span key={node.path} className="hidden min-w-0 items-center md:flex">
            {node.page ? (
              <Pressable
                onClick={() => onOpen(node.page!)}
                className="min-w-0 max-w-60 truncate rounded-md px-1.5 py-1 transition-colors hover:bg-surface-hover hover:text-text"
              >
                {nameOf(node)}
              </Pressable>
            ) : (
              <span className="min-w-0 max-w-60 truncate px-1.5 py-1 text-text-subtle">{nameOf(node)}</span>
            )}
            <ChevronRight className="size-3.5 shrink-0 text-text-subtle" />
          </span>
        ))}
        {file && (
          <span title={file.path} className="min-w-0 truncate px-1.5 py-1 font-medium text-text md:font-normal">{nameOf(file)}</span>
        )}
      </nav>
      {file?.mtime && (
        <span title={dateTimeFull(file.mtime)} className="hidden shrink-0 px-2 type-ui text-text-subtle md:block">
          Edited {formatRelativeShort(file.mtime, now)}
        </span>
      )}
      {children}
    </div>
  );
}
