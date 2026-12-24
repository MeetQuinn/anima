import { ChevronLeft, FileText } from 'lucide-react';
import zoomMark from '@/assets/connections/zoom.svg';
import type { ZoomConversation } from '@shared/meeting';
import { DayDivider } from '@/components/TimelineRows';
import { clockHM, dateTimeFull } from '@/lib/format';
import { meetingDuration, meetingStates, transcriptLabel } from '@/lib/zoom-activity';
import { LiveZoomSpeech, ZoomTranscript } from '../conversation/ZoomTranscript';

export function ZoomConversationPane({ agentId, agentName, avatarUrl, meeting, onBack }: {
  agentId: string; agentName: string; avatarUrl?: string; meeting: ZoomConversation; onBack: () => void;
}) {
  const ended = 'endedAt' in meeting;
  const hasTranscript = ended && (meeting.transcript === 'saved' || meeting.transcript === 'partial');
  const reader = { agentId, agentName, avatarUrl };
  return (
    <div className="flex h-full min-w-0 flex-col bg-surface">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border-soft px-4 md:h-11 md:px-6">
        <button type="button" onClick={onBack} aria-label="Back to channel list"
          className="-ml-2 grid size-11 shrink-0 place-items-center text-text-muted hover:text-text md:hidden">
          <ChevronLeft className="size-5" aria-hidden />
        </button>
        <img src={zoomMark} alt="Zoom" className="size-5 shrink-0 rounded" />
        <span role="heading" aria-level={2} className="min-w-0 flex-1 truncate font-sans text-[13px] font-medium text-text">{meeting.title || "Zoom meeting"}</span>
        <span className="shrink-0 font-sans text-[11px] text-text-muted">{transcriptLabel(meeting)}</span>
      </div>
      <div className="shrink-0 px-4 pb-5 md:px-6">
        <DayDivider iso={meeting.startedAt} />
        <div className="flex flex-wrap items-center justify-center gap-x-2 text-center font-sans text-[12px] text-text-muted">
          <span>{ended ? 'Zoom meeting' : meetingStates[meeting.state]}</span>
          <span className="text-[11px] text-text-subtle" title={dateTimeFull(meeting.startedAt)}>
            {clockHM(meeting.startedAt)}{ended && <> – {clockHM(meeting.endedAt)}</>}
          </span>
        </div>
      </div>
      {ended ? (
        hasTranscript ? (
          <div className="overflow-y-auto px-4 pb-7 md:px-6">
            <ZoomTranscript {...reader} meeting={meeting} />
          </div>
        ) : (
          <div className="mx-auto max-w-sm px-4 pt-8 text-center text-text-muted">
            <FileText aria-hidden className="mx-auto mb-3 size-6 text-text-subtle" />
            <p className="font-sans text-[14px] font-medium text-text">
              {agentName} was on Zoom for {meetingDuration(meeting.startedAt, meeting.endedAt)}
            </p>
            <p className="mt-2 font-serif text-[14px] leading-relaxed">
              {meeting.transcript === 'not_saved'
                ? 'This earlier meeting did not retain a transcript.'
                : 'No transcript was available when this meeting ended.'}
            </p>
          </div>
        )
      ) : meeting.state === 'speaking' && (
        <LiveZoomSpeech {...reader} meetingId={meeting.id} />
      )}
    </div>
  );
}
