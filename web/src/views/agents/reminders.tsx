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

/** A stored "17:00" the way every other time on the page is written. */
function clock(time: string): string {
  const [hours, minutes] = time.split(':').map(Number);
  return new Date(2000, 0, 1, hours, minutes).toLocaleTimeString(undefined, CLOCK);
}

/** A repeat keeps its own clock. Say whose when it isn't the reader's. */
function zoneNote(timezone: string): string {
  if (timezone === HERE) return '';
  if (timezone === 'UTC') return ' UTC';
  return ` ${timezone.split('/').pop()!.replaceAll('_', ' ')} time`;
}

function dateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', ...CLOCK });
}

function every(minutes: number): string {
  const units = [
    [7 * 24 * 60, 'week'],
    [24 * 60, 'day'],
    [60, 'hour'],
    [1, 'minute'],
  ] as const;
  const [size, unit] = units.find(([length]) => minutes >= length && minutes % length === 0) ?? [1, 'minute'];
  const count = Math.max(1, Math.round(minutes / size));
  return count === 1 ? `Every ${unit}` : `Every ${count} ${unit}s`;
}

function dayNames(weekdays: string[]): string {
  const days = new Set(weekdays.map((day) => day.slice(0, 3).toLowerCase()));
  const weekend = ['sat', 'sun'].filter((day) => days.has(day)).length;
  if (days.size === 7) return 'Daily';
  if (days.size === 5 && weekend === 0) return 'Weekdays';
  if (days.size === 2 && weekend === 2) return 'Weekends';
  const names = [...days].map((day) => day.charAt(0).toUpperCase() + day.slice(1));
  return names.length === 1 ? `Every ${names[0]}` : names.join(', ');
}

function describeSchedule(schedule: ReminderSchedule, nextDueAt: string | undefined, now: Date): string {
  switch (schedule.kind) {
    case 'once': {
      if (!nextDueAt) return 'Once';
      const due = new Date(nextDueAt);
      const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      const day = [now, tomorrow].findIndex((date) => date.toDateString() === due.toDateString());
      if (day === -1) return dateTime(nextDueAt);
      return `${['Today', 'Tomorrow'][day]} at ${due.toLocaleTimeString(undefined, CLOCK)}`;
    }
    case 'interval':
      return every(Math.round(schedule.intervalMs / 60000));
    case 'windowed_interval':
      return (
        `${every(Math.round(schedule.intervalMs / 60000))}, ${dayNames(schedule.weekdays).toLowerCase()} ` +
        `${clock(schedule.windowStart)} to ${clock(schedule.windowEnd)}${zoneNote(schedule.timezone)}`
      );
    case 'daily':
      return `Daily at ${clock(schedule.time)}${zoneNote(schedule.timezone)}`;
    case 'weekly':
      return `${dayNames(schedule.weekdays)} at ${clock(schedule.time)}${zoneNote(schedule.timezone)}`;
  }
}

/** Always a distance: the date itself is already in the schedule line. */
function until(iso: string, now: Date): string {
  const days = Math.round((new Date(iso).getTime() - now.getTime()) / 86_400_000);
  return days >= 14 ? `in ${days} days` : formatRelativeShort(iso, now);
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

function Detail({ agentId, reminder }: { agentId: string; reminder: Reminder }) {
  const { preflight, preflightLastResult: check, provenance, firedCount, lastFiredAt } = reminder;
  return (
    <div className="space-y-4 pb-5 font-sans text-[13px] leading-5">
      <p className="max-w-prose whitespace-pre-wrap break-words leading-relaxed text-text-muted">
        {reminder.instructions}
      </p>
      {(preflight || lastFiredAt) && (
        <dl className="grid grid-cols-[6rem_1fr] gap-x-4 gap-y-1.5">
          {preflight && (
            <Fact label="Run only when">
              <span className="break-all font-mono text-[12px]">{preflight.command}</span>
            </Fact>
          )}
          {check && (
            <Fact label="Last check">
              <span className={check.status === 'errored' ? 'text-health-warn-ink' : undefined}>
                {PREFLIGHT_STATUS_LABEL[check.status]}
                {check.timedOut ? ', timed out' : check.exitCode !== undefined ? `, exit ${check.exitCode}` : ''}
              </span>
            </Fact>
          )}
          {lastFiredAt && (
            <Fact label="Fired">
              {firedCount > 1 ? `${firedCount} times, last ${dateTime(lastFiredAt)}` : dateTime(lastFiredAt)}
            </Fact>
          )}
        </dl>
      )}
      {(provenance || lastFiredAt) && (
        <div className="flex flex-wrap gap-x-5">
          {provenance && (
            <Link to={`/agents/${agentId}/channels?c=${encodeURIComponent(provenance.channelId)}`} className={DETAIL_LINK}>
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
  line,
  when,
  whenExact,
}: {
  agentId: string;
  reminder: Reminder;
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
          <span
            className={`font-serif text-[15px] leading-6 transition-colors group-focus-visible:underline ${
              past ? 'text-text-muted group-hover:text-text' : 'text-text'
            } ${open ? 'block break-words' : past ? 'block truncate' : 'line-clamp-3'}`}
          >
            {reminder.title}
          </span>
          {line && <span className="block font-sans text-[13px] leading-5 text-text-muted">{line}</span>}
        </span>
        {when && (
          <span title={whenExact} className="shrink-0 font-sans text-[13px] leading-5 tabular-nums text-text-muted">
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
      {open && <Detail agentId={agentId} reminder={reminder} />}
    </div>
  );
}

function ActiveRow({ agentId, reminder, now, waiting }: { agentId: string; reminder: Reminder; now: Date; waiting: boolean }) {
  const { nextDueAt, preflightError, schedule } = reminder;
  return (
    <ReminderRow
      agentId={agentId}
      reminder={reminder}
      line={
        <>
          {describeSchedule(schedule, nextDueAt, now)}
          {preflightError && <span className="ml-2 text-health-warn-ink">Check failed</span>}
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
          <p className="mb-6 font-sans text-[13px] leading-5 text-health-error">Couldn’t load reminders.</p>
        )}
        {reminders && (
          <Section title="Active" count={active.length}>
            {active.length === 0 ? (
              <p className="py-3 font-serif text-[15px] italic leading-6 text-text-subtle">No active reminders</p>
            ) : (
              <>
                {waiting && (
                  <p className="py-2 font-sans text-[13px] leading-5 text-text-muted">
                    {agentDisplayName(agent)} is off. Reminders wait until it is enabled again.
                  </p>
                )}
                <Rows>
                  {active.map((r) => (
                    <ActiveRow key={r.reminderId} agentId={agentId} reminder={r} now={now} waiting={waiting} />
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
