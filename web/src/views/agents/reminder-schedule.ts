import type { ReminderSchedule } from '@shared/reminder';

// A reminder's schedule in words, on the reader's own clock wherever it was set.

const CLOCK = { hour: 'numeric', minute: '2-digit' } as const;

const WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export function dateTime(iso: string): string {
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

/** What a zone's clock reads at that moment, as minutes that can be compared across zones. */
function wallMinutes(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(at);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)!.value);
  return (
    Date.UTC(read('year'), read('month') - 1, read('day'), read('hour'), read('minute')) / 60_000
  );
}

/** How far the reader's clock is ahead of the schedule's, in minutes. */
function minutesAhead(
  schedule: ReminderSchedule,
  nextDueAt: string | undefined,
  now: Date,
): number {
  if (!('timezone' in schedule)) return 0;
  const here = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  // The next time decides summer or winter time.
  const due = nextDueAt ? new Date(nextDueAt) : now;
  const at = due > now ? due : now;
  return wallMinutes(here, at) - wallMinutes(schedule.timezone, at);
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
  const days = [...new Set(weekdays)]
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
export function describeSchedule(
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
  return describeRepeat(schedule, minutesAhead(schedule, nextDueAt, now));
}

/** The schedule as it was set, when that was on another clock than the reader's. */
export function setElsewhere(
  schedule: ReminderSchedule,
  nextDueAt: string | undefined,
  now: Date,
): string | undefined {
  if (!('timezone' in schedule) || minutesAhead(schedule, nextDueAt, now) === 0) return undefined;
  const zone =
    schedule.timezone === 'UTC'
      ? 'UTC'
      : `${schedule.timezone.split('/').pop()!.replaceAll('_', ' ')} time`;
  return `${describeRepeat(schedule, 0)}, ${zone}`;
}
