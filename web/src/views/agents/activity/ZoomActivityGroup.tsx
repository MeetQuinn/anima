import { useState } from 'react';
import { AudioLines, Check, ChevronDown, ChevronRight, CornerDownRight, FileText, FileX2, Video, VideoOff } from 'lucide-react';
import type { MeetingActivitySummary, ZoomActivity } from '@shared/meeting';
import type { ZoomMeetingState } from '@shared/zoom';
import { clockHM, dateTimeFull } from '@/lib/format';
import type { Step } from '@/lib/activity-timeline';
import type { ZoomGroup, ZoomTurn } from '@/lib/zoom-activity';
import { StepRow } from './AuditRows';
import { ZoomTranscript } from './ZoomTranscript';

const states: Record<ZoomMeetingState, string> = {
  joining: 'Joining Zoom…',
  waiting_room: 'Waiting in the lobby',
  waiting_permission: 'Waiting for host permission',
  connecting: 'Connecting voice…',
  speaking: 'Joined · Voice connected',
  leaving: 'Leaving Zoom…',
  leave_failed: 'Could not confirm exit',
};

function transcriptLabel(meeting: ZoomActivity | MeetingActivitySummary) {
  if ('state' in meeting) return meeting.saveTranscript ? 'Transcript on' : 'Transcript off';
  return {
    not_saved: 'Transcript off', saved: 'Transcript saved',
    unavailable: 'Transcript unavailable', partial: 'Partial transcript',
  }[meeting.transcript];
}

function EventTime({ at }: { at: string }) {
  return <time dateTime={at} title={dateTimeFull(at)} className="font-mono text-[11px] text-text-subtle">{clockHM(at)}</time>;
}

function Steps({ steps }: { steps: Step[] }) {
  if (!steps.length) return null;
  return (
    <details className="group/steps min-w-0 basis-full">
      <summary className="inline-flex min-h-8 cursor-pointer list-none items-center gap-1 rounded-sm font-sans text-[11px] font-medium text-text-subtle hover:text-accent focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3 group-open/steps:rotate-90" aria-hidden />
        {steps.length} {steps.length === 1 ? 'step' : 'steps'}
      </summary>
      <div className="min-w-0 border-l border-border-soft pl-1 sm:pl-2">
        {steps.map(step => <StepRow key={step.activity.activityId} item={step} time={clockHM(step.timestamp)} />)}
      </div>
    </details>
  );
}

function Request({ turn, agentName }: { turn: ZoomTurn; agentName: string }) {
  const { request, steps } = turn;
  const state = request?.state;
  // When speech isn't available, surface the agent's existing activity note.
  // Never substitute a tool result or present this as words heard in the room.
  const output = !request?.question && !request?.reply
    ? steps.filter(step => step.activity.type === 'agent.text').at(-1)
    : undefined;
  const text = output?.activity.payload?.text;
  const note = typeof text === 'string' ? text.trim() : '';
  const preview = Array.from(note).slice(0, 280).join('');
  return (
    <div className="relative min-w-0">
      <AudioLines className="absolute -left-8 top-0.5 size-4 bg-surface text-blue-600 ring-4 ring-surface dark:text-blue-400" aria-hidden />
      <div className="flex flex-wrap items-center gap-x-2 font-sans text-[12px] text-text-muted">
        <span className="font-medium">Meeting request</span>
        <EventTime at={turn.createdAt} />
      </div>
      {request?.question && <p className="mt-1 whitespace-pre-wrap font-serif text-[15px] leading-relaxed text-text [overflow-wrap:anywhere]">{request.question}</p>}
      {state === 'result' && (
        <div className="mt-2 flex items-start gap-2">
          <CornerDownRight className="mt-0.5 size-4 shrink-0 text-text-subtle" aria-hidden />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 font-sans">
              <strong className="text-[13px] font-semibold text-text [overflow-wrap:anywhere]">{agentName}</strong>
              <span className="inline-flex items-center gap-1 text-[12px] text-health-ok" title="Delivered to the voice session. Spoken wording may differ.">
                <Check className="size-3.5" aria-hidden /> Reply ready
              </span>
            </div>
            {request?.reply && <p className="mt-0.5 whitespace-pre-wrap font-serif text-[14px] leading-relaxed text-text-muted [overflow-wrap:anywhere]">{request.reply}</p>}
          </div>
        </div>
      )}
      {(state === 'pending' || state === 'progress') && (
        <div className="mt-1 flex items-center gap-2 font-sans text-[12px] font-medium text-health-warn-ink" role="status">
          <span className="size-2 rounded-full bg-health-warn motion-safe:animate-pulse" />
          {state === 'progress' ? 'In progress…' : 'Working…'}
        </div>
      )}
      {state === 'unanswered' && <p className="mt-1 font-sans text-[12px] text-health-warn-ink">No reply confirmed</p>}
      {state === 'cancel' && <p className="mt-1 font-sans text-[12px] text-text-muted">Request cancelled</p>}
      {note && (
        <p className="mt-1 font-serif text-[14px] leading-relaxed text-text [overflow-wrap:anywhere]">
          <span className="mr-2 font-sans text-[12px] text-text-muted">{agentName}’s note</span>
          {preview}{preview !== note && '…'}
        </p>
      )}
      <Steps steps={note && preview === note ? steps.filter(step => step !== output) : steps} />
    </div>
  );
}

function duration(start: string, end: string) {
  const seconds = Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 1000));
  return seconds < 60 ? `${seconds} sec` : `${Math.floor(seconds / 60)} min ${seconds % 60} sec`;
}

export function ZoomActivityGroup({ group, agentId, agentName = 'Anima' }: {
  group: ZoomGroup; agentId: string; agentName?: string;
}) {
  const { meeting, turns, steps } = group;
  const ended = 'endedAt' in meeting;
  const [expanded, setExpanded] = useState(!ended);
  const label = transcriptLabel(meeting);
  const TranscriptIcon = label === 'Transcript off' ? FileX2 : FileText;
  const title = meeting.title || 'Zoom meeting';
  const count = turns.length;
  return (
    <section className="my-5 flex gap-2.5 px-1 font-sans" aria-label={title}>
      <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-[#2876eb] text-white" aria-hidden>
        <Video className="size-5 fill-current" />
      </span>
      <div className="min-w-0 flex-1">
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
          className="group flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded text-left focus-visible:outline-accent">
          <strong className="text-[14px] font-semibold text-text [overflow-wrap:anywhere] group-hover:text-accent">
            {title !== 'Zoom meeting' && <span className="mr-1 text-[12px] font-medium text-text-muted">Zoom </span>}{title}
          </strong>
          <span className="inline-flex items-center gap-1 text-[11px] text-text-subtle">
            <EventTime at={meeting.startedAt} />
            {ended && <>– <EventTime at={meeting.endedAt} /></>}
          </span>
          <span className="inline-flex items-center gap-1.5 text-[12px] text-text-subtle sm:ml-auto">
            <TranscriptIcon className="size-3.5" aria-hidden />{label}
          </span>
          <ChevronDown className={`size-3.5 text-text-muted transition-transform ${expanded ? '' : '-rotate-90'}`} aria-hidden />
        </button>
        {!expanded && (
          <p className="mt-1 text-[12px] text-text-muted">
            {ended ? duration(meeting.startedAt, meeting.endedAt) : states[meeting.state]}
            {count > 0 && <> · {count} meeting request{count === 1 ? '' : 's'}</>}
          </p>
        )}
        {expanded && (
          <div className="mt-1">
            <div className="flex flex-wrap items-center gap-x-2 text-[12px] text-text-muted">
              {meeting.voiceConnectedAt && <Check className="size-4 text-health-ok" aria-hidden />}
              {ended ? meeting.voiceConnectedAt ? 'Joined · Voice connected' : 'Joined Zoom' : states[meeting.state]}
              {meeting.voiceConnectedAt && <EventTime at={meeting.voiceConnectedAt} />}
            </div>
            <Steps steps={steps} />
            {(count > 0 || ended) && (
              <div className="ml-[7px] space-y-4 border-l border-border-soft pl-[23px] pt-4">
                {turns.map(turn => <Request key={turn.id} turn={turn} agentName={agentName} />)}
                {ended && (
                  <div className="relative flex items-center gap-2 text-[12px] text-text-muted">
                    <VideoOff className="absolute -left-8 size-4 bg-surface text-text-subtle ring-4 ring-surface" aria-hidden />
                    Left Zoom <EventTime at={meeting.endedAt} />
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {ended && (meeting.transcript === 'saved' || meeting.transcript === 'partial') &&
          <ZoomTranscript agentId={agentId} agentName={agentName} meeting={meeting} />}
      </div>
    </section>
  );
}
