import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Brain, ChevronLeft, Clock3, House } from 'lucide-react';
import { useNavigate, useNavigationType, useSearchParams } from 'react-router-dom';
import { refetchIntervals } from '@/lib/query-keys';
import { useIsMobile } from '@/hooks/use-mobile';
import { useNow } from '@/hooks/useNow';

import { DocRows, useDocDirectory } from './DocTree';
import { DocSearchResults, RecentDocuments } from './DocLists';
import { DocTopBar } from './DocTopBar';
import type { DocSource } from './doc-source';
import { DocSearchField } from './DocSearchField';
import {
  FileContent,
  FileOverflowMenu,
  TocButton,
  extractToc,
  loadSessionViewMode,
  saveSessionViewMode,
  lineFromHash,
} from './FileViewer';
import type { ViewMode } from './FileViewer';

// The list and the open document, for a Knowledge base and for an agent's home.

const expandedDirsBySource = new Map<string, string[]>();
const lastViewedFileBySource = new Map<string, string>();
// How far down each document was, for coming back to it.
const scrollByDocument = new Map<string, number>();
const DEFAULT_TREE_WIDTH = 288;

function restoredExpandedDirs(sourceId: string, filePath: string | null, firstOpen: string[]): Set<string> {
  const expanded = new Set(expandedDirsBySource.get(sourceId) ?? firstOpen);
  for (const key of opensFor(filePath)) expanded.add(key);
  return expanded;
}

/** The folders a file is in, outermost first. */
function foldersAbove(filePath: string): string[] {
  const parts = filePath.split('/').slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
}

/** What has to be open in the list for a file to be seen in it. */
function opensFor(filePath: string | null): string[] {
  if (!filePath) return [];
  const above = foldersAbove(filePath);
  const aside = [...above, filePath].filter((path) => {
    const name = path.slice(path.lastIndexOf('/') + 1);
    return /^[._]|^(node_modules|tmp)$/.test(name) || (path === filePath && !/\.(md|markdown)$/i.test(name));
  });
  return [...above, ...aside.map((path) => `${path.slice(0, Math.max(0, path.lastIndexOf('/')))}//others`)];
}

function cacheExpandedDirs(sourceId: string, expanded: Set<string>): void {
  expandedDirsBySource.set(sourceId, [...expanded]);
}

export function DocBrowser({
  source,
  filePath,
  title,
  home = 'page',
  firstOpen = [],
  emptyNote,
}: {
  source: DocSource;
  filePath: string | null;
  /** Named above the list, when the page around it does not say whose documents these are. */
  title?: { text: string | undefined; error: unknown };
  /** What the root's own document is: a page about all of it, or an agent's memory. */
  home?: 'page' | 'memory';
  /** Folders open on the first visit. */
  firstOpen?: string[];
  emptyNote: string;
}) {
  const { id } = source;
  const navigate = useNavigate();
  const cameBack = useNavigationType() === 'POP';
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const showingRecent = !filePath && params.has('recent');
  const isMobile = useIsMobile();

  const [expanded, setExpanded] = useState<Set<string>>(() => restoredExpandedDirs(id, filePath, firstOpen));
  const [filterQuery, setFilterQuery] = useState('');
  // One clock for every row's relative mtime label (see TreeRow's `now`).
  const now = useNow();
  const [treeWidth, setTreeWidth] = useState(() => {
    try {
      const saved = localStorage.getItem('kb.treeWidth');
      if (saved) return Math.max(180, Math.min(480, Number(saved)));
    } catch { /* ignore */ }
    return DEFAULT_TREE_WIDTH;
  });
  const [resizing, setResizing] = useState(false);
  const treeRef = useRef<HTMLDivElement>(null);
  const startXRef = useRef(0);
  const startWidthRef = useRef(DEFAULT_TREE_WIDTH);

  // ---------------------------------------------------------------------------
  // Queries
  // ---------------------------------------------------------------------------

  const rootQuery = useDocDirectory(source, '');
  const rootEntries = useMemo(
    () => rootQuery.data?.pages.flatMap((page) => page.entries) ?? [],
    [rootQuery.data?.pages],
  );
  const treeError = rootQuery.error;
  const treeLoading = rootQuery.isPending;

  const {
    data: file,
    error: fileError,
    isLoading: fileLoading,
  } = useQuery({
    queryKey: source.keys.file(filePath ?? ''),
    queryFn: ({ signal }) => source.file(filePath!, signal),
    enabled: !!filePath,
    // The open document stays until the next one is here.
    placeholderData: filePath ? keepPreviousData : undefined,
    refetchInterval: refetchIntervals.kbContent,
  });

  // The knowledge base's own page, shown when no document is open.
  const readmePath = rootQuery.data?.pages[0]?.page ?? null;

  // Fetch README when no file is selected and one was found.
  const {
    data: readmeFile,
    isLoading: readmeLoading,
    error: readmeError,
  } = useQuery({
    queryKey: source.keys.file(readmePath ?? ''),
    queryFn: ({ signal }) => source.file(readmePath!, signal),
    enabled: !filePath && !showingRecent && !!readmePath,
    refetchInterval: refetchIntervals.kbContent,
  });

  // Desktop "resume where you left off": when the URL points at a KB root (no
  // file) but this tab session remembers the last file viewed in this KB, jump
  // back to that file so the tree highlight and the content panel agree instead
  // of showing a stale tree selection next to the README. Tab-session memory
  // only (lastViewedFileBySource) — a hard reload has no memory and lands on the
  // README. The file endpoint validates the remembered target directly; it no
  // longer needs a full-tree membership scan. Mobile keeps its list-first flow.
  const rememberedFile = !filePath && !showingRecent ? (lastViewedFileBySource.get(id) ?? null) : null;
  const resumeFile = useQuery({
    queryKey: source.keys.file(rememberedFile ?? ''),
    queryFn: ({ signal }) => source.file(rememberedFile!, signal),
    enabled: !isMobile && !filePath && !!rememberedFile,
    retry: false,
  });
  const resumeTarget = isMobile ? null : (resumeFile.data?.path ?? null);

  useEffect(() => {
    if (!resumeTarget) return;
    navigate(source.links.browsePath(resumeTarget), { replace: true });
  }, [resumeTarget, source, navigate]);

  // The document the right panel is actually showing: the selected file, or
  // the README default at the KB root. Header controls (breadcrumb,
  // Preview/Code, overflow, TOC) key off this so the root README gets the same
  // single-bar chrome as any opened file, instead of stacking its own path bar
  // and toggle strip above the content.
  const showingReadme = !filePath && !showingRecent && !treeLoading && !resumeTarget && !!readmePath;
  const shownPath = filePath ?? (showingReadme ? readmePath : null);
  const shownFile = filePath ? file : showingReadme ? readmeFile : undefined;
  const shownLoading = filePath ? fileLoading : readmeLoading;
  const rawShownError = filePath ? fileError : showingReadme ? readmeError : null;
  const shownError =
    rawShownError instanceof Error
      ? rawShownError
      : rawShownError
        ? new Error(String(rawShownError))
        : null;

  // TOC entries for the shown markdown document — used by TocButton in the header.
  const toc = useMemo(() => {
    if (!shownFile || shownFile.kind !== 'markdown' || !shownFile.content) return [];
    return extractToc(shownFile.content);
  }, [shownFile]);

  // Preview/Code view-mode for the shown markdown document, lifted to the page
  // so the single toggle can live in the header alongside the other file
  // controls (instead of a second strip inside the viewer). Land in Code when
  // deep-linked to a `#L<n>` source line; otherwise honour the session choice.
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    lineFromHash(window.location.hash) ? 'code' : loadSessionViewMode(),
  );
  const changeViewMode = useCallback((next: ViewMode) => {
    setViewMode(next);
    saveSessionViewMode(next);
  }, []);
  const isMarkdown = shownFile?.kind === 'markdown';

  // ---------------------------------------------------------------------------
  // Effects
  // ---------------------------------------------------------------------------

  // Open the tree to deep-linked files and remember the last file per KB so
  // back-to-files returns to the same branch instead of a reset tree.
  useEffect(() => {
    if (!filePath) return;
    lastViewedFileBySource.set(id, filePath);
    const t = setTimeout(() => {
      setExpanded((prev) => {
        const next = new Set(prev);
        for (const key of opensFor(filePath)) next.add(key);
        cacheExpandedDirs(id, next);
        return next;
      });
    }, 0);
    return () => clearTimeout(t);
  }, [id, filePath]);

  // When the file panel returns to the tree, keep the last-opened row in view.
  // This is intentionally transient/in-memory, not a durable preference.
  // It happens once per return: after the row is centred, or once the user
  // expands or collapses a folder, the scroll position is theirs. Retrying on
  // every change to `expanded` pulled the list back to the row on each tap.
  const rowToRestore = filePath ? null : (lastViewedFileBySource.get(id) ?? null);
  const restorePendingRef = useRef(false);
  useEffect(() => {
    restorePendingRef.current = rowToRestore !== null;
  }, [rowToRestore]);
  useEffect(() => {
    if (filterQuery.trim() || rootQuery.isPending || !rowToRestore || !restorePendingRef.current) return;
    const t = setTimeout(() => {
      const rows = Array.from(
        treeRef.current?.querySelectorAll<HTMLElement>('[data-tree-row][data-type="file"]') ?? [],
      );
      const row = rows.find((candidate) => candidate.dataset.path === rowToRestore);
      if (!row) return;
      restorePendingRef.current = false;
      row.scrollIntoView({ block: 'center' });
    }, 0);
    return () => clearTimeout(t);
  }, [expanded, filterQuery, rootQuery.isPending, rowToRestore]);

  // ---------------------------------------------------------------------------
  // Handlers
  // ---------------------------------------------------------------------------

  const toggleDir = useCallback((path: string) => {
    restorePendingRef.current = false;
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      cacheExpandedDirs(id, next);
      return next;
    });
  }, [id]);

  const selectFile = useCallback(
    (path: string) => {
      lastViewedFileBySource.set(id, path);
      navigate(source.links.browsePath(path));
    },
    [id, source, navigate],
  );

  // ---------------------------------------------------------------------------
  // Tree width resize
  // ---------------------------------------------------------------------------

  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setResizing(true);
    startXRef.current = e.clientX;
    startWidthRef.current = treeWidth;
  }, [treeWidth]);

  useEffect(() => {
    if (!resizing) return;
    function onMove(e: MouseEvent) {
      const delta = e.clientX - startXRef.current;
      const next = Math.max(180, Math.min(480, startWidthRef.current + delta));
      setTreeWidth(next);
    }
    function onUp() {
      setResizing(false);
      try {
        localStorage.setItem('kb.treeWidth', String(treeWidth));
      } catch { /* ignore */ }
    }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    return () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
  }, [resizing, treeWidth]);

  // Keyboard navigation for the file tree: Up/Down between rows, Right/Left
  // expand/collapse dirs, Enter to select files or toggle dirs.
  const prefetch = useCallback(
    (path: string) =>
      void queryClient.prefetchQuery({
        queryKey: source.keys.file(path),
        queryFn: ({ signal }) => source.file(path, signal),
        staleTime: 10_000,
      }),
    [source, queryClient],
  );

  // A document opened from a link or a search is shown in the list too.
  useEffect(() => {
    if (!filePath || filterQuery) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      const list = treeRef.current;
      const row = Array.from(list?.querySelectorAll<HTMLElement>('[data-target]') ?? []).find(
        (candidate) => candidate.dataset.target === filePath,
      );
      if (list && row) {
        const box = list.getBoundingClientRect();
        const at = row.getBoundingClientRect();
        if (at.top < box.top || at.bottom > box.bottom) list.scrollTop += at.top - box.top - box.height / 3;
      }
      if (row || ++tries > 12) window.clearInterval(timer);
    }, 80);
    return () => window.clearInterval(timer);
  }, [filePath, filterQuery]);

  const handleTreeKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!treeRef.current) return;
      const rows = Array.from(
        treeRef.current.querySelectorAll<HTMLElement>('[data-tree-row]'),
      );
      if (!rows.length) return;

      const focused = treeRef.current.querySelector<HTMLElement>('[data-tree-row]:focus');
      const idx = focused ? rows.indexOf(focused) : -1;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        rows[idx < 0 ? 0 : Math.min(rows.length - 1, idx + 1)]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        rows[Math.max(0, idx <= 0 ? 0 : idx - 1)]?.focus();
      } else if (e.key === 'ArrowRight' && focused && !filterQuery) {
        // Expand dir; no-op on files or when filtering (dirs auto-expand)
        e.preventDefault();
        const p = focused.dataset.path;
        if (p && focused.dataset.type === 'dir' && !expanded.has(p)) toggleDir(p);
      } else if (e.key === 'ArrowLeft' && focused && !filterQuery) {
        // Collapse dir; no-op on files or when filtering
        e.preventDefault();
        const p = focused.dataset.path;
        if (p && focused.dataset.type === 'dir' && expanded.has(p)) toggleDir(p);
      } else if (e.key === 'Enter' && focused) {
        e.preventDefault();
        const p = focused.dataset.path;
        if (!p) return;
        if (focused.dataset.type === 'file') selectFile(p);
        else if (focused.dataset.type === 'dir' && !filterQuery) toggleDir(p);
      }
    },
    [expanded, filterQuery, toggleDir, selectFile],
  );

  // On a phone the list and the document are two screens.
  const mobileShowRight = !!filePath || showingRecent;
  const hasFilter = !!filterQuery.trim();
  const selectedPath = filePath ?? (showingReadme && !isMobile ? readmePath : rowToRestore);
  const HomeIcon = home === 'memory' ? Brain : House;
  const quickRow = (active: boolean) =>
    `my-px flex h-[44px] w-full items-center gap-[9px] rounded-md px-[9px] font-sans text-[15px] font-medium text-text md:h-[30px] md:text-[14px] ${
      active ? 'bg-surface shadow-[0_0_0_1px_var(--color-border-soft),0_1px_2px_rgb(60_45_20/0.06)] [&_svg]:text-accent' : 'hover:bg-surface-hover/60'
    }`;

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      <nav
        aria-label={title ? (title.text ?? 'Knowledge base') : 'Files'}
        className={[
          'shrink-0 flex-col bg-surface-elevated/70',
          mobileShowRight ? 'hidden md:flex' : 'flex w-full',
          'md:w-[var(--kb-tree-width)]',
        ].join(' ')}
        style={{ '--kb-tree-width': `${treeWidth}px` } as React.CSSProperties}
      >
        {title && (
          <header className="flex h-14 shrink-0 items-center px-2 md:h-12 md:px-4">
            <button
              onClick={() => navigate('/')}
              className="flex h-11 w-9 shrink-0 items-center justify-center text-text-muted hover:text-text md:hidden"
              aria-label="Back to home"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <span className="truncate font-sans text-[18px] font-semibold tracking-tight text-text md:text-[16px]">
              {title.text === undefined && !title.error ? (
                <span className="inline-block h-[1em] w-28 animate-pulse rounded bg-surface-elevated align-middle" />
              ) : (
                title.text ?? 'Knowledge base'
              )}
            </span>
          </header>
        )}
        <div className={`shrink-0 px-3 pb-2 ${title ? '' : 'pt-3'}`}>
          <DocSearchField value={filterQuery} onChange={setFilterQuery} />
        </div>
        <div
          ref={treeRef}
          onKeyDown={handleTreeKeyDown}
          className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 "
        >
          {hasFilter ? (
            <DocSearchResults source={source} query={filterQuery.trim()} selectedPath={selectedPath} onOpen={selectFile} />
          ) : (
            <>
              {readmePath && (
                <button
                  type="button"
                  onPointerEnter={() => prefetch(readmePath)}
                  onClick={() => selectFile(readmePath)}
                  className={quickRow(selectedPath === readmePath && !showingRecent)}
                >
                  <HomeIcon className="h-[15px] w-[15px] shrink-0 text-text-muted" />
                  {home === 'memory' ? 'Memory' : 'Home'}
                </button>
              )}
              <button
                type="button"
                onClick={() => navigate(`${source.home}?recent`)}
                className={quickRow(showingRecent)}
              >
                <Clock3 className="h-[15px] w-[15px] shrink-0 text-text-muted" />
                Recently updated
              </button>
              <div className="mx-2 my-2.5 h-px bg-border-soft/70" />
              {treeError && (
                <div className="px-2 py-3 font-sans text-[13px] text-health-error">
                  {treeError instanceof Error ? treeError.message : String(treeError)}
                </div>
              )}
              {!treeLoading && !treeError && rootEntries.length === 0 && !readmePath && (
                <div className="px-2 py-3 font-sans text-[13px] text-text-subtle">No documents yet</div>
              )}
              {!treeLoading && !treeError && (
                <DocRows
                  path=""
                  depth={0}
                  tree={{
                    source,
                    expanded,
                    selectedPath: showingRecent ? null : selectedPath,
                    onToggle: toggleDir,
                    onOpen: selectFile,
                    onPoint: prefetch,
                  }}
                />
              )}
            </>
          )}
        </div>
      </nav>

      {/* A wide target to hold, and a thin line to see. */}
      <div onMouseDown={startResize} className="relative hidden w-px shrink-0 cursor-col-resize md:block">
        <div className={`h-full w-px transition-colors ${resizing ? 'bg-accent' : 'bg-border-soft'}`} />
        <div className="absolute inset-y-0 -left-1.5 z-10 w-3" />
      </div>

      <section
        className={`relative min-w-0 flex-1 flex-col overflow-hidden ${mobileShowRight ? 'flex' : 'hidden md:flex'}`}
      >
        {!!title?.error && (
          <div className="px-5 py-4 font-sans text-[13px] text-health-error">
            Could not load knowledge base: {title.error instanceof Error ? title.error.message : String(title.error)}
          </div>
        )}
        {showingRecent ? (
          <>
            <button
              onClick={() => navigate(source.home)}
              className="flex h-14 w-14 shrink-0 items-center justify-center text-text-muted md:hidden"
              aria-label="Back to all documents"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <RecentDocuments source={source} onOpen={selectFile} />
          </>
        ) : shownPath ? (
          <>
            <DocTopBar file={shownFile} now={now} onBack={() => navigate(source.home)} onOpen={selectFile}>
              {isMarkdown && viewMode === 'code' && (
                <button
                  type="button"
                  onClick={() => changeViewMode('preview')}
                  className="h-8 shrink-0 rounded-md border border-border-strong px-3 text-[13px] font-medium text-text hover:bg-surface-elevated"
                >
                  Close source
                </button>
              )}
              <div className="md:hidden">
                <TocButton entries={toc} />
              </div>
              <FileOverflowMenu
                filePath={shownPath}
                size={shownFile && !shownLoading ? shownFile.size : undefined}
                rawUrl={source.links.rawPath(shownPath)}
                downloadUrl={source.download(shownPath)}
                onViewSource={isMarkdown && viewMode === 'preview' ? () => changeViewMode('code') : undefined}
              />
            </DocTopBar>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <FileContent
                key={shownFile?.path ?? shownPath}
                filePath={shownFile?.path ?? shownPath}
                file={shownFile}
                loading={shownLoading}
                error={shownError}
                links={source.links}
                mode={viewMode}
                scroll={{
                  start: cameBack ? scrollByDocument.get(`${id}/${shownFile?.path}`) : undefined,
                  onChange: (top) => scrollByDocument.set(`${id}/${shownFile?.path}`, top),
                }}
              />
            </div>
          </>
        ) : !treeLoading && !resumeTarget && !treeError ? (
          <div className="p-8 font-sans text-[14px] text-text-muted">
            {rootEntries.length > 0
              ? 'Pick a document to read it.'
              : emptyNote}
          </div>
        ) : null}
      </section>
    </div>
  );
}
