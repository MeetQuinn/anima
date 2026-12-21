import type { Command } from 'commander';
import { z } from 'zod';

import { MeetingId } from '../../shared/meeting.js';
import { PATH_SAFE_ID } from '../../shared/path-ids.js';
import { cliError } from '../cli/cli-errors.js';
import { MeetingHistory } from '../meetings/meeting.service.js';
import { resolveToolAgentId } from './tool-context.js';

const Page = z.object({
  since: z.string().optional(),
  before: MeetingId.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
const Slice = z.object({
  offset: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().positive().optional(),
});

function history() {
  const id = resolveToolAgentId({});
  if (!id || !PATH_SAFE_ID.test(id)) throw cliError({
    code: 'anima.meeting', hint: 'Meeting history requires an agent identity from ANIMA_AGENT_ID.', retryable: false,
  });
  return new MeetingHistory(id);
}

function sinceTime(input?: string) {
  if (!input) return undefined;
  const days = /^(\d+)d$/.exec(input);
  if (days) return Date.now() - Number(days[1]) * 86_400_000;
  return Date.parse(z.union([z.iso.date(), z.iso.datetime({ offset: true })]).parse(input));
}

function output(value: unknown) {
  if (!value) throw cliError({
    code: 'anima.meeting', hint: 'Meeting ID not found. Use anima meeting list for this agent’s meetings.', retryable: false,
  });
  console.log(JSON.stringify(value, null, 2));
}

function pageOptions(command: Command) {
  return command.option('--since <date>', 'only meetings starting on or after an ISO date/time, or within e.g. 7d')
    .option('--before <id>', 'continue after this meeting toward older results')
    .option('--limit <n>', 'number of meetings to show (default 20, maximum 100)');
}

export function registerMeetingCommands(program: Command) {
  const meeting = program.command('meeting').description('Look up meetings you attended and their saved transcripts.');
  pageOptions(meeting.command('list').description('List your meetings, newest first.'))
    .action(async (options) => {
      const page = Page.parse(options);
      output(await history().list({ ...page, since: sinceTime(page.since) }));
    });
  pageOptions(meeting.command('search <keywords...>').description('Find meetings matching all keywords in their title or spoken text.'))
    .action(async (input, options) => {
      const page = Page.parse(options);
      const keywords = z.array(z.string().trim().min(1)).parse(input);
      output(await history().list({ ...page, keywords, since: sinceTime(page.since) }));
    });
  meeting.command('read <id>').description('Read a transcript with approximate times in milliseconds from voice startup.')
    .option('--offset <n>', 'skip this many segments')
    .option('--limit <n>', 'return at most this many segments (default 40)')
    .option('--all', 'return the full transcript, which may be large')
    .action(async (id, options) => {
      const { offset, limit } = Slice.parse(options);
      if (options.all && (offset || limit)) throw cliError({
        code: 'anima.meeting', hint: 'Use --all on its own or request a page with --offset and --limit.', retryable: false,
      });
      output(await history().read(MeetingId.parse(id), offset, options.all ? undefined : limit ?? 40));
    });
}
