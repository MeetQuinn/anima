import { useRef } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import zoomMark from '@/assets/connections/zoom.svg';
import type { MeetingSummary, TranscriptFragment } from '@shared/meeting';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Empty, LoadError, Working } from '@/components/ui/notice';
import { useAgentColor } from '@/hooks/useAgentDirectory';
import { useZoomFaces } from '@/hooks/useZoomFaces';
import { fetchLiveZoomConversation, fetchZoomTranscript } from '@/api/zoom';
import { useStickToBottom } from '../activity/useStickToBottom';

type Speaker = { agentName?: string; avatarUrl?: string; color?: string };
type Reader = Speaker & { agentId: string };

function transcriptTime(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
  return [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':');
}

// The same row as every other conversation, so a meeting reads like a channel.
function Speech({ agentId, segments, agentName = 'Anima', avatarUrl, color }: Reader & { segments: TranscriptFragment[] }) {
  const faces = useZoomFaces(agentId, segments.map((segment) => segment.speakerName));
  return (
    <ol aria-label="Meeting dialogue">
      {segments.map((segment, index) => {
        const agent = segment.speaker === 'agent';
        const name = agent ? agentName : segment.speakerName || 'Room';
        const picture = agent ? avatarUrl : segment.speakerName ? faces?.get(segment.speakerName) : zoomMark;
        return (
          <li key={`${segment.speaker}:${segment.speakerId ?? ''}:${segment.startMs}:${index}`} className="flex gap-2.5 px-1 py-1.5">
            <Avatar src={picture} name={name} color={agent ? color : undefined} size={36} />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="truncate type-ui font-semibold text-text">{name}</span>
                <time className="shrink-0 type-meta text-text-subtle" title="Time in the meeting">{transcriptTime(segment.startMs)}</time>
              </div>
              <p className="mt-0.5 whitespace-pre-wrap type-body text-text [overflow-wrap:anywhere]">{segment.text.trim()}</p>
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
  const color = useAgentColor(agentId);
  const query = useQuery({
    queryKey: ['agent', agentId, 'zoom', 'meeting', meetingId, 'live'],
    queryFn: () => fetchLiveZoomConversation(agentId, meetingId),
    refetchInterval: 1200,
    retry: false,
    gcTime: 0,
  });
  const lines = query.data?.segments ?? [];
  const speech = query.isError
    ? <p role="status" className="type-ui text-health-warn-ink">Reconnecting to live captions…</p>
    : lines.length
      ? <Speech {...speaker} agentId={agentId} color={color} segments={lines} />
      : <p className="type-ui text-text-muted">{query.isPending ? 'Connecting to live captions…' : 'Waiting for speech…'}</p>;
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
  const color = useAgentColor(agentId);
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
    <section aria-label="Meeting transcript">
      {partial && <p className="mb-3 type-ui text-text-muted">Partial transcript. Some speech may be missing.</p>}
      {query.isPending && <Working>Loading transcript…</Working>}
      {segments.length > 0 && <Speech {...speaker} agentId={agentId} color={color} segments={segments} />}
      {query.isError && (
        <LoadError onRetry={() => void (query.isFetchNextPageError ? query.fetchNextPage() : query.refetch())}>
          Couldn’t load this transcript.
        </LoadError>
      )}
      {query.data && segments.length === 0 && <Empty>No saved speech was available for this meeting.</Empty>}
      {query.hasNextPage && !query.isFetchNextPageError && (
        <Button variant="outline" size="row" className="mt-3" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {query.isFetchingNextPage ? 'Loading…' : 'Load more'}
        </Button>
      )}
    </section>
  );
}
