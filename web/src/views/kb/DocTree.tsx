import { Ellipsis, Folder, FolderOpen } from 'lucide-react';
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

// The list beside the page: the folders and files as they are on disk, under
// their own names, so that a path anyone passes on can be followed here. Hidden
// ones wait in one quiet row at the end of their folder.

export function useDocDirectory(source: DocSource, path: string) {
  return useInfiniteQuery({
    queryKey: source.keys.folder(path),
    queryFn: ({ pageParam, signal }) => source.folder(path, pageParam || undefined, signal),
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor,
    refetchInterval: refetchIntervals.kbContent,
  });
}

/** The key under which a folder's hidden files are open. No real path has this form. */
export const hiddenOf = (path: string) => `${path}//hidden`;
const isHidden = (node: KbTreeNode) => node.name.startsWith('.');

interface TreeProps {
  source: DocSource;
  expanded: Set<string>;
  selectedPath: string | null;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
  /** Shows a folder's own page as the folder opens. Left out where that would hide the list. */
  onOpenFolder?: (page: string) => void;
  onPoint?: (path: string) => void;
}

export function DocRow({ node, depth, tree }: { node: KbTreeNode; depth: number; tree: TreeProps }) {
  const { expanded, selectedPath, onToggle, onOpen, onOpenFolder, onPoint } = tree;
  const isDir = node.type === 'dir';
  const isOpen = expanded.has(node.path);
  // Closed, a folder stands for the document that is open in it.
  const holdsOpen = isDir && !!selectedPath?.startsWith(`${node.path}/`);
  const active = isDir ? holdsOpen && !isOpen : node.path === selectedPath;
  const target = isDir ? node.page : node.path;
  const Icon = isOpen ? FolderOpen : Folder;
  const tint = active ? 'text-accent' : isDir ? 'fill-border-soft/55 text-text-muted' : 'text-text-subtle';
  return (
    <>
      <TreeRow
        depth={depth}
        name={node.name}
        icon={
          isDir ? <Icon className={`size-4 ${tint}`} /> : <KindIcon kind={kbFileKind(node.name)} className={`size-4 ${tint}`} />
        }
        open={isDir ? isOpen : undefined}
        onToggle={isDir ? () => onToggle(node.path) : undefined}
        touchArrow
        className={active ? 'bg-surface shadow-lift' : 'hover:bg-surface-hover'}
      >
        <TreeName
          data-tree-row
          data-path={node.path}
          data-type={node.type}
          title={node.title ? `${node.title}\n${node.path}` : node.path}
          onPointerEnter={() => target && onPoint?.(target)}
          onClick={() => {
            if (!isDir) return onOpen(node.path);
            onToggle(node.path);
            // Opened again around the document that is being read, it leaves that one there.
            if (node.page && !isOpen && !holdsOpen) onOpenFolder?.(node.page);
          }}
          className={
            active || (isDir && depth === 0)
              ? 'font-medium text-text'
              : holdsOpen
                ? 'text-text'
                : 'text-text-muted group-hover/row:text-text'
          }
        >
          {node.name}
        </TreeName>
      </TreeRow>
      {isDir && isOpen && (
        <div className="relative">
          <TreeGuide depth={depth} />
          <DocRows path={node.path} depth={depth + 1} tree={tree} />
        </div>
      )}
    </>
  );
}

export function DocRows({ path, depth, tree }: { path: string; depth: number; tree: TreeProps }) {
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
  const hidden = entries.filter(isHidden);
  const hiddenKey = hiddenOf(path);
  const hiddenOpen = tree.expanded.has(hiddenKey);
  const quiet = `${treeLine} text-text-subtle hover:bg-surface-hover hover:text-text-muted`;
  return (
    <>
      {entries.filter((node) => !isHidden(node)).map((node) => (
        <DocRow key={node.path} node={node} depth={depth} tree={tree} />
      ))}
      {hidden.length > 0 && (
        <Pressable
          data-tree-row
          data-path={hiddenKey}
          data-type="dir"
          onClick={() => tree.onToggle(hiddenKey)}
          aria-expanded={hiddenOpen}
          style={treeIndent(depth)}
          className={quiet}
        >
          <span className="flex size-5 shrink-0 items-center justify-center">
            {hiddenOpen ? <Turn open /> : <Ellipsis className="size-3.5" />}
          </span>
          {query.hasNextPage ? 'Hidden' : `${hidden.length} hidden`}
        </Pressable>
      )}
      {hiddenOpen && (
        <div className="relative">
          <TreeGuide depth={depth} />
          {hidden.map((node) => (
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
