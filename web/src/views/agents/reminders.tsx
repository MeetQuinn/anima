import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { fetchAgentReminders } from '@/api/agents';
import { agentDisplayName } from '@/lib/agent-avatar';
import { queryKeys } from '@/lib/query-keys';
import { formatRelativeShort } from '@/lib/format';
import { useAgents } from '@/hooks/useAgentDirectory';
import { useNow } from '@/hooks/useNow';
import type { Reminder, ReminderSchedule } from '@shared/reminder';
import { Rows, Section } from './profile/Primitives';

// ── Reminders as a ledger ─────────────────────────────────────────────────────
//
// Task #99 shape: Active is the page's subject, Past is an archive. Both are the
// same row: the title, and on the right the one thing to scan for (when it goes
// off next, or how it ended). Active adds a line with its schedule. The rest
// (instructions, check, how often it fired) opens under the row. Real pools run
// 1-3 active against 40-60 past, so Past shows a recent window first.

/** How many past reminders show before the Show-all disclosure. */
const PAST_PREVIEW = 12;

const PREFLIGHT_STATUS_LABEL = {
  succeeded: 'Passed',
  declined: 'Not met',
  errored: 'Failed',
} as const;

const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const CLOCK = { hour: 'numeric', minute: '2-digit' } as const;

const WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function dateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', ...CLOCK });
}

/** Minutes past midnight, the way every other time on the page is written. */
function clock(minutes: number): string {
  return new Date(2000, 0, 1, 0, minutes).toLocaleTimeString(undefined, CLOCK);
}

function minutesOf(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

/** How far the reader's clock is ahead of a zone's at that moment, in minutes. */
function minutesAhead(timezone: string, at: Date): number {
  const wall = (timeZone: string) => new Date(at.toLocaleString('en-US', { timeZone })).getTime();
  return Math.round((wall(HERE) - wall(timezone)) / 60_000);
}

function every(minutes: number): string {
  const units = [
    [7 * 24 * 60, 'week'],
    [24 * 60, 'day'],
    [60, 'hour'],
    [1, 'minute'],
  ] as const;
  const [size, unit] = units.find(([length]) => minutes >= length && minutes % length === 0) ?? [
    1,
    'minute',
  ];
  const count = Math.max(1, Math.round(minutes / size));
  return count === 1 ? `Every ${unit}` : `Every ${count} ${unit}s`;
}

/** Weekdays in words, moved by whole days when the reader's date differs. */
function dayNames(weekdays: string[], shift: number): string {
  const days = weekdays
    .map((day) => (WEEK.indexOf(day.slice(0, 3).toLowerCase()) + shift + 7) % 7)
    .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  const names = days.map((day) => WEEK[day].charAt(0).toUpperCase() + WEEK[day].slice(1));
  const key = days.join('');
  if (days.length === 7) return 'Daily';
  if (key === '12345') return 'Weekdays';
  if (key === '60') return 'Weekends';
  if (days.length === 1) return `Every ${names[0]}`;
  // A run reads as a range, also when it passes the end of the week.
  const first = days.find((day) => !days.includes((day + 6) % 7));
  const last = days.find((day) => !days.includes((day + 1) % 7));
  if (days.length > 2 && days.filter((day) => !days.includes((day + 1) % 7)).length === 1) {
    return `${names[days.indexOf(first!)]} to ${names[days.indexOf(last!)]}`;
  }
  return names.join(', ');
}

/** The schedule on a clock `ahead` minutes ahead of the one it was set on. */
function describeRepeat(
  schedule: Exclude<ReminderSchedule, { kind: 'once' }>,
  ahead: number,
): string {
  if (schedule.kind === 'interval') return every(Math.round(schedule.intervalMs / 60_000));
  const windowed = schedule.kind === 'windowed_interval';
  const start = minutesOf(windowed ? schedule.windowStart : schedule.time) + ahead;
  const days =
    schedule.kind === 'daily' ? 'Daily' : dayNames(schedule.weekdays, Math.floor(start / 1440));
  if (!windowed) return `${days} at ${clock(start)}`;
  const when = /^(Daily|Weekdays|Weekends)$/.test(days)
    ? days.toLowerCase()
    : days.replace('Every ', '');
  return `${every(Math.round(schedule.intervalMs / 60_000))}, ${when} ${clock(start)} to ${clock(minutesOf(schedule.windowEnd) + ahead)}`;
}

/** When it goes off, on the reader's clock wherever it was set. */
function describeSchedule(
  schedule: ReminderSchedule,
  nextDueAt: string | undefined,
  now: Date,
): string {
  const due = nextDueAt ? new Date(nextDueAt) : undefined;
  if (schedule.kind === 'once') {
    if (!due) return 'Once';
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const day = [now, tomorrow].findIndex((date) => date.toDateString() === due.toDateString());
    if (day === -1) return dateTime(nextDueAt!);
    return `${['Today', 'Tomorrow'][day]} at ${due.toLocaleTimeString(undefined, CLOCK)}`;
  }
  // The next time decides summer or winter time.
  const at = due && due > now ? due : now;
  return describeRepeat(schedule, 'timezone' in schedule ? minutesAhead(schedule.timezone, at) : 0);
}

/** The schedule as it was set, when that was on another clock than the reader's. */
function setElsewhere(schedule: ReminderSchedule, now: Date): string | undefined {
  if (!('timezone' in schedule) || minutesAhead(schedule.timezone, now) === 0) return undefined;
  const zone =
    schedule.timezone === 'UTC'
      ? 'UTC'
      : `${schedule.timezone.split('/').pop()!.replaceAll('_', ' ')} time`;
  return `${describeRepeat(schedule, 0)}, ${zone}`;
}

/** Always a distance: the date itself is already in the schedule line. */
function until(iso: string, now: Date): string {
  const days = Math.round((new Date(iso).getTime() - now.getTime()) / 86_400_000);
  return days >= 14 ? `in ${days} days` : formatRelativeShort(iso, now);
}

/** Marks a reminder that runs a check first and wakes the agent only when it passes. */
function PreflightTag() {
  return (
    <span
      title="Runs a check first. The agent wakes only when it passes."
      className="shrink-0 rounded-sm bg-surface-hover px-1.5 font-sans text-[12px] leading-[18px] text-text-muted"
    >
      Preflight
    </span>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-text-muted">{label}</dt>
      <dd className="min-w-0 break-words text-text">{children}</dd>
    </>
  );
}

const DETAIL_LINK =
  'flex min-h-[44px] items-center text-text-muted underline decoration-text-subtle/40 underline-offset-2 transition-colors hover:text-text hover:decoration-text-muted md:min-h-0';

function Detail({ agentId, reminder, now }: { agentId: string; reminder: Reminder; now: Date }) {
  const { preflight, preflightLastResult: check, provenance, firedCount, lastFiredAt } = reminder;
  const original = setElsewhere(reminder.schedule, now);
  return (
    <div className="space-y-4 pb-5 font-sans text-[13px] leading-5">
      <p className="max-w-prose whitespace-pre-wrap break-words leading-relaxed text-text-muted">
        {reminder.instructions}
      </p>
      {(original || preflight || lastFiredAt) && (
        <dl className="grid grid-cols-[6rem_1fr] gap-x-4 gap-y-1.5">
          {original && <Fact label="Set for">{original}</Fact>}
          {preflight && (
            <Fact label="Preflight">
              <span className="break-all font-mono text-[12px]">{preflight.command}</span>
            </Fact>
          )}
          {check && (
            <Fact label="Last check">
              <span className={check.status === 'errored' ? 'text-health-warn-ink' : undefined}>
                {PREFLIGHT_STATUS_LABEL[check.status]}
                {check.timedOut
                  ? ', timed out'
                  : check.exitCode !== undefined
                    ? `, exit ${check.exitCode}`
                    : ''}
              </span>
            </Fact>
          )}
          {lastFiredAt && (
            <Fact label="Fired">
              {firedCount > 1
                ? `${firedCount} times, last ${dateTime(lastFiredAt)}`
                : dateTime(lastFiredAt)}
            </Fact>
          )}
        </dl>
      )}
      {(provenance || lastFiredAt) && (
        <div className="flex flex-wrap gap-x-5">
          {provenance && (
            <Link
              to={`/agents/${agentId}/channels?c=${encodeURIComponent(provenance.channelId)}`}
              className={DETAIL_LINK}
            >
              View conversation
            </Link>
          )}
          {lastFiredAt && (
            <Link to={`/agents/${agentId}/activity`} className={DETAIL_LINK}>
              View activity
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

function ReminderRow({
  agentId,
  reminder,
  now,
  line,
  when,
  whenExact,
}: {
  agentId: string;
  reminder: Reminder;
  now: Date;
  /** The schedule, under an active reminder's title. */
  line?: React.ReactNode;
  when?: string;
  whenExact?: string;
}) {
  const [open, setOpen] = useState(false);
  const past = reminder.status !== 'scheduled';
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className={`group relative flex w-full items-baseline text-left outline-none ${
          past ? 'flex-col py-2 md:flex-row md:gap-6' : 'gap-6 py-3'
        }`}
      >
        <span className="w-full min-w-0 flex-1">
          <span className="flex items-baseline gap-2.5">
            <span
              className={`min-w-0 font-serif text-[15px] leading-6 transition-colors group-focus-visible:underline ${
                past ? 'text-text-muted group-hover:text-text' : 'text-text'
              } ${open ? 'break-words' : past ? 'truncate' : 'line-clamp-3'}`}
            >
              {reminder.title}
            </span>
            {reminder.preflight && <PreflightTag />}
          </span>
          {line && (
            <span className="block font-sans text-[13px] leading-5 text-text-muted">{line}</span>
          )}
        </span>
        {when && (
          <span
            title={whenExact}
            className="shrink-0 font-sans text-[13px] leading-5 tabular-nums text-text-muted"
          >
            {when}
          </span>
        )}
        {/* Out in the margin, so the times end where the section rule ends. */}
        <ChevronDown
          strokeWidth={1.5}
          aria-hidden
          className={`absolute -right-5 size-3.5 text-text-subtle transition ${past ? 'top-[13px]' : 'top-[17px]'} ${
            open
              ? 'rotate-180'
              : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-50'
          }`}
        />
      </button>
      {open && <Detail agentId={agentId} reminder={reminder} now={now} />}
    </div>
  );
}

function ActiveRow({
  agentId,
  reminder,
  now,
  waiting,
}: {
  agentId: string;
  reminder: Reminder;
  now: Date;
  waiting: boolean;
}) {
  const { nextDueAt, preflightError, schedule } = reminder;
  return (
    <ReminderRow
      agentId={agentId}
      reminder={reminder}
      now={now}
      line={
        <>
          {describeSchedule(schedule, nextDueAt, now)}
          {preflightError && <span className="ml-2.5 text-health-warn-ink">Check failed</span>}
        </>
      }
      when={nextDueAt && !waiting ? until(nextDueAt, now) : undefined}
      whenExact={nextDueAt && dateTime(nextDueAt)}
    />
  );
}

function PastRow({ agentId, reminder, now }: { agentId: string; reminder: Reminder; now: Date }) {
  const when = reminder.cancelledAt ?? reminder.lastFiredAt ?? reminder.updatedAt;
  return (
    <ReminderRow
      agentId={agentId}
      reminder={reminder}
      now={now}
      when={`${reminder.status === 'cancelled' ? 'Canceled' : 'Fired'} ${formatRelativeShort(when, now)}`}
      whenExact={dateTime(when)}
    />
  );
}

export default function Reminders() {
  const containerRef = useRef<HTMLDivElement>(null);
  const { agentId } = useParams<{ agentId: string }>();
  const agent = useAgents().data?.find((candidate) => candidate.id === agentId);
  // Keyed by agent so switching agents re-collapses the archive without an
  // effect: the disclosure is only open for the agent it was opened on.
  const [showAllFor, setShowAllFor] = useState<string | null>(null);
  const showAllPast = showAllFor != null && showAllFor === agentId;

  // Reset scroll to top when switching agents.
  useEffect(() => {
    containerRef.current?.scrollTo(0, 0);
  }, [agentId]);

  // Tick every minute so relative timestamps stay fresh.
  const now = useNow();

  const { data: reminders, error } = useQuery({
    queryKey: queryKeys.agentReminders(agentId ?? ''),
    queryFn: () => fetchAgentReminders(agentId!),
    enabled: !!agentId,
  });

  const { active, past } = useMemo(() => {
    const all = reminders ?? [];
    return {
      active: all
        .filter((r) => r.status === 'scheduled')
        .sort((a, b) => (a.nextDueAt ?? a.updatedAt).localeCompare(b.nextDueAt ?? b.updatedAt)),
      past: all
        .filter((r) => r.status === 'fired' || r.status === 'cancelled')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    };
  }, [reminders]);

  if (!agentId) return null;

  // An agent that is off isn't woken: its reminders keep their time and wait.
  const waiting = agent?.enabled === false;
  const visiblePast = showAllPast ? past : past.slice(0, PAST_PREVIEW);

  return (
    <div
      ref={containerRef}
      className="bg-surface h-full overflow-y-auto px-6 py-8 md:px-10 md:py-10"
    >
      <div className="max-w-3xl">
        {error && (
          <p className="mb-6 font-sans text-[13px] leading-5 text-health-error">
            Couldn’t load reminders.
          </p>
        )}
        {reminders && (
          <Section title="Active" count={active.length}>
            {active.length === 0 ? (
              <p className="py-3 font-serif text-[15px] italic leading-6 text-text-subtle">
                No active reminders
              </p>
            ) : (
              <>
                {waiting && (
                  <p className="py-2 font-sans text-[13px] leading-5 text-text-muted">
                    {agentDisplayName(agent)} is off. Reminders wait until it is enabled again.
                  </p>
                )}
                <Rows>
                  {active.map((r) => (
                    <ActiveRow
                      key={r.reminderId}
                      agentId={agentId}
                      reminder={r}
                      now={now}
                      waiting={waiting}
                    />
                  ))}
                </Rows>
              </>
            )}
          </Section>
        )}

        {past.length > 0 && (
          <Section title="Past" count={past.length}>
            <Rows>
              {visiblePast.map((r) => (
                <PastRow key={r.reminderId} agentId={agentId} reminder={r} now={now} />
              ))}
            </Rows>
            {past.length > PAST_PREVIEW && (
              <button
                type="button"
                onClick={() => setShowAllFor(showAllPast ? null : agentId)}
                aria-expanded={showAllPast}
                className={`mt-3 font-sans text-[13px] leading-5 ${DETAIL_LINK}`}
              >
                {showAllPast ? 'Show fewer' : `Show all ${past.length}`}
              </button>
            )}
          </Section>
        )}
      </div>
    </div>
  );
}
