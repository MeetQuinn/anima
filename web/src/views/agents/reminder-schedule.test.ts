import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReminderSchedule } from '@shared/reminder';
import { describeSchedule, setElsewhere } from './reminder-schedule';

const weekly = (weekdays: string[], time: string, timezone: string) =>
  ({ kind: 'weekly', repeatRule: '', time, timezone, weekdays }) as ReminderSchedule;
const daily = (time: string, timezone: string) =>
  ({ kind: 'daily', repeatRule: '', time, timezone }) as ReminderSchedule;
const plain = (text: string | undefined) => text?.replaceAll('\u202f', ' ');

function read(reader: string, schedule: ReminderSchedule, due: string, now = due) {
  vi.stubEnv('TZ', reader);
  return {
    line: plain(describeSchedule(schedule, due, new Date(now))),
    original: plain(setElsewhere(schedule, due, new Date(now))),
  };
}

afterEach(() => vi.unstubAllEnvs());

describe("a schedule on the reader's clock", () => {
  // Each moment lies within hours of the reader's clocks changing.
  it.each([
    ['America/Los_Angeles', daily('10:30', 'Asia/Shanghai'), '2026-03-08T02:30:00Z', '6:30 PM'],
    ['America/Los_Angeles', daily('03:30', 'America/New_York'), '2026-03-08T07:30:00Z', '11:30 PM'],
    ['Europe/London', daily('01:30', 'UTC'), '2026-03-29T01:30:00Z', '2:30 AM'],
    ['America/New_York', daily('06:30', 'UTC'), '2026-11-01T06:30:00Z', '1:30 AM'],
  ])('%s reads the right time on the day its clocks change', (reader, schedule, due, time) => {
    expect(read(reader, schedule, due).line).toBe(`Daily at ${time}`);
  });

  it('goes by the next time, in the line and in the original', () => {
    const today = '2026-03-28T12:00:00Z';
    expect(read('Europe/London', daily('09:00', 'UTC'), '2026-03-29T09:00:00Z', today)).toEqual({
      line: 'Daily at 10:00 AM',
      original: 'Daily at 9:00 AM, UTC',
    });
  });

  it('moves the weekdays with the date', () => {
    const due = '2026-06-15T21:00:00Z';
    const schedule = weekly(['mon', 'tue', 'wed', 'thu', 'fri'], '17:00', 'America/New_York');
    expect(read('Asia/Shanghai', schedule, due)).toEqual({
      line: 'Tue to Sat at 5:00 AM',
      original: 'Weekdays at 5:00 PM, New York time',
    });
    expect(read('Asia/Shanghai', weekly(['mon', 'mon'], '09:00', 'Asia/Shanghai'), due)).toEqual({
      line: 'Every Mon at 9:00 AM',
      original: undefined,
    });
  });
});
