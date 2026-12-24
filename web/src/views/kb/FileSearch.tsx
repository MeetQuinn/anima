import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';

import type { KbSearchResult, KbTreeNode } from '@shared/kb';

import { TreeRow } from './FileTree';

/** The search row pinned above a file tree. */
export function FileSearchField({
  value,
  onChange,
  inputRef,
}: {
  value: string;
  onChange: (value: string) => void;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  return (
    <div className="flex min-h-[44px] shrink-0 items-center border-b border-border-soft px-4">
      <label className="flex w-full items-center gap-2">
        <Search className="h-3 w-3 shrink-0 text-text-subtle" aria-hidden />
        <input
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && onChange('')}
          placeholder="Search file names…"
          aria-label="Search file names"
          className="min-w-0 flex-1 bg-transparent font-sans text-[16px] text-text outline-none placeholder:text-text-subtle md:text-[12px]"
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Clear search"
            title="Clear search"
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-text-subtle hover:text-text-muted"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </label>
    </div>
  );
}

/** Flat matches → the folders they are in, with a run of only-child folders on one row. */
export function searchResultTree(matches: KbTreeNode[]): KbTreeNode[] {
  const roots: KbTreeNode[] = [];
  const childrenByDir = new Map<string, KbTreeNode[]>([['', roots]]);
  for (const match of matches) {
    const segments = match.path.split('/');
    let parentPath = '';
    for (const name of segments.slice(0, -1)) {
      const path = parentPath ? `${parentPath}/${name}` : name;
      if (!childrenByDir.has(path)) {
        const children: KbTreeNode[] = [];
        childrenByDir.get(parentPath)!.push({ name, path, type: 'dir', children });
        childrenByDir.set(path, children);
      }
      parentPath = path;
    }
    childrenByDir.get(parentPath)!.push(match);
  }
  const arrange = (nodes: KbTreeNode[]): KbTreeNode[] =>
    nodes
      .map((node) => {
        let dir = node;
        while (dir.children?.length === 1 && dir.children[0]!.type === 'dir') {
          const only = dir.children[0]!;
          dir = { ...only, name: `${dir.name}/${only.name}` };
        }
        return dir.children ? { ...dir, children: arrange(dir.children) } : dir;
      })
      .sort((a, b) =>
        a.type !== b.type
          ? a.type === 'dir' ? -1 : 1
          : a.name.toLocaleLowerCase().localeCompare(b.name.toLocaleLowerCase()),
      );
  return arrange(roots);
}

/** What replaces the tree while there is something in the search row. */
export function FileSearchResults({
  query,
  queryKey,
  search,
  arrangeRoot = (nodes) => nodes,
  selectedPath,
  now,
  onSelectFile,
}: {
  query: string;
  queryKey: (query: string) => readonly unknown[];
  search: (query: string, signal: AbortSignal) => Promise<Pick<KbSearchResult, 'matches' | 'truncated'>>;
  // The page's own order for the top level, when it has one.
  arrangeRoot?: (nodes: KbTreeNode[]) => KbTreeNode[];
  selectedPath: string | null;
  now: Date;
  onSelectFile: (path: string) => void;
}) {
  const [settled, setSettled] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(query), 180);
    return () => window.clearTimeout(timer);
  }, [query]);

  const { data, error } = useQuery({
    queryKey: queryKey(settled),
    queryFn: ({ signal }) => search(settled, signal),
    enabled: !!settled,
  });
  const tree = useMemo(() => searchResultTree(data?.matches ?? []), [data?.matches]);

  if (settled === query && error) {
    return (
      <div className="px-4 py-3 font-sans text-[12px] text-health-error">
        {error instanceof Error ? error.message : String(error)}
      </div>
    );
  }
  if (settled !== query || !data) {
    return <div className="px-4 py-3 font-sans text-[12px] text-text-subtle">Searching…</div>;
  }
  return (
    <>
      {arrangeRoot(tree).map((node) => (
        <TreeRow
          key={node.path}
          node={node}
          depth={0}
          expanded={NONE_EXPANDED}
          selectedPath={selectedPath}
          filterQuery={settled}
          now={now}
          onToggleDir={noToggle}
          onSelectFile={onSelectFile}
        />
      ))}
      {tree.length === 0 && (
        <div className="px-4 py-3 font-sans text-[12px] text-text-subtle">
          No files match "{settled}"
        </div>
      )}
      {data.truncated && (
        <div className="px-4 py-3 font-sans text-[11px] text-text-subtle">
          Showing partial results. Some matches may be missing.
        </div>
      )}
    </>
  );
}

// Every folder in the results is open and stays open.
const NONE_EXPANDED = new Set<string>();
const noToggle = () => {};
