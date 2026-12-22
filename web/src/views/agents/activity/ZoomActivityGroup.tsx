import { useState } from 'react';
import { ArrowUpRight, Check, ChevronDown, ChevronRight, FileText, FileX2, Video, VideoOff } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { clockHM, dateTimeFull } from '@/lib/format';
import type { Step } from '@/lib/activity-timeline';
import { meetingDuration, meetingStates, transcriptLabel, zoomConversationId, type ZoomGroup, type ZoomTurn } from '@/lib/zoom-activity';
import { StepRow } from './AuditRows';
import { LiveZoomSpeech, ZoomTranscript } from '../conversation/ZoomTranscript';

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

function WorkItem({ turn }: { turn: ZoomTurn }) {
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
    <div className="flex items-start gap-3 py-1">
      <div className="pt-0.5"><EventTime at={turn.createdAt} /></div>
      <div className="min-w-0 flex-1">
        {request?.question && <p className="font-serif text-[14px] leading-relaxed text-text [overflow-wrap:anywhere]">{request.question}</p>}
        {request?.reply && (
          <p className="font-serif text-[14px] leading-relaxed text-text-muted [overflow-wrap:anywhere]">
            <span className="mr-2 font-sans text-[12px]">Prepared response</span>{request.reply}
          </p>
        )}
        {note && <p className="font-serif text-[14px] leading-relaxed text-text [overflow-wrap:anywhere]">{preview}{preview !== note && '…'}</p>}
        {state === 'result' && !request?.reply && !note && <p className="text-[12px] text-text-muted">Completed</p>}
        {state === 'unanswered' && <p className="text-[12px] text-health-warn-ink">No reply confirmed</p>}
        {state === 'cancel' && <p className="text-[12px] text-text-muted">Cancelled</p>}
        {(state === 'pending' || state === 'progress') && <p className="text-[12px] text-text-muted">In progress</p>}
        <Steps steps={note && preview === note ? steps.filter(step => step !== output) : steps} />
      </div>
    </div>
  );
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
  const [params] = useSearchParams();
  const conversation = new URLSearchParams({ c: zoomConversationId(meeting.id) });
  const team = params.get('team');
  if (team) conversation.set('team', team);
  const saved = ended && (meeting.transcript === 'saved' || meeting.transcript === 'partial');
  const working = turns.some(turn => turn.request?.state === 'pending' || turn.request?.state === 'progress');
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
            {ended ? meetingDuration(meeting.startedAt, meeting.endedAt) : meetingStates[meeting.state]}
            {count > 0 && <> · {count} task{count === 1 ? '' : 's'}</>}
          </p>
        )}
        {expanded && (
          <div className="mt-1">
            <div className="flex flex-wrap items-center gap-x-2 text-[12px] text-text-muted">
              {meeting.voiceConnectedAt && <Check className="size-4 text-health-ok" aria-hidden />}
              {ended ? meeting.voiceConnectedAt ? 'Joined · Voice connected' : 'Joined Zoom' : meetingStates[meeting.state]}
              {meeting.voiceConnectedAt && <EventTime at={meeting.voiceConnectedAt} />}
            </div>
            {!ended && meeting.state === 'speaking' && (
              <LiveZoomSpeech agentId={agentId} meetingId={meeting.id} agentName={agentName} compact />
            )}
            {working && (
              <p role="status" className="my-2 flex items-center gap-2 text-[12px] text-health-warn-ink">
                <span className="size-2 rounded-full bg-health-warn motion-safe:animate-pulse" />Working…
              </p>
            )}
            {(count > 0 || steps.length > 0) && (
              <details className="group/work mt-1" open={ended && !saved}>
                <summary className="inline-flex min-h-8 cursor-pointer list-none items-center gap-1 text-[12px] text-text-muted hover:text-accent [&::-webkit-details-marker]:hidden">
                  <ChevronRight className="size-3 group-open/work:rotate-90" aria-hidden />
                  {agentName}’s work{count > 0 && <> · {count} task{count === 1 ? '' : 's'}</>}
                </summary>
                <div className="mb-2 ml-1.5 space-y-1 border-l border-border-soft pl-3">
                  <Steps steps={steps} />
                  {turns.map(turn => <WorkItem key={turn.id} turn={turn} />)}
                </div>
              </details>
            )}
            {ended && (
              <div className="mt-2 flex items-center gap-2 text-[12px] text-text-muted">
                <VideoOff className="size-4 text-text-subtle" aria-hidden /> Left Zoom <EventTime at={meeting.endedAt} />
              </div>
            )}
          </div>
        )}
        {saved && <ZoomTranscript agentId={agentId} agentName={agentName} meeting={meeting} />}
        {expanded && (
          <Link to={`/agents/${agentId}/channels?${conversation}`}
            className="mt-1 inline-flex min-h-8 items-center gap-1 font-sans text-[12px] font-medium text-accent hover:underline">
            Open conversation <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        )}
      </div>
    </section>
  );
}
