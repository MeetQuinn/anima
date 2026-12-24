import {
  ChevronDown,
  ChevronRight,
  File as FileIcon,
  FileCode,
  FileJson,
  FileText,
  FileVideo,
  Folder,
  Image as ImageIcon,
  Globe,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { kbFileKind } from '@shared/kb-file-types';
import type { KbFileKind } from '@shared/kb-file-types';
import type { KbTreeNode } from '@shared/kb';
import { dateTimeFull, formatRelativeShort } from '@/lib/format';

// Ancestor dir paths of a file, so the tree opens to the deep-linked file.
export function ancestorsOf(filePath: string | null): Set<string> {
  const set = new Set<string>();
  if (!filePath) return set;
  const segs = filePath.split('/');
  let prefix = '';
  for (let i = 0; i < segs.length - 1; i += 1) {
    prefix = prefix ? `${prefix}/${segs[i]}` : segs[i];
    set.add(prefix);
  }
  return set;
}

function useIsTruncated<T extends HTMLElement>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [truncated, setTruncated] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setTruncated(el.scrollWidth > el.clientWidth);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, truncated];
}

function KindIcon({ kind, className }: { kind: KbFileKind; className: string }) {
  switch (kind) {
    case 'markdown':
    case 'text':
      return <FileText className={className} />;
    case 'json':
      return <FileJson className={className} />;
    case 'code':
      return <FileCode className={className} />;
    case 'image':
      return <ImageIcon className={className} />;
    case 'video':
      return <FileVideo className={className} />;
    case 'html':
      return <Globe className={className} />;
    case 'pdf':
      return <FileIcon className={className} />;
    default:
      return <FileIcon className={className} />;
  }
}

// A long name gives way in its middle, not at its end: agents and people put
// the date and the extension last, and that is what tells two names apart.
const NAME_TAIL = 14;

function TreeName({
  name,
  query,
  headRef,
}: {
  name: string;
  query: string;
  headRef: React.RefObject<HTMLSpanElement | null>;
}) {
  const cut = name.length > NAME_TAIL * 2 ? name.length - NAME_TAIL : name.length;
  const from = query ? name.toLowerCase().indexOf(query.toLowerCase()) : -1;
  const to = from < 0 ? -1 : from + query.length;
  // One part of the name, with its share of the match (a match can cross the cut).
  const part = (start: number, end: number) => {
    const markStart = Math.max(start, from);
    const markEnd = Math.min(end, to);
    if (from < 0 || markStart >= markEnd) return name.slice(start, end);
    return (
      <>
        {name.slice(start, markStart)}
        <mark className="rounded-sm bg-accent/20 text-text not-italic">
          {name.slice(markStart, markEnd)}
        </mark>
        {name.slice(markEnd, end)}
      </>
    );
  };
  return (
    <span className="flex min-w-0">
      <span ref={headRef} className="truncate">
        {part(0, cut)}
      </span>
      {cut < name.length && <span className="shrink-0">{part(cut, name.length)}</span>}
    </span>
  );
}

const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

// Desktop: a file changed in the last week says when; any other file says it
// while the row is pointed at. Phones have no pointer and show every time.
function ChangedAt({ mtime, now }: { mtime: string; now: Date }) {
  const label = formatRelativeShort(mtime, now);
  const recent = now.getTime() - new Date(mtime).getTime() < RECENT_MS;
  return (
    <span
      className={`ml-auto shrink-0 pl-2 text-[12px] font-normal tabular-nums text-text-subtle ${recent ? '' : 'md:hidden md:group-hover:inline md:group-focus-visible:inline'}`}
    >
      <span className="md:hidden">{label}</span>
      <span className="hidden md:inline" title={dateTimeFull(mtime)}>
        {label.replace(' ago', '')}
      </span>
    </span>
  );
}

export function TreeRow({
  node,
  depth,
  expanded,
  selectedPath,
  filterQuery,
  now,
  onToggleDir,
  onSelectFile,
  renderChildren,
}: {
  node: KbTreeNode;
  depth: number;
  expanded: Set<string>;
  selectedPath: string | null;
  // Set on search results: the match is marked, and folders stay open.
  filterQuery?: string;
  // Clock for the relative mtime labels. Owned by the tree surface (one
  // useNow() per tree, NOT per row) so labels advance while the list stays
  // open — a render-time `new Date()` here would freeze between data changes
  // because TanStack structural sharing skips re-renders on identical payloads.
  now: Date;
  onToggleDir: (path: string) => void;
  onSelectFile: (path: string) => void;
  renderChildren?: (node: KbTreeNode, depth: number) => React.ReactNode;
}) {
  const isFiltering = !!filterQuery;
  const [nameRef, isTruncated] = useIsTruncated<HTMLSpanElement>();

  // Indent via CSS custom property + .tree-row class so a single @media rule in
  // index.css can reduce per-level width on mobile (8px) vs desktop (12px) without
  // JS viewport detection.
  const depthStyle = { '--tree-depth': depth } as React.CSSProperties;

  if (node.type === 'dir') {
    const isOpen = isFiltering || expanded.has(node.path);
    return (
      <div>
        <button
          onClick={() => !isFiltering && onToggleDir(node.path)}
          data-tree-row
          data-path={node.path}
          data-type="dir"
          style={depthStyle}
          title={isTruncated ? node.name : undefined}
          className="tree-row group flex min-h-[46px] w-full items-center gap-2.5 border-b border-border-soft/45 pr-3.5 text-left font-sans text-[15px] font-semibold text-text hover:bg-surface-elevated/60 md:min-h-0 md:gap-1.5 md:border-b-0 md:py-1.5 md:pr-3 md:text-[14px] md:font-normal md:text-text-muted"
        >
          {/* Mobile leads with a folder glyph (list reads as a file manager;
              the expand state moves to the trailing chevron). Desktop keeps
              the chevron alone - the folder glyph doubled it and made every
              row carry two icons, which read as IDE chrome rather than an
              index. Files keep their kind icon on both (real information, and
              the agent Files tab shares this tree over mixed-kind homes). */}
          <Folder className="h-[17px] w-[17px] shrink-0 fill-accent/15 text-text-subtle md:hidden" />
          {isOpen ? (
            <ChevronDown className="hidden h-3.5 w-3.5 shrink-0 opacity-60 md:block" />
          ) : (
            <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 opacity-60 md:block" />
          )}
          <TreeName name={node.name} query="" headRef={nameRef} />
          <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2 font-normal text-[12px] tabular-nums text-text-subtle md:hidden">
            {node.mtime ? formatRelativeShort(node.mtime, now) : null}
            <ChevronRight
              className={`h-3.5 w-3.5 opacity-55 transition-transform ${isOpen ? 'rotate-90' : ''}`}
            />
          </span>
        </button>
        {isOpen &&
          (renderChildren
            ? renderChildren(node, depth + 1)
            : node.children?.map((child) => (
                <TreeRow
                  key={child.path}
                  node={child}
                  depth={depth + 1}
                  expanded={expanded}
                  selectedPath={selectedPath}
                  filterQuery={filterQuery}
                  now={now}
                  onToggleDir={onToggleDir}
                  onSelectFile={onSelectFile}
                />
              )))}
      </div>
    );
  }

  const active = node.path === selectedPath;
  const iconClass = `h-4 w-4 shrink-0 md:h-3.5 md:w-3.5 ${active ? 'text-accent/70' : 'text-text-subtle'}`;
  return (
    <button
      onClick={() => onSelectFile(node.path)}
      data-tree-row
      data-path={node.path}
      data-type="file"
      style={depthStyle}
      title={isTruncated ? node.name : undefined}
      className={[
        'tree-row group flex min-h-[46px] w-full items-center gap-2.5 border-b border-border-soft/45 pr-3.5 text-left font-sans text-[14.5px] transition-colors md:min-h-0 md:gap-1.5 md:border-b-0 md:py-1.5 md:pr-3 md:text-[14px]',
        active
          ? 'bg-accent/10 text-accent font-medium'
          : 'text-text-muted hover:bg-surface-elevated/60',
      ].join(' ')}
    >
      <KindIcon kind={kbFileKind(node.name)} className={iconClass} />
      <TreeName name={node.name} query={filterQuery ?? ''} headRef={nameRef} />
      {node.mtime ? <ChangedAt mtime={node.mtime} now={now} /> : null}
    </button>
  );
}

// Mobile-only root summary under the filter row - "10 folders · 6 files".
// Callers hide it while a filter query narrows the tree (the counts describe
// the full root level, not the filtered view).
export function TreeSummary({ nodes }: { nodes: KbTreeNode[] }) {
  if (nodes.length === 0) return null;
  const dirs = nodes.filter((n) => n.type === 'dir').length;
  const files = nodes.length - dirs;
  const label = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const parts = [
    dirs > 0 ? label(dirs, 'folder') : null,
    files > 0 ? label(files, 'file') : null,
  ].filter(Boolean);
  return (
    <div className="px-4 pb-1.5 pt-2.5 font-sans text-[10.5px] font-semibold uppercase tracking-[0.09em] text-text-subtle md:hidden">
      {parts.join(' · ')}
    </div>
  );
}
