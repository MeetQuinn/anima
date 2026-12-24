import { ChevronRight, Ellipsis, FileText, Folder, FolderOpen } from 'lucide-react';
import { useInfiniteQuery } from '@tanstack/react-query';

import type { KbTreeNode } from '@shared/kb';
import { kbFileKind } from '@shared/kb-file-types';
import { refetchIntervals } from '@/lib/query-keys';

import type { DocSource } from './doc-source';
import { KindIcon } from './KindIcon';

// The list of documents beside the page. A row is a title, not a file name; a
// folder with a page of its own opens it. What is not a document waits in one
// quiet row at the end of its folder.

export function useDocDirectory(source: DocSource, path: string) {
  return useInfiniteQuery({
    queryKey: source.keys.folder(path),
    queryFn: ({ pageParam, signal }) => source.folder(path, pageParam || undefined, signal),
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor,
    refetchInterval: refetchIntervals.kbContent,
  });
}

/** The key under which a folder's other files are open. No real path has this form. */
const othersOf = (path: string) => `${path}//others`;

interface TreeProps {
  source: DocSource;
  expanded: Set<string>;
  selectedPath: string | null;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
  onPoint?: (path: string) => void;
}

/** A date at the start or the end of a name or title, with what sets it apart. */
const DATE = String.raw`\d{4}(?:[-_.]?\d{2}[-_.]?\d{2}|[-_.]\d{2})`;
const DATE_AROUND = new RegExp(`^${DATE}(?!\\d)[\\s:：,，·—–_-]*|[\\s:：,，·—–_(（-]*(?<!\\d)${DATE}[)）]?$`);
const capital = (text: string) =>
  text.charAt(0).toLocaleUpperCase() + text.slice(1);
/** A file or folder name as words, where nothing in it gives a title. */
export const words = (name: string) =>
  capital(
    name
      .replace(/\.(md|markdown)$/i, '')
      .replace(/(?<!\d)[-_]+|[-_]+(?!\d)/g, ' ')
      .replace(/\b(ai|api|qa|ui)\b/gi, (word) => word.toUpperCase()),
  );
/** A folder's page can have a long title; its name is the part before the dash or colon. */
const short = (title: string) => title.split(/\s+[—–]\s+|[:：]\s*/)[0]!;
export const folderLabel = (node: Pick<KbTreeNode, 'name' | 'title'>) =>
  capital(node.title ? short(node.title) : words(node.name));

/**
 * What a row says. The place in the list already says part of a title: a page
 * does not repeat its folder's name, and in a folder ordered by date the date
 * stands apart.
 */
export function rowLabel(node: KbTreeNode, folder?: string, byDate?: boolean): { text: string; date?: string } {
  if (node.other) return { text: node.name };
  const date = byDate ? node.date : undefined;
  const name = node.title ?? node.name.replace(/\.(md|markdown)$/i, '');
  const undated = date ? name.replace(DATE_AROUND, '') : name;
  let text = node.title ? undated : words(undated);
  if (node.type === 'dir') text = short(text);
  if (folder && text.toLocaleLowerCase().startsWith(folder.toLocaleLowerCase())) {
    const rest = text.slice(folder.length).replace(/^[\s:：·—–-]+/, '');
    if (rest && rest.length < text.length - folder.length) text = rest;
  }
  text = capital(text.trim());
  if (!date) return { text };
  const [year, month, day] = date.split('-').map(Number) as [number, number, number?];
  return {
    text,
    date: new Date(year, month - 1, day ?? 1).toLocaleDateString('en-US', {
      month: 'short',
      ...(day ? { day: 'numeric' } : {}),
      ...(day && year === new Date().getFullYear() ? {} : { year: 'numeric' }),
    }),
  };
}

const INDENT = 18;

function rowStyle(depth: number): React.CSSProperties {
  return { paddingLeft: `calc(${depth} * var(--doc-indent, ${INDENT}px) + 6px)` };
}

/** A hairline down from an open folder, along everything in it. */
function Guide({ depth }: { depth: number }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-y-0 w-px bg-border-soft/80"
      style={{ left: `calc(${depth} * var(--doc-indent, ${INDENT}px) + 15px)` }}
    />
  );
}

export function DocRow({
  node,
  folder,
  byDate,
  depth,
  tree,
}: {
  node: KbTreeNode;
  folder?: string;
  byDate?: boolean;
  depth: number;
  tree: TreeProps;
}) {
  const { expanded, selectedPath, onToggle, onOpen, onPoint } = tree;
  const isDir = node.type === 'dir';
  const target = isDir ? node.page : node.path;
  const isOpen = expanded.has(node.path);
  const active = target !== undefined && target === selectedPath;
  const { text, date } = rowLabel(node, folder, byDate);
  const holdsOpen = isDir && !!selectedPath?.startsWith(`${node.path}/`);
  const Icon = isDir ? (isOpen ? FolderOpen : Folder) : FileText;
  const icon =
    node.other && !isDir ? (
      <KindIcon kind={kbFileKind(node.name)} className="h-[15px] w-[15px] text-text-subtle" />
    ) : (
      <Icon
        strokeWidth={1.6}
        className={`h-[15px] w-[15px] ${
          active ? 'text-accent' : isDir ? 'fill-border-soft/55 text-text-muted' : 'text-text-subtle/80'
        }`}
      />
    );
  return (
    <>
      <div
        style={rowStyle(depth)}
        className={`group/row relative my-px flex min-h-[44px] items-center gap-1.5 rounded-md pr-2 font-sans text-[15px] md:min-h-0 md:h-[30px] md:text-[14px] ${
          active ? 'bg-surface shadow-[0_0_0_1px_var(--color-border-soft),0_1px_2px_rgb(60_45_20/0.06)]' : 'hover:bg-surface-hover/60'
        }`}
      >
        {isDir ? (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => onToggle(node.path)}
            aria-label={isOpen ? `Close ${text}` : `Open ${text}`}
            aria-expanded={isOpen}
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-text-subtle hover:bg-border-soft/60 hover:text-text"
          >
            <span className="[@media(hover:hover)]:group-hover/row:hidden">{icon}</span>
            <ChevronRight
              className={`hidden h-3.5 w-3.5 transition-transform duration-150 [@media(hover:hover)]:group-hover/row:block ${isOpen ? 'rotate-90' : ''}`}
            />
          </button>
        ) : (
          <span className="flex h-5 w-5 shrink-0 items-center justify-center">{icon}</span>
        )}
        <button
          type="button"
          data-tree-row
          data-path={node.path}
          data-type={node.type}
          data-target={target}
          title={node.title ?? node.name}
          onPointerEnter={() => target && onPoint?.(target)}
          onClick={() => {
            if (!target) return onToggle(node.path);
            if (isDir && !isOpen) onToggle(node.path);
            onOpen(target);
          }}
          className={`min-w-0 flex-1 truncate text-left leading-[44px] outline-none focus-visible:underline md:leading-[30px] ${
            active
              ? 'font-medium text-text'
              : node.other
                ? 'text-text-muted'
                : depth === 0
                  ? 'font-medium text-text'
                  : holdsOpen
                    ? 'text-text'
                    : 'text-text-muted group-hover/row:text-text'
          }`}
        >
          {date && <span className={`tabular-nums ${text ? 'mr-2 text-text-subtle' : ''}`}>{date}</span>}
          {text}
        </button>
        {isDir && (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => onToggle(node.path)}
            aria-label={isOpen ? `Close ${text}` : `Open ${text}`}
            className="-mr-2 hidden h-11 w-11 shrink-0 items-center justify-center text-text-subtle [@media(hover:none)]:flex"
          >
            <ChevronRight className={`h-4 w-4 transition-transform duration-150 ${isOpen ? 'rotate-90' : ''}`} />
          </button>
        )}
      </div>
      {isDir && isOpen && (
        <div className="relative">
          <Guide depth={depth} />
          <DocRows path={node.path} folder={text} depth={depth + 1} tree={tree} />
        </div>
      )}
    </>
  );
}

export function DocRows({
  path,
  folder,
  depth,
  tree,
}: {
  path: string;
  folder?: string;
  depth: number;
  tree: TreeProps;
}) {
  const query = useDocDirectory(tree.source, path);
  if (query.isPending) return null;
  if (query.error) {
    return (
      <div style={rowStyle(depth)} className="py-1.5 font-sans text-[12px] text-health-error">
        {query.error instanceof Error ? query.error.message : String(query.error)}
      </div>
    );
  }
  const entries = query.data.pages.flatMap((page) => page.entries);
  // Inside a folder that holds no documents, its files are what it is for.
  const documents = entries.filter((entry) => !entry.other);
  const others = documents.length > 0 || !path ? entries.filter((entry) => entry.other) : [];
  const shown = others.length > 0 ? documents : entries;
  const othersKey = othersOf(path);
  const othersOpen = tree.expanded.has(othersKey);
  const quiet =
    'flex min-h-[44px] w-full items-center gap-1.5 rounded-md pr-2 text-left font-sans text-[14px] text-text-subtle hover:bg-surface-hover/60 hover:text-text-muted md:min-h-0 md:h-[30px] md:text-[13px]';
  return (
    <>
      {shown.map((node) => (
        <DocRow key={node.path} node={node} folder={folder} byDate={query.data.pages[0]?.byDate} depth={depth} tree={tree} />
      ))}
      {others.length > 0 && (
        <button
          type="button"
          data-tree-row
          data-path={othersKey}
          data-type="dir"
          onClick={() => tree.onToggle(othersKey)}
          aria-expanded={othersOpen}
          style={rowStyle(depth)}
          className={quiet}
        >
          <span className="flex h-5 w-5 shrink-0 items-center justify-center">
            {othersOpen ? <ChevronRight className="h-3.5 w-3.5 rotate-90" /> : <Ellipsis className="h-3.5 w-3.5" />}
          </span>
          {query.hasNextPage ? 'Other files' : `${others.length} other ${others.length === 1 ? 'file' : 'files'}`}
        </button>
      )}
      {othersOpen && (
        <div className="relative">
          <Guide depth={depth} />
          {others.map((node) => (
            <DocRow key={node.path} node={node} depth={depth + 1} tree={tree} />
          ))}
        </div>
      )}
      {query.hasNextPage && (
        <button
          type="button"
          onClick={() => void query.fetchNextPage()}
          disabled={query.isFetchingNextPage}
          style={rowStyle(depth)}
          className={quiet}
        >
          <span className="w-5 shrink-0" />
          {query.isFetchingNextPage ? 'Loading…' : 'Show more'}
        </button>
      )}
    </>
  );
}
