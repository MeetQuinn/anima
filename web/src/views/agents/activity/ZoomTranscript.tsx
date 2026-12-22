import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ChevronDown, FileText, Loader2 } from 'lucide-react';
import type { MeetingSummary, TranscriptFragment } from '@shared/meeting';
import { fetchZoomTranscript } from '@/api/zoom';

function transcriptTime(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

function segmentLabel(segment: TranscriptFragment, agentName?: string) {
  return segment.speaker === 'agent' ? agentName || 'Anima' : 'Room';
}

/** Fetch the transcript only after the viewer asks for it. */
export function ZoomTranscript({ agentId, agentName, meeting }: { agentId: string; agentName?: string; meeting: MeetingSummary }) {
  const available = meeting.transcript === 'saved' || meeting.transcript === 'partial';
  const [open, setOpen] = useState(false);
  const query = useInfiniteQuery({
    queryKey: ['agent', agentId, 'zoom', 'meeting', meeting.id, 'transcript'],
    initialPageParam: 0,
    enabled: open,
    gcTime: 0,
    queryFn: ({ pageParam }) => fetchZoomTranscript(agentId, meeting.id, pageParam),
    getNextPageParam: (page) => page.nextOffset,
  });

  if (!available) return null;

  const segments = query.data?.pages.flatMap((page) => page.segments) ?? [];
  const partial = meeting.transcript === 'partial';

  function toggle() {
    setOpen((value) => !value);
  }

  return (
    <section className="mt-3 font-sans" aria-label="Meeting transcript">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="inline-flex min-h-9 items-center gap-1.5 text-[12px] font-medium text-text-muted transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
      >
        <FileText className="h-3.5 w-3.5" aria-hidden />
        {open ? 'Transcript' : partial ? 'View partial transcript' : 'View transcript'}
        <ChevronDown className={['h-3.5 w-3.5 transition-transform', open ? 'rotate-180' : ''].join(' ')} aria-hidden />
      </button>

      {open && (
        <div className="mt-2 border-l border-border-soft pl-3 sm:pl-4">
          {partial && <p className="mb-2 text-[11px] leading-relaxed text-text-subtle">Partial transcript. Some speech may be missing.</p>}
          {query.isPending && <p className="flex items-center gap-1.5 text-[12px] text-text-subtle"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Loading transcript…</p>}
          {query.isError && (
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-health-error" role="alert">
              <span>Couldn’t load this transcript.</span>
              <button type="button" onClick={() => void query.refetch()} className="underline underline-offset-2 hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent">Try again</button>
            </div>
          )}
          {query.data && segments.length === 0 && <p className="text-[12px] text-text-subtle">No saved speech was available for this meeting.</p>}
          {segments.length > 0 && (
            <ol className="space-y-3" aria-label="Transcript entries">
              {segments.map((segment, index) => (
                <li key={`${segment.speaker}:${segment.startMs}:${index}`} className="grid grid-cols-[38px_minmax(0,1fr)] gap-x-3">
                  <time className="pt-0.5 text-right font-mono text-[10px] text-text-subtle">{transcriptTime(segment.startMs)}</time>
                  <div className="min-w-0">
                    <p className="mb-0.5 text-[11px] font-medium text-text-muted">{segmentLabel(segment, agentName)}</p>
                    <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-text">{segment.text}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}
          {query.hasNextPage && (
            <button
              type="button"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
              className="mt-3 inline-flex min-h-9 items-center text-[12px] font-medium text-text-muted underline underline-offset-2 hover:text-accent disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              {query.isFetchingNextPage ? 'Loading…' : 'Load more'}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
