import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { Button, Pressable } from '@/components/ui/button';
import { Turn } from '@/components/ui/disclosure';
import { linkVariants } from '@/components/ui/link';
import { Empty, InlineError } from '@/components/ui/notice';
import { List, Section } from '@/components/ui/rows';
import { Tag } from '@/components/ui/tag';
import { fetchAgentReminders } from '@/api/agents';
import { agentDisplayName } from '@/lib/agent-avatar';
import { queryKeys } from '@/lib/query-keys';
import { formatRelativeShort } from '@/lib/format';
import { useAgents } from '@/hooks/useAgentDirectory';
import { useNow } from '@/hooks/useNow';
import type { Reminder } from '@shared/reminder';
import { dateTime, describeSchedule, setElsewhere } from './reminder-schedule';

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

const detailLink = linkVariants({ className: 'flex min-h-11 items-center text-text-muted md:min-h-0' });

function Detail({ agentId, reminder, now }: { agentId: string; reminder: Reminder; now: Date }) {
  const { preflight, preflightLastResult: check, provenance, firedCount, lastFiredAt } = reminder;
  const original = setElsewhere(reminder.schedule, reminder.nextDueAt, now);
  return (
    <div className="space-y-4 pb-5 type-ui">
      <p className="max-w-prose whitespace-pre-wrap break-words text-text-muted">
        {reminder.instructions}
      </p>
      {(original || preflight || check || lastFiredAt) && (
        <dl className="grid grid-cols-[6rem_1fr] gap-x-4 gap-y-1.5">
          {original && <Fact label="Set for">{original}</Fact>}
          {preflight && (
            <Fact label="Preflight">
              <span className="break-all type-code">{preflight.command}</span>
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
              className={detailLink}
            >
              View conversation
            </Link>
          )}
          {lastFiredAt && (
            <Link to={`/agents/${agentId}/activity`} className={detailLink}>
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
    <li>
      <Pressable
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className={`group relative flex w-full items-baseline ${
          past ? 'flex-col py-2 md:flex-row md:gap-6' : 'gap-6 py-3'
        }`}
      >
        <span className="w-full min-w-0 flex-1">
          <span className="flex items-baseline gap-2.5">
            <span
              className={`min-w-0 type-name transition-colors ${
                past ? 'text-text-muted group-hover:text-text' : 'text-text'
              } ${open ? 'break-words' : past ? 'truncate' : 'line-clamp-3'}`}
            >
              {reminder.title}
            </span>
            {reminder.preflight && (
              <span title="Runs a check first. The agent wakes only when it passes." className="shrink-0">
                <Tag>Preflight</Tag>
              </span>
            )}
          </span>
          {line && (
            <span className="block type-ui text-text-muted">{line}</span>
          )}
        </span>
        {when && (
          <span
            title={whenExact}
            className="shrink-0 type-ui tabular-nums text-text-muted"
          >
            {when}
          </span>
        )}
        {/* Out in the margin, so the times end where the section rule ends. */}
        <Turn
          open={open}
          after
          className={`absolute -right-5 ${past ? 'top-3.25' : 'top-4.25'} ${
            open
              ? ''
              : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-50'
          }`}
        />
      </Pressable>
      {open && <Detail agentId={agentId} reminder={reminder} now={now} />}
    </li>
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
          <InlineError className="mb-6">Couldn’t load reminders.</InlineError>
        )}
        {reminders && (
          <Section title="Active" count={active.length}>
            {active.length === 0 ? (
              <Empty className="py-3">No active reminders</Empty>
            ) : (
              <>
                {waiting && (
                  <p className="py-2 type-ui text-text-muted">
                    {agentDisplayName(agent)} is off. Reminders wait until it is enabled again.
                  </p>
                )}
                <List>
                  {active.map((r) => (
                    <ActiveRow
                      key={r.reminderId}
                      agentId={agentId}
                      reminder={r}
                      now={now}
                      waiting={waiting}
                    />
                  ))}
                </List>
              </>
            )}
          </Section>
        )}

        {past.length > 0 && (
          <Section title="Past" count={past.length}>
            <List>
              {visiblePast.map((r) => (
                <PastRow key={r.reminderId} agentId={agentId} reminder={r} now={now} />
              ))}
            </List>
            {past.length > PAST_PREVIEW && (
              <Button
                variant="outline"
                size="row"
                onClick={() => setShowAllFor(showAllPast ? null : agentId)}
                aria-expanded={showAllPast}
                className="mt-4"
              >
                {showAllPast ? 'Show fewer' : `Show all ${past.length}`}
              </Button>
            )}
          </Section>
        )}
      </div>
    </div>
  );
}
