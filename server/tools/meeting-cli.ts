import type { Command } from 'commander';
import { z } from 'zod';

import { LiveQuery, MeetingId, MeetingUpdate, TalkRequest } from '../../shared/meeting.js';
import { PATH_SAFE_ID } from '../../shared/path-ids.js';
import { cliError } from '../cli/cli-errors.js';
import { MeetingHistory } from '../meetings/meeting.service.js';
import { requestMeetingContext, requestMeetingSay, requestMeetingTranscript } from '../zoom/bridge.js';
import { ZoomError } from '../zoom/invite.js';
import { readStdin, resolveToolAgentId, withToolActivity } from './tool-context.js';

const Page = z.object({
  since: z.string().optional(),
  before: MeetingId.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
const Slice = z.object({
  offset: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().positive().optional(),
});
const LiveSlice = z.object({
  offset: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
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

function lastTime(input?: string) {
  if (!input) return undefined;
  const match = /^(\d+)(s|m|h)$/.exec(input);
  if (!match || Number(match[1]) < 1) throw cliError({
    code: 'anima.meeting', hint: 'Use --last with a positive duration such as 30s, 5m, or 1h.', retryable: false,
  });
  const scale = match[2] === 's' ? 1_000 : match[2] === 'm' ? 60_000 : 3_600_000;
  return Number(match[1]) * scale;
}

function liveAgentId(): string {
  const id = resolveToolAgentId({});
  if (!id || !PATH_SAFE_ID.test(id)) throw new ZoomError('Live meeting controls require an agent identity from ANIMA_AGENT_ID.');
  return id;
}

function liveSlice(options: { offset?: unknown; limit?: unknown }) {
  const parsed = LiveSlice.safeParse({ offset: options.offset, limit: options.limit });
  if (!parsed.success) throw new ZoomError('Use non-negative --offset and --limit between 1 and 100.');
  return parsed.data;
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
    .option('--live', 'search the current live Zoom transcript instead of saved history')
    .option('--meeting <id>', 'the live meeting ID from anima zoom status')
    .option('--last <duration>', 'only search recent live speech, for example 5m')
    .option('--offset <n>', 'skip this many matching live transcript segments')
    .action(async (input, options) => {
      const keywords = z.array(z.string().trim().min(1)).parse(input);
      if (options.live) {
        if (options.since || options.before) throw cliError({
          code: 'anima.meeting', hint: '--since and --before are only available when searching saved meeting history.', retryable: false,
        });
        try {
          const query = LiveQuery.parse({
            meetingId: MeetingId.parse(options.meeting), keywords,
            lastMs: lastTime(options.last), ...liveSlice(options),
          });
          output(await requestMeetingTranscript(liveAgentId(), query));
          return;
        } catch (error) {
          if (error instanceof ZoomError) throw cliError({ code: 'anima.meeting', hint: error.message, retryable: false });
          throw error;
        }
      }
      if (options.meeting || options.last || options.offset !== undefined) throw cliError({
        code: 'anima.meeting', hint: '--meeting, --last, and --offset require --live.', retryable: false,
      });
      const page = Page.parse(options);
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
  meeting.command('transcript').description('Read the current live Zoom transcript for a meeting.')
    .requiredOption('--meeting <id>', 'the live meeting ID from anima zoom status')
    .option('--last <duration>', 'only include recent speech, for example 5m')
    .option('--offset <n>', 'skip this many transcript segments')
    .option('--limit <n>', 'return at most this many transcript segments')
    .action(async (options) => {
      try {
        const query = LiveQuery.parse({
          meetingId: MeetingId.parse(options.meeting), lastMs: lastTime(options.last), ...liveSlice(options),
        });
        output(await requestMeetingTranscript(liveAgentId(), query));
      } catch (error) {
        if (error instanceof ZoomError) throw cliError({ code: 'anima.meeting', hint: error.message, retryable: false });
        throw error;
      }
    });
  meeting.command('context [text]').description('Update your Zoom voice or mark a discussion as noted without sending anything.')
    .requiredOption('--meeting <id>', 'the live meeting ID from anima zoom status')
    .option('--request <id>', 'the pending request ID from anima zoom status')
    .option('--kind <kind>', 'inform, progress, result, noted (no text), or cancel')
    .option('--stdin', 'read the update text from stdin')
    .action(async (text: string | undefined, options: { meeting: string; request?: string; kind?: string; stdin?: boolean }) => {
      try {
        const kind = options.kind ?? (options.request ? 'result' : 'inform');
        if (kind === 'cancel' && !options.stdin) text ||= 'No longer needed.';
        if (kind === 'noted') {
          if (text !== undefined || options.stdin) throw new ZoomError('Use --kind noted without text or --stdin.');
        } else if (Boolean(text) === Boolean(options.stdin)) throw new ZoomError('Provide update text either as an argument or with --stdin.');
        if (kind === 'inform' && options.request) throw new ZoomError('Inform updates cannot include a request ID.');
        if (kind !== 'inform' && !options.request) throw new ZoomError(`${kind} updates require --request.`);
        const request = { meetingId: options.meeting, kind, requestId: options.request };
        const update = MeetingUpdate.safeParse(kind === 'noted' ? request : {
          ...request, text: options.stdin ? await readStdin() : text,
        });
        if (!update.success) throw new ZoomError(update.error.issues[0]!.message);
        const agentId = liveAgentId();
        await withToolActivity({
          audit: { agentId }, effectType: 'meeting.context',
          basePayload: { tool: 'anima.meeting.context', platform: 'zoom', kind: update.data.kind },
          op: async () => {
            await requestMeetingContext(agentId, update.data);
            return { result: undefined };
          },
        });
        console.log(kind === 'noted' ? 'Noted. Nothing sent to the meeting.' : 'Meeting context delivered.');
      } catch (error) {
        if (error instanceof ZoomError) throw cliError({ code: 'anima.meeting', hint: error.message, retryable: false });
        throw error;
      }
    });
  meeting.command('say [text]').description('Have your voice say one part of a talk. Returns when the next part can follow, and fails if the talk was cut short.')
    .requiredOption('--meeting <id>', 'the live meeting ID from anima zoom status')
    .option('--stdin', 'read the words from stdin')
    .action(async (text: string | undefined, options: { meeting: string; stdin?: boolean }) => {
      try {
        if (Boolean(text) === Boolean(options.stdin)) throw new ZoomError('Provide the words either as an argument or with --stdin.');
        const part = TalkRequest.safeParse({ meetingId: options.meeting, text: options.stdin ? await readStdin() : text });
        if (!part.success) throw new ZoomError(part.error.issues[0]!.message);
        const agentId = liveAgentId();
        const { state, said, heard } = await withToolActivity({
          audit: { agentId }, effectType: 'meeting.say',
          basePayload: { tool: 'anima.meeting.say', platform: 'zoom' },
          op: async () => ({ result: await requestMeetingSay(agentId, part.data) }),
        });
        if (state === 'said') {
          console.log('Said. The next part can follow.');
          return;
        }
        const place = said ? `Your voice got to: ${JSON.stringify(said.slice(-60))}` : 'Your voice said nothing.';
        console.log(state === 'interrupted' ? `Someone spoke or typed: ${JSON.stringify(heard)}. ${place}` : `The talk stopped. ${place}`);
        // Ends a chain of parts and screen changes.
        process.exitCode = 1;
      } catch (error) {
        if (error instanceof ZoomError) throw cliError({ code: 'anima.meeting', hint: error.message, retryable: false });
        throw error;
      }
    });
}
