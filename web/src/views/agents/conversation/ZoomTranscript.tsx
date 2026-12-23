import { useRef } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Loader2, UsersRound } from 'lucide-react';
import type { MeetingSummary, TranscriptFragment } from '@shared/meeting';
import { fetchLiveZoomConversation, fetchZoomTranscript } from '@/api/zoom';
import { initialOf } from '@/lib/avatars';
import { useStickToBottom } from '../activity/useStickToBottom';

type Speaker = { agentName?: string; avatarUrl?: string };
type Reader = Speaker & { agentId: string };

function transcriptTime(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
  return [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':');
}

function Speech({ segments, agentName = 'Anima', avatarUrl }: Speaker & { segments: TranscriptFragment[] }) {
  return (
    <ol aria-label="Meeting dialogue" className="space-y-5">
      {segments.map((segment, index) => {
        const agent = segment.speaker === 'agent';
        const name = agent ? agentName : segment.speakerName || 'Room';
        return (
          <li key={`${segment.speaker}:${segment.speakerId ?? ''}:${segment.startMs}:${index}`} className="flex min-w-0 items-start gap-2.5">
            {agent && avatarUrl
              ? <img alt="" src={avatarUrl} className="mt-0.5 size-8 shrink-0 rounded" />
              : <span aria-hidden className={`mt-0.5 grid size-8 shrink-0 place-items-center rounded font-sans text-sm font-medium ${agent ? 'bg-accent/10 text-accent' : 'bg-surface-raised text-text-muted'}`}>
                  {agent ? initialOf(name) : <UsersRound className="size-4" />}
                </span>}
            <div className="min-w-0">
              <div className="flex items-baseline gap-2 font-sans">
                <strong className="truncate text-[13px] font-semibold text-text">{name}</strong>
                <time className="shrink-0 font-mono text-[11px] text-text-subtle" title="Time in the voice session">
                  {transcriptTime(segment.startMs)}
                </time>
              </div>
              <p className="mt-0.5 whitespace-pre-wrap font-serif text-[15px] leading-relaxed text-text [overflow-wrap:anywhere]">{segment.text.trim()}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function noop() {}

// The live reader is mounted only for the currently open, connected meeting.
// The persisted reader takes over after the meeting ends.
export function LiveZoomSpeech({ agentId, meetingId, ...speaker }: Reader & { meetingId: string }) {
  const query = useQuery({
    queryKey: ['agent', agentId, 'zoom', 'meeting', meetingId, 'live'],
    queryFn: () => fetchLiveZoomConversation(agentId, meetingId),
    refetchInterval: 1200,
    retry: false,
    gcTime: 0,
  });
  const lines = query.data?.segments ?? [];
  const speech = query.isError
    ? <p role="status" className="text-[13px] text-health-warn-ink">Reconnecting to live captions…</p>
    : lines.length
      ? <Speech {...speaker} segments={lines} />
      : <p className="font-serif text-[14px] italic text-text-muted">{query.isPending ? 'Connecting to live captions…' : 'Waiting for speech…'}</p>;
  return (
    <LiveScroll meetingId={meetingId} loading={query.isPending} contentKey={`${lines.length}:${lines.at(-1)?.endMs}`}>
      {speech}
    </LiveScroll>
  );
}

function LiveScroll({ meetingId, loading, contentKey, children }: {
  meetingId: string; loading: boolean; contentKey: string; children: React.ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const { revealed } = useStickToBottom({
    containerRef, contentRef, feedKey: meetingId, settling: loading, contentKey,
    isFetchingOlder: false, onReachTop: noop,
  });
  return (
    <div ref={containerRef} className={`min-h-0 flex-1 overflow-y-auto px-4 pb-7 md:px-6 [overflow-anchor:none] ${revealed ? '' : 'opacity-0'}`}>
      <div ref={contentRef}>{children}</div>
    </div>
  );
}

export function ZoomTranscript({ agentId, meeting, ...speaker }: Reader & { meeting: MeetingSummary }) {
  const available = meeting.transcript === 'saved' || meeting.transcript === 'partial';
  const query = useInfiniteQuery({
    queryKey: ['agent', agentId, 'zoom', 'meeting', meeting.id, 'transcript'],
    initialPageParam: 0,
    enabled: available,
    gcTime: 0,
    queryFn: ({ pageParam }) => fetchZoomTranscript(agentId, meeting.id, pageParam),
    getNextPageParam: page => page.nextOffset,
  });

  if (!available) return null;
  const segments = query.data?.pages.flatMap(page => page.segments) ?? [];
  const partial = meeting.transcript === 'partial';
  return (
    <section className="font-sans" aria-label="Meeting transcript">
      {partial && <p className="mb-3 text-[12px] text-text-muted">Partial transcript. Some speech may be missing.</p>}
      {query.isPending && <p className="flex items-center gap-1.5 text-[12px] text-text-subtle"><Loader2 className="size-3.5 animate-spin" aria-hidden /> Loading transcript…</p>}
      {segments.length > 0 && <Speech {...speaker} segments={segments} />}
      {query.isError && (
        <div className="flex items-center gap-2 text-[12px] text-health-error" role="alert">
          <span>Couldn’t load this transcript.</span>
          <button type="button" onClick={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())}
            className="underline underline-offset-2 hover:text-accent">Try again</button>
        </div>
      )}
      {query.data && segments.length === 0 && <p className="text-[12px] text-text-subtle">No saved speech was available for this meeting.</p>}
      {query.hasNextPage && !query.isFetchNextPageError && (
        <button type="button" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}
          className="mt-3 min-h-9 text-[12px] font-medium text-text-muted underline underline-offset-2 hover:text-accent disabled:opacity-50">
          {query.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </button>
      )}
    </section>
  );
}
