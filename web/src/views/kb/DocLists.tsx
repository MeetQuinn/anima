import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';

import type { KbDocument, KbTreeNode } from '@shared/kb';
import { dateLabel, dateTimeFull } from '@/lib/format';
import { refetchIntervals } from '@/lib/query-keys';

import { folderLabel, words } from './DocTree';
import type { DocSource } from './doc-source';

/** What a file or folder is called outside the list: the same words as in it. */
export function nameOf(node: Pick<KbTreeNode, 'name' | 'title'> & { type?: KbTreeNode['type'] }): string {
  if (node.type === 'dir') return folderLabel(node);
  return node.title ?? (/\.(md|markdown)$/i.test(node.name) ? words(node.name) : node.name);
}

const trailText = (trail: KbTreeNode[] | undefined) => (trail ?? []).map(nameOf).join(' / ');

function Marked({ text, query }: { text: string; query: string }) {
  const at = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="bg-transparent font-semibold text-inherit">{text.slice(at, at + query.length)}</mark>
      {text.slice(at + query.length)}
    </>
  );
}

/** What the list shows while there is something in the search row: titles, each with where it is. */
export function DocSearchResults({
  source,
  query,
  selectedPath,
  onOpen,
}: {
  source: DocSource;
  query: string;
  selectedPath: string | null;
  onOpen: (path: string) => void;
}) {
  const [settled, setSettled] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(query), 140);
    return () => window.clearTimeout(timer);
  }, [query]);
  const { data, error } = useQuery({
    queryKey: source.keys.search(settled),
    queryFn: ({ signal }) => source.search(settled, signal),
    enabled: !!settled,
    placeholderData: (previous) => previous,
  });
  const note = 'px-3 py-3 font-sans text-[13px] text-text-subtle';
  if (error) return <div className={note}>{error instanceof Error ? error.message : String(error)}</div>;
  if (!data) return <div className={note}>Searching…</div>;
  if (data.matches.length === 0) return <div className={note}>Nothing is called “{data.query}”</div>;
  return (
    <>
      {data.matches.map((match) => {
        const where = trailText(match.trail);
        return (
          <button
            key={match.path}
            type="button"
            data-tree-row
            data-path={match.path}
            data-type="file"
            onClick={() => onOpen(match.path)}
            title={match.path}
            className={`flex w-full flex-col rounded-md px-3 py-[7px] text-left font-sans outline-none focus-visible:bg-surface-hover ${
              match.path === selectedPath ? 'bg-surface shadow-[0_0_0_1px_var(--color-border-soft)]' : 'hover:bg-surface-hover/60'
            }`}
          >
            <span className="w-full truncate text-[14px] leading-5 text-text">
              <Marked text={nameOf(match)} query={data.query} />
            </span>
            {where && <span className="w-full truncate text-[12px] leading-[17px] text-text-subtle">{where}</span>}
          </button>
        );
      })}
      {data.truncated && <div className={note}>There may be more. A longer name finds them.</div>}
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

function RecentRow({ doc, onOpen, inset }: { doc: KbDocument; onOpen: (path: string) => void; inset?: boolean }) {
  const where = inset ? '' : trailText(doc.trail);
  return (
    <button
      type="button"
      onClick={() => onOpen(doc.path)}
      className={`-mx-3 flex w-[calc(100%+24px)] items-baseline gap-4 rounded-md px-3 py-2 text-left font-sans hover:bg-surface-elevated/70 ${inset ? 'pl-9' : ''}`}
    >
      <span className="min-w-0 flex-1 md:flex md:items-baseline md:gap-3">
        <span className="block min-w-0 truncate text-[16px] text-text">{nameOf(doc)}</span>
        {where && <span className="block min-w-[25%] flex-1 truncate text-[13px] text-text-subtle">{where}</span>}
      </span>
      <span title={dateTimeFull(doc.mtime!)} className="shrink-0 text-[13px] tabular-nums text-text-subtle">
        {clock(doc.mtime!)}
      </span>
    </button>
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
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="-mx-3 flex w-[calc(100%+24px)] items-baseline gap-4 rounded-md px-3 py-2 text-left font-sans hover:bg-surface-elevated/70"
      >
        <span className="min-w-0 flex-1 md:flex md:items-baseline md:gap-3">
          <span className="flex min-w-0 items-center gap-1.5 text-[16px] text-text">
            <span className="truncate">{name}</span>
            <span className="shrink-0 text-text-muted">· {item.documents.length} documents</span>
            <ChevronRight
              className={`h-3.5 w-3.5 shrink-0 text-text-subtle transition-transform ${open ? 'rotate-90' : ''}`}
            />
          </span>
          {where && <span className="block min-w-0 flex-1 truncate text-[13px] text-text-subtle">{where}</span>}
        </span>
        <span className="shrink-0 text-[13px] tabular-nums text-text-subtle">{clock(item.documents[0]!.mtime!)}</span>
      </button>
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
      <div className="mx-auto w-full max-w-[860px]">
        <h1 className="doc-title">Recently updated</h1>
        {error && <p className="font-sans text-[14px] text-health-error">{String(error)}</p>}
        {data && days.length === 0 && (
          <p className="font-sans text-[15px] text-text-muted">Nothing changed in the last two weeks.</p>
        )}
        {days.map(({ day, items }) => (
          <section key={day} className="mt-8">
            <h2 className="mb-1.5 !font-sans text-[13px] font-semibold text-text-muted">{day}</h2>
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
