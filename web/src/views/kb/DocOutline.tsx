import type { TocEntry } from './lib/markdown-toc';

const TICKS = 28;

/**
 * The outline of a document at its right edge. While there is no room for it,
 * a mark per heading shows how long the document is and where the reader is;
 * pointing at the marks opens the outline.
 */
export function DocOutline({
  entries,
  activeId,
  onOpen,
}: {
  entries: TocEntry[];
  activeId: string | null;
  onOpen: (id: string) => void;
}) {
  const top = Math.min(...entries.map((entry) => entry.depth));
  const main = entries.filter((entry) => entry.depth <= top + 1);
  const marks = main.length <= TICKS ? main : entries.filter((entry) => entry.depth === top).slice(0, TICKS);
  const activeIndex = entries.findIndex((entry) => entry.id === activeId);
  const activeMark = marks.findLast((mark) => entries.indexOf(mark) <= activeIndex) ?? marks[0];
  return (
    <div className="group/outline absolute right-0 top-16 z-10 hidden md:block @min-[1372px]:hidden">
      <div
        aria-hidden
        className="flex flex-col items-end gap-[9px] py-3 pl-6 pr-4 transition-opacity duration-150 group-hover/outline:opacity-0"
      >
        {marks.map((mark) => (
          <span
            key={`${mark.id}-${mark.line}`}
            className={`h-[2px] rounded-full ${mark.depth === top ? 'w-4' : 'w-2.5'} ${
              mark === activeMark ? 'bg-text' : 'bg-border-strong/70'
            }`}
          />
        ))}
      </div>
      <nav
        aria-label="On this page"
        className="invisible absolute right-3 top-0 max-h-[70vh] w-[300px] overflow-y-auto rounded-lg border border-border-soft bg-surface-raised p-2 opacity-0 shadow-deep transition-opacity duration-150 group-hover/outline:visible group-hover/outline:opacity-100 group-focus-within/outline:visible group-focus-within/outline:opacity-100"
      >
        <OutlineLinks entries={entries} activeId={activeId} onOpen={onOpen} />
      </nav>
    </div>
  );
}

export function OutlineLinks({
  entries,
  activeId,
  onOpen,
}: {
  entries: TocEntry[];
  activeId: string | null;
  onOpen: (id: string) => void;
}) {
  const top = Math.min(...entries.map((entry) => entry.depth));
  return (
    <ul>
      {entries.map((entry) => (
        <li key={`${entry.id}-${entry.line}`}>
          <a
            href={`#${entry.id}`}
            aria-current={activeId === entry.id ? 'location' : undefined}
            onClick={(event) => {
              event.preventDefault();
              onOpen(entry.id);
            }}
            className={`block truncate rounded px-2 py-[5px] font-sans text-[13.5px] leading-5 transition-colors ${
              activeId === entry.id ? 'font-medium text-text' : 'text-text-muted hover:text-text'
            }`}
            style={{ paddingLeft: `${8 + (entry.depth - top) * 12}px` }}
          >
            {entry.text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/(\*\*|__|`|~~)/g, '')}
          </a>
        </li>
      ))}
    </ul>
  );
}
