import { memo, useState } from 'react';
import { activityRow, activityIsFailure } from '@/lib/activities';
import { emojiGlyph, replaceEmojiShortcodes } from '@/lib/emoji';
import { clockHM } from '@/lib/format';
import { Row, SurfaceText, COLOR_OUTBOUND } from './Row';
import type { ActivityFeedItem, SubagentStream } from '@/lib/activity-feed';
import { shortenModelLabel, subagentDelegationLabel } from '@/lib/activity-feed';
import type { Activity as ActivityRecord } from '@shared/activity';
import { ChevronRight } from 'lucide-react';
import { MessageOutRow, FileOutRow } from './MessageRows';
import { SystemEventRow } from '@/components/TimelineRows';

// ---------------------------------------------------------------------------
// Reaction row
// ---------------------------------------------------------------------------

export function ReactOutRow({
  item,
  time,
}: {
  item: Extract<ActivityFeedItem, { kind: 'reaction-out' }>;
  time: string;
}) {
  // React is outbound voice (we wrote it → accent dot) but a lighter weight
  // than message/file. No margin pull-rule — that's reserved for message/file.
  // Chrome register at small size keeps it as a byline trace, not a tool
  // ledger entry. Render the actual Unicode glyph next to the verb so the
  // user can see _what_ was reacted with; glyph primary, name via title hover.
  // Workspace-custom emoji have no Unicode equivalent → fall back to the
  // `:name:` mono form rather than rendering nothing.
  const verb = item.action === 'added' ? 'Reacted' : 'Removed reaction';
  const glyph = emojiGlyph(item.emoji);
  return (
    <Row
      time={time}
      dotColor={COLOR_OUTBOUND}
      register="chrome"
      title={
        <span className="inline-flex items-baseline gap-2">
          <span>{verb}</span>
          {item.emoji &&
            (glyph ? (
              <span
                className="text-[14px] leading-none normal-case"
                title={item.emoji}
                aria-label={item.emoji}
              >
                {glyph}
              </span>
            ) : (
              <span
                className="font-mono text-[11px] tracking-normal text-text normal-case"
                title={item.emoji}
              >
                :{item.emoji}:
              </span>
            ))}
        </span>
      }
      secondary={
        <span className="inline-flex items-center gap-2">
          <SurfaceText chip={item.surface} />
          {item.noop && (
            <span className="chrome text-[10px] text-text-subtle">
              {item.action === 'added' ? 'already present' : 'not present'}
            </span>
          )}
        </span>
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Tool step row
// ---------------------------------------------------------------------------

/** Extract a one-line preview from output text: first non-empty line, whitespace-collapsed. */
function outputLinePreview(text: string): string {
  const line =
    text
      .split('\n')
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .find((l) => l.length > 0) ?? '';
  // Strip common markdown markers so preview reads as plain prose.
  return line.replace(/\*{1,3}|_{1,3}|`+|~~|^#+\s*/g, '').trim();
}

type StepItem = Extract<ActivityFeedItem, { kind: 'step' }>;

// Step items are rebuilt (new wrapper objects) every time the activity feed
// changes, but the activity RECORDS inside them keep identity across polls
// (structural sharing in the query cache). Compare on what the row actually
// renders from — the record, the time label, and the subagent stream shape —
// so a poll that appends one event re-renders one row, not two thousand.
function sameSubagentStreams(
  a: SubagentStream[] | undefined,
  b: SubagentStream[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const sa = a[i]!;
    const sb = b[i]!;
    if (sa.subRunId !== sb.subRunId || sa.items.length !== sb.items.length) return false;
    for (let j = 0; j < sa.items.length; j += 1) {
      const ia = sa.items[j]!;
      const ib = sb.items[j]!;
      if (ia.kind !== ib.kind) return false;
      if (ia.kind === 'step' && ib.kind === 'step') {
        if (ia.activity !== ib.activity) return false;
      } else if (ia.timestamp !== ib.timestamp) return false;
    }
  }
  return true;
}

export function stepRowPropsEqual(
  prev: { item: StepItem; time: string },
  next: { item: StepItem; time: string },
): boolean {
  return (
    prev.time === next.time &&
    prev.item.activity === next.item.activity &&
    sameSubagentStreams(prev.item.subagentStreams, next.item.subagentStreams)
  );
}

export const StepRow = memo(StepRowImpl, stepRowPropsEqual);

function StepRowImpl({ item, time }: { item: StepItem; time: string }) {
  const [streamsOpen, setStreamsOpen] = useState(false);
  const row = activityRow(item.activity);
  // Unknown activity types have no useful mapping — suppress entirely rather
  // than rendering an opaque placeholder row (round-2 item 2).
  if (row.kind === 'unknown') return null;
  const failed = activityIsFailure(item.activity);
  const hasSubagents = !!item.subagentStreams?.length;
  const totalChildSteps = item.subagentStreams
    ? item.subagentStreams.reduce((n, s) => n + s.items.length, 0)
    : 0;

  // For output rows (agent.text / runtime.output): collapse to a single-line
  // preview by extracting the first non-empty line with whitespace normalised.
  // This prevents the 280-char secondary from wrapping to multiple lines in the
  // flex-wrap title row. The full content is preserved in expandableBody.full.
  const isOutput = row.kind === 'output';
  const fullText = row.targetFull ?? row.target ?? '';
  const previewText = isOutput ? outputLinePreview(fullText) : null;
  // Needs expand when: multiline, or first line isn't the entire content.
  const outputNeedsExpand = isOutput && !!fullText && (
    fullText.includes('\n') ||
    fullText.trim() !== previewText
  );

  // For the "Delegated to subagent" row the tool payload carries no target, so
  // surface which subagent type + model the parent delegated to (e.g.
  // "Explore · Haiku"), derived from the attached subagent streams.
  const delegationLabel = hasSubagents
    ? subagentDelegationLabel(item.subagentStreams!)
    : undefined;
  const secondaryText = isOutput ? previewText : (row.target ?? delegationLabel);
  const secondary = (
    <span className="inline-flex min-w-0 items-center gap-2 overflow-hidden">
      {secondaryText ? (
        <span className="chrome min-w-0 truncate text-[11px] tracking-normal text-text-subtle normal-case">
          {replaceEmojiShortcodes(secondaryText)}
        </span>
      ) : null}
      {hasSubagents && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            setStreamsOpen((v) => !v);
          }}
          className="inline-flex shrink-0 items-center gap-0.5 chrome text-[10px] uppercase tracking-[0.1em] text-accent hover:text-accent/80 focus-visible:outline-none"
          aria-expanded={streamsOpen}
          aria-label={streamsOpen ? 'Collapse subagent steps' : 'Expand subagent steps'}
        >
          <ChevronRight
            className={[
              'h-2.5 w-2.5 transition-transform',
              streamsOpen ? 'rotate-90' : '',
            ].join(' ')}
            aria-hidden
          />
          {item.subagentStreams!.length > 1
            ? `${item.subagentStreams!.length} subagents`
            : `${totalChildSteps} step${totalChildSteps !== 1 ? 's' : ''}`}
        </button>
      )}
    </span>
  );

  const full = isOutput ? (fullText || undefined) : (row.targetFull ?? row.target);
  const expandableBody = full
    ? {
        full: (
          <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-[1.55] text-text-muted">
            {replaceEmojiShortcodes(full)}
          </pre>
        ),
        upstreamTruncated: isOutput ? outputNeedsExpand : !!row.targetFull,
      }
    : undefined;

  return (
    <div>
      <Row
        time={time}
        dotColor={row.color}
        register="chrome"
        failed={failed}
        title={row.title}
        secondary={secondary}
        expandableBody={expandableBody}
        measureKey={secondaryText ?? ''}
      />
      {hasSubagents && streamsOpen && (
        <SubagentStreams
          streams={item.subagentStreams!}
          multipleStreams={item.subagentStreams!.length > 1}
        />
      )}
    </div>
  );
}

// A read or change through the Linear API. It sits among the other steps; what
// went wrong, or was never confirmed, is said on the row itself.
const LINEAR_TROUBLE: Partial<Record<LinearItem['api']['state'], string>> = {
  failed: 'Failed, outcome unknown', 'not-sent': 'Not sent', unsuccessful: 'Unsuccessful', unconfirmed: 'Change not confirmed',
};
type LinearItem = Extract<ActivityFeedItem, { kind: 'linear-api' }>;

export function LinearStepRow({ item, time }: { item: LinearItem; time: string }) {
  const { api } = item;
  const trouble = api.state === 'failed' && api.operation === 'query' ? 'Read failed' : LINEAR_TROUBLE[api.state];
  const text = [api.label, api.detail, trouble].filter(Boolean).join(' · ');
  return (
    <Row
      time={time}
      dotColor="var(--color-activity-tool)"
      register="chrome"
      failed={!!trouble && api.state !== 'unconfirmed'}
      title="Linear"
      secondary={<span className="chrome min-w-0 truncate text-[11px] tracking-normal text-text-subtle normal-case">{text}</span>}
      expandableBody={{
        full: (
          <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-[1.55] text-text-muted">
            {[text, [api.operation, ...api.fields].join(' '), api.result].join('\n')}
          </pre>
        ),
        // The one line never shows the operation or its outcome, so there is always more.
        upstreamTruncated: true,
      }}
      measureKey={text}
    />
  );
}

// ---------------------------------------------------------------------------
// Subagent nested timeline
// ---------------------------------------------------------------------------

function SubagentStreams({
  streams,
  multipleStreams,
}: {
  streams: SubagentStream[];
  multipleStreams: boolean;
}) {
  return (
    <div className="ml-[2.5rem] mt-0.5 mb-2 border-l-2 border-spine-border/40 pl-3 md:ml-[3.5rem]">
      {streams.map((stream) => (
        <SubagentStreamSection
          key={stream.subRunId}
          stream={stream}
          showHeader={multipleStreams}
        />
      ))}
    </div>
  );
}

export function SubagentStreamSection({
  stream,
  showHeader,
}: {
  stream: SubagentStream;
  showHeader: boolean;
}) {
  const label = [stream.name, stream.role, shortenModelLabel(stream.model)]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="py-0.5">
      {showHeader && label && (
        <span className="chrome block mb-0.5 text-[10px] uppercase tracking-[0.12em] text-text-subtle">
          {label}
        </span>
      )}
      {stream.items.map((child, i) => {
        const t = clockHM(child.timestamp);
        if (child.kind === 'message-out')
          return <MessageOutRow key={i} item={child} time={t} />;
        if (child.kind === 'linear-api')
          return <LinearStepRow key={i} item={child} time={t} />;
        if (child.kind === 'file-out')
          return <FileOutRow key={i} item={child} time={t} agentId="" />;
        if (child.kind === 'reaction-out')
          return <ReactOutRow key={i} item={child} time={t} />;
        if (child.kind === 'system-event')
          return <SystemEventRow key={i} item={child} />;
        if (child.kind === 'step') {
          const row = activityRow(child.activity);
          if (row.kind === 'unknown') return null;
          const failed = activityIsFailure(child.activity);
          const secondary = row.target ? (
            <span className="chrome min-w-0 truncate text-[11px] tracking-normal text-text-subtle normal-case">
              {replaceEmojiShortcodes(row.target)}
            </span>
          ) : undefined;
          const full = row.targetFull ?? row.target;
          const expandableBody = full
            ? {
                full: (
                  <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-[1.55] text-text-muted">
                    {replaceEmojiShortcodes(full)}
                  </pre>
                ),
                upstreamTruncated: !!row.targetFull,
              }
            : undefined;
          return (
            <Row
              key={i}
              time={t}
              dotColor={row.color}
              register="chrome"
              failed={failed}
              title={row.title}
              secondary={secondary}
              expandableBody={expandableBody}
              measureKey={row.target ?? ''}
            />
          );
        }
        return null;
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Working indicator
// ---------------------------------------------------------------------------

// Live working indicator — rendered at the bottom of the stream while an item
// is active. Pulsing amber dot so the user can tell "it's doing something"
// without mistaking the static label for a frozen UI. Two states:
//   Working… — a tool call has started and hasn't completed yet
//   Thinking… — no open tool call; the model is generating
// State is proxied from the type of the most recent activity in the current
// item. ~100ms lag from the SSE debounce is fine (iris approval).
export function WorkingIndicator({
  latestActivity,
  time,
}: {
  latestActivity: ActivityRecord | undefined;
  time?: string;
}) {
  const isWorking = latestActivity?.type === 'tool.call.started';
  const label = isWorking ? 'Working' : 'Thinking';
  // Align the live pulse to the tool-step rows: the same Row grid (time in the
  // first column, pulse in the dot column, label in the content column). The
  // timestamp anchors it to the time rail so it reads as a real timeline entry
  // rather than a floating label. When the caller wraps this in the step gutter
  // + lane (a step already exists this turn), the pulse continues the step lane
  // and "Thinking…" lines up under the streaming step titles. Before any step
  // exists the caller renders it unwrapped, so it sits at the top-level rail
  // with its time aligned to the message/step time column instead of dangling
  // in an empty lane.
  return (
    <div className="grid grid-cols-[2.5rem_0.75rem_minmax(0,1fr)] items-baseline gap-2 py-2 pr-2 md:grid-cols-[3.5rem_0.75rem_minmax(0,1fr)] md:gap-3 md:py-2.5 md:pr-3">
      <span className="text-right font-mono text-[10px] leading-6 text-text-subtle md:text-[11px]">
        {time}
      </span>
      <span className="flex h-6 items-center self-start" aria-hidden>
        <span
          className="inline-block h-2 w-2 animate-pulse rounded-full"
          style={{ background: 'var(--color-health-warn)' }}
        />
      </span>
      <div className="leading-6">
        <span className="chrome text-[11px] font-medium uppercase tracking-[0.12em] text-text-muted">
          {label}…
        </span>
      </div>
    </div>
  );
}
