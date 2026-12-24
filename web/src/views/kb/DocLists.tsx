import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

import type { DocumentSearch, KbDocument, KbTreeNode } from '@shared/kb';
import { dateLabel, dateTimeFull } from '@/lib/format';
import { refetchIntervals } from '@/lib/query-keys';
import { Pressable } from '@/components/ui/button';
import { Turn } from '@/components/ui/disclosure';
import { Empty, InlineError, Working } from '@/components/ui/notice';
import { SideRow } from '@/components/ui/side';

import { folderLabel, words } from './DocTree';
import type { DocSource } from './doc-source';
import { splitAtQuery, type FoundText } from './lib/found-text';
import { errorText } from '@/lib/error-text';
import { cn } from '@/lib/utils';

/** What a file or folder is called outside the list: the same words as in it. */
export function nameOf(node: Pick<KbTreeNode, 'name' | 'title'> & { type?: KbTreeNode['type'] }): string {
  if (node.type === 'dir') return folderLabel(node);
  return node.title ?? (/\.(md|markdown)$/i.test(node.name) ? words(node.name) : node.name);
}

const trailText = (trail: KbTreeNode[] | undefined) => (trail ?? []).map(nameOf).join(' / ');

function Marked({ text, query }: { text: string; query: string }) {
  return splitAtQuery(text, query).map((piece, index) =>
    index % 2 === 1 ? (
      <mark key={index} className="bg-transparent font-semibold text-text">{piece}</mark>
    ) : (
      piece
    ));
}

function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

const previous = <T,>(data: T | undefined) => data;
// Enough titles to see the one that was meant, with the documents that say it still in sight.
const FIRST_TITLES = 8;

/**
 * What the list shows while there is something in the search row: documents by
 * title, each with where it is, then the ones that say it, with the words around it.
 */
export function DocSearchResults({
  source,
  query,
  selectedPath,
  onOpen,
}: {
  source: DocSource;
  query: string;
  selectedPath: string | null;
  onOpen: (path: string, found?: FoundText) => void;
}) {
  const named = useSettled(query, 140);
  // Every document is read for this one, so it waits for a pause in the typing.
  const said = useSettled(query, 350);
  const [allFor, setAllFor] = useState('');
  const titles = useQuery({
    queryKey: source.keys.search(named),
    queryFn: ({ signal }) => source.search(named, signal),
    enabled: !!named,
    placeholderData: previous,
  });
  const texts = useQuery({
    queryKey: source.keys.searchText(said),
    queryFn: ({ signal }) => source.searchText(said, signal),
    enabled: !!said,
    placeholderData: previous,
  });
  if (titles.error) return <InlineError className="p-2.5">{errorText(titles.error)}</InlineError>;
  if (!titles.data) return <Empty className="p-2.5">Searching…</Empty>;
  const byTitle = titles.data.matches;
  const byText = texts.data?.matches ?? [];
  const looking = said !== query || texts.isFetching;
  const shown = byTitle.length > FIRST_TITLES + 1 && allFor !== query ? byTitle.slice(0, FIRST_TITLES) : byTitle;
  const row = (match: DocumentSearch['matches'][number], marked: string, found?: FoundText) => {
    const name = nameOf(match);
    // Found by what it is called on disk, it says so: the title alone would not tell why it is here.
    const byPath = !found && splitAtQuery(name, marked).length === 1;
    const where = byPath ? match.path : trailText(match.trail);
    return (
      <SideRow
        key={match.path}
        active={match.path === selectedPath}
        data-tree-row
        data-path={match.path}
        data-type="file"
        onClick={() => onOpen(match.path, found)}
        title={match.path}
        className="flex-col items-start gap-0 py-1.5"
      >
        <span className="w-full truncate type-body text-text">
          <Marked text={name} query={marked} />
        </span>
        {match.snippet && (
          <span className="line-clamp-2 w-full type-ui break-words text-text-muted">
            <Marked text={match.snippet} query={marked} />
          </span>
        )}
        {where && (
          <span className={`w-full type-ui text-text-subtle ${byPath ? 'line-clamp-2 break-all' : 'truncate'}`}>
            {byPath ? <Marked text={where} query={marked} /> : where}
          </span>
        )}
      </SideRow>
    );
  };
  return (
    <>
      {shown.map((match) => row(match, titles.data.query))}
      {shown.length < byTitle.length && (
        <SideRow data-tree-row onClick={() => setAllFor(query)} className="type-ui text-text-muted">
          Show {byTitle.length - shown.length} more titles
        </SideRow>
      )}
      {byTitle.length > 0 && shown.length === byTitle.length && titles.data.truncated && (
        <Empty className="p-2.5">There may be more. A longer name finds them.</Empty>
      )}
      {byText.length > 0 && (
        <>
          {byTitle.length > 0 && <h2 className="px-2.5 pb-1 pt-4 type-ui font-semibold text-text-muted">In the text</h2>}
          {byText.map((match) => row(match, texts.data!.query, { query: texts.data!.query, snippet: match.snippet ?? '' }))}
          {texts.data?.truncated && <Empty className="p-2.5">There may be more. Another word narrows it down.</Empty>}
        </>
      )}
      {texts.error && <InlineError className="p-2.5">{errorText(texts.error)}</InlineError>}
      {byText.length === 0 && !texts.error && (
        looking ? (
          <Working className="p-2.5">Looking inside documents…</Working>
        ) : (
          byTitle.length === 0 && <Empty className="p-2.5">Nothing found for “{query}”</Empty>
        )
      )}
    </>
  );
}

type DayItem = KbDocument | { folder: KbTreeNode; documents: KbDocument[] };
const MANY = 4;

/** One day of changes. Many documents changed in one folder are one row, not many. */
function dayItems(documents: KbDocument[]): DayItem[] {
  const byFolder = new Map<string, KbDocument[]>();
  const folderOf = (doc: KbDocument) => doc.trail.at(-1)?.path ?? '';
  for (const doc of documents) byFolder.set(folderOf(doc), [...(byFolder.get(folderOf(doc)) ?? []), doc]);
  const items: DayItem[] = [];
  const placed = new Set<string>();
  for (const doc of documents) {
    const folder = folderOf(doc);
    const group = byFolder.get(folder)!;
    if (!folder || group.length <= MANY) items.push(doc);
    else if (!placed.has(folder)) {
      placed.add(folder);
      items.push({ folder: doc.trail.at(-1)!, documents: group });
    }
  }
  return items;
}

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

const recentRow = '-mx-3 flex w-[calc(100%+1.5rem)] items-baseline gap-4 rounded-md px-3 py-2 transition-colors hover:bg-surface-hover';

function RecentRow({ doc, onOpen, inset }: { doc: KbDocument; onOpen: (path: string) => void; inset?: boolean }) {
  const where = inset ? '' : trailText(doc.trail);
  return (
    <Pressable onClick={() => onOpen(doc.path)} className={cn(recentRow, inset && 'pl-9')}>
      <span className="min-w-0 flex-1 md:flex md:items-baseline md:gap-3">
        <span className="block min-w-0 truncate type-body text-text">{nameOf(doc)}</span>
        {where && <span className="block min-w-[25%] flex-1 truncate type-ui text-text-subtle">{where}</span>}
      </span>
      <span title={dateTimeFull(doc.mtime!)} className="shrink-0 type-ui tabular-nums text-text-subtle">
        {clock(doc.mtime!)}
      </span>
    </Pressable>
  );
}

function RecentGroup({
  item,
  onOpen,
}: {
  item: { folder: KbTreeNode; documents: KbDocument[] };
  onOpen: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const trail = item.documents[0]!.trail;
  // A folder without a page of its own is named by the page above it.
  const name = trail.slice(item.folder.title ? -1 : -2).map(nameOf).join(' / ');
  const where = trailText(trail.slice(0, item.folder.title ? -1 : -2));
  return (
    <>
      <Pressable onClick={() => setOpen(!open)} aria-expanded={open} className={recentRow}>
        <span className="min-w-0 flex-1 md:flex md:items-baseline md:gap-3">
          <span className="flex min-w-0 items-center gap-1.5 type-body text-text">
            <span className="truncate">{name}</span>
            <span className="shrink-0 text-text-muted">· {item.documents.length} documents</span>
            <Turn open={open} />
          </span>
          {where && <span className="block min-w-0 flex-1 truncate type-ui text-text-subtle">{where}</span>}
        </span>
        <span className="shrink-0 type-ui tabular-nums text-text-subtle">{clock(item.documents[0]!.mtime!)}</span>
      </Pressable>
      {open && item.documents.map((doc) => <RecentRow key={doc.path} doc={doc} onOpen={onOpen} inset />)}
    </>
  );
}

export function RecentDocuments({ source, onOpen }: { source: DocSource; onOpen: (path: string) => void }) {
  const { data, error } = useQuery({
    queryKey: source.keys.recent,
    queryFn: ({ signal }) => source.recent(signal),
    refetchInterval: refetchIntervals.kbContent,
  });
  const days = useMemo(() => {
    const byDay = new Map<string, KbDocument[]>();
    for (const doc of data?.documents ?? []) {
      const day = dateLabel(doc.mtime!);
      byDay.set(day, [...(byDay.get(day) ?? []), doc]);
    }
    return [...byDay].map(([day, documents]) => ({ day, items: dayItems(documents) }));
  }, [data?.documents]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-16 pt-3 md:px-14 md:pb-24 md:pt-12">
      <div className="mx-auto w-full max-w-215">
        <h1 className="doc-title">Recently updated</h1>
        {error && <InlineError>{errorText(error)}</InlineError>}
        {data && days.length === 0 && (
          <Empty>Nothing changed in the last two weeks.</Empty>
        )}
        {days.map(({ day, items }) => (
          <section key={day} className="mt-8">
            <h2 className="mb-1.5 type-ui font-semibold text-text-muted">{day}</h2>
            {items.map((item) =>
              'folder' in item ? (
                <RecentGroup key={item.folder.path} item={item} onOpen={onOpen} />
              ) : (
                <RecentRow key={item.path} doc={item} onOpen={onOpen} />
              ),
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
