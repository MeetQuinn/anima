import { Search, X } from 'lucide-react';

/** The search row above the list of documents. */
export function DocSearchField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div
      className="flex h-11 items-center rounded-md bg-surface px-2.5 ring-1 ring-border-soft focus-within:ring-border-strong md:h-8"
    >
      <label className="flex w-full items-center gap-2">
        <Search className="h-3.5 w-3.5 shrink-0 text-text-subtle" aria-hidden />
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && onChange('')}
          placeholder="Search documents"
          aria-label="Search documents"
          className="min-w-0 flex-1 bg-transparent font-sans text-[16px] text-text outline-none placeholder:text-text-subtle md:text-[14px]"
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
