import { Ellipsis, FileText, Folder, FolderOpen } from 'lucide-react';
import { useInfiniteQuery } from '@tanstack/react-query';

import { Pressable } from '@/components/ui/button';
import { Turn } from '@/components/ui/disclosure';
import { InlineError } from '@/components/ui/notice';
import { TreeGuide, TreeName, TreeRow, treeIndent, treeLine } from '@/components/ui/tree';
import type { KbTreeNode } from '@shared/kb';
import { kbFileKind } from '@shared/kb-file-types';
import { refetchIntervals } from '@/lib/query-keys';

import type { DocSource } from './doc-source';
import { KindIcon } from './KindIcon';
import { errorText } from '@/lib/error-text';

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
      <KindIcon kind={kbFileKind(node.name)} className="size-4 text-text-subtle" />
    ) : (
      <Icon
        className={`size-4 ${
          active ? 'text-accent' : isDir ? 'fill-border-soft/55 text-text-muted' : 'text-text-subtle'
        }`}
      />
    );
  return (
    <>
      <TreeRow
        depth={depth}
        name={text}
        icon={icon}
        open={isDir ? isOpen : undefined}
        onToggle={isDir ? () => onToggle(node.path) : undefined}
        touchArrow
        className={active ? 'bg-surface shadow-lift' : 'hover:bg-surface-hover'}
      >
        <TreeName
          data-tree-row
          data-path={node.path}
          data-type={node.type}
          data-target={target}
          // The name agents use for it, under the one it has here.
          title={node.title ? `${node.title}\n${node.path}` : node.path}
          onPointerEnter={() => target && onPoint?.(target)}
          onClick={() => {
            if (!target) return onToggle(node.path);
            if (isDir && !isOpen) onToggle(node.path);
            onOpen(target);
          }}
          className={
            active
              ? 'font-medium text-text'
              : node.other
                ? 'text-text-muted'
                : depth === 0
                  ? 'font-medium text-text'
                  : holdsOpen
                    ? 'text-text'
                    : 'text-text-muted group-hover/row:text-text'
          }
        >
          {date && <span className={`tabular-nums ${text ? 'mr-2 text-text-subtle' : ''}`}>{date}</span>}
          {text}
        </TreeName>
      </TreeRow>
      {isDir && isOpen && (
        <div className="relative">
          <TreeGuide depth={depth} />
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
      <div style={treeIndent(depth)} className="py-1.5">
        <InlineError>{errorText(query.error)}</InlineError>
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
  const quiet = `${treeLine} text-text-subtle hover:bg-surface-hover hover:text-text-muted`;
  return (
    <>
      {shown.map((node) => (
        <DocRow key={node.path} node={node} folder={folder} byDate={query.data.pages[0]?.byDate} depth={depth} tree={tree} />
      ))}
      {others.length > 0 && (
        <Pressable
          data-tree-row
          data-path={othersKey}
          data-type="dir"
          onClick={() => tree.onToggle(othersKey)}
          aria-expanded={othersOpen}
          style={treeIndent(depth)}
          className={quiet}
        >
          <span className="flex size-5 shrink-0 items-center justify-center">
            {othersOpen ? <Turn open /> : <Ellipsis className="size-3.5" />}
          </span>
          {query.hasNextPage ? 'Other files' : `${others.length} other ${others.length === 1 ? 'file' : 'files'}`}
        </Pressable>
      )}
      {othersOpen && (
        <div className="relative">
          <TreeGuide depth={depth} />
          {others.map((node) => (
            <DocRow key={node.path} node={node} depth={depth + 1} tree={tree} />
          ))}
        </div>
      )}
      {query.hasNextPage && (
        <Pressable
          onClick={() => void query.fetchNextPage()}
          disabled={query.isFetchingNextPage}
          style={treeIndent(depth)}
          className={quiet}
        >
          <span className="w-5 shrink-0" />
          {query.isFetchingNextPage ? 'Loading…' : 'Show more'}
        </Pressable>
      )}
    </>
  );
}
