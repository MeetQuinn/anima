import type { Command } from 'commander';

import { z } from 'zod';
import { MeetingId } from '../../shared/meeting.js';
import { MeetingOptions } from '../../shared/zoom.js';
import { PATH_SAFE_ID } from '../../shared/path-ids.js';
import { requestZoomJoin, requestZoomLeave, requestZoomStatus } from '../zoom/bridge.js';
import { meetingLink, ZoomError } from '../zoom/invite.js';
import { readStdin, resolveToolAgentId, withToolActivity } from './tool-context.js';
import { cliError } from '../cli/cli-errors.js';

const PrivateInvite = MeetingOptions.omit({ saveTranscript: true }).extend({
  meetingUrl: z.string(),
});

export function registerZoomCommands(program: Command): void {
  const zoom = program.command('zoom').description('Join a Zoom meeting or check this agent’s Zoom status.');
  zoom.command('join [meeting-url]').description('Join a Zoom meeting link supplied by the agent.')
    .option('--stdin', 'read a private link or JSON containing meetingUrl, optional title and context from stdin')
    .option('--title <title>', 'a short title for meeting history, without links or passcodes')
    .option('--context <brief>', 'background safe to share with everyone in this meeting (up to 8000 characters)')
    .option('--save-transcript', 'confirm everyone consented to a searchable local text transcript for this meeting')
    .action(async (meetingUrl: string | undefined, options: MeetingOptions & { stdin?: boolean }) => {
      try {
        const agentId = resolveToolAgentId({});
        if (!agentId || !PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom requires an agent identity from ANIMA_AGENT_ID.');
        if (Boolean(meetingUrl) === Boolean(options.stdin)) throw new ZoomError('Provide one Zoom meeting link, either as an argument or with --stdin.');
        const { stdin, ...fields } = options;
        const input = stdin ? (await readStdin()).trim() : meetingUrl!;
        if (stdin && input.startsWith('{')) {
          if (fields.title || fields.context) throw new ZoomError('Supply title and context in the JSON or as options, not both.');
          let json: unknown;
          try { json = JSON.parse(input); } catch { throw new ZoomError('Expected a link or JSON on stdin.'); }
          const invite = PrivateInvite.safeParse(json);
          if (!invite.success) throw new ZoomError('Expected meetingUrl and optional title and context. Confirm transcription only with --save-transcript.');
          meetingUrl = invite.data.meetingUrl;
          fields.context = invite.data.context;
          fields.title = invite.data.title;
        } else meetingUrl = input;
        const link = meetingLink(meetingUrl);
        const meeting = MeetingOptions.parse(fields);
        await withToolActivity({
          audit: { agentId },
          effectType: 'zoom.join',
          basePayload: { tool: 'anima.zoom.join', platform: 'zoom' },
          op: async () => {
            await requestZoomJoin(agentId, link, meeting);
            return { result: undefined };
          },
        });
        console.log('Zoom is joining the meeting.');
      } catch (error) {
        if (error instanceof ZoomError) throw cliError({ code: 'anima.zoom', hint: error.message, retryable: false });
        throw error;
      }
    });
  zoom.command('status').description('Show whether Zoom is enabled and the current meeting state.')
    .action(async () => {
      try {
        const agentId = resolveToolAgentId({});
        if (!agentId || !PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom requires an agent identity from ANIMA_AGENT_ID.');
        const status = await requestZoomStatus(agentId);
        if (!status.meeting) {
          console.log(`Zoom ${status.enabled ? 'enabled' : 'disabled'}; no active meeting.`);
          return;
        }
        const meeting = status.meeting;
        const details = [
          `meeting ${meeting.state}`,
          ...(meeting.id ? [`ID ${meeting.id}`] : []),
          ...(meeting.title ? [`title ${JSON.stringify(meeting.title)}`] : []),
          ...(meeting.saveTranscript !== undefined ? [`transcript ${meeting.saveTranscript ? 'saved' : 'not saved'}`] : []),
          ...(meeting.pendingRequests?.length ? [`pending ${meeting.pendingRequests.join(', ')}`] : []),
        ];
        console.log(`Zoom ${status.enabled ? 'enabled' : 'disabled'}; ${details.join('; ')}.`);
      } catch (error) {
        if (error instanceof ZoomError) throw cliError({ code: 'anima.zoom', hint: error.message, retryable: false });
        throw error;
      }
    });
  zoom.command('leave').description('Leave the currently attended Zoom meeting.')
    .requiredOption('--meeting <id>', 'the meeting ID shown by anima zoom status')
    .action(async (options: { meeting: string }) => {
      try {
        const agentId = resolveToolAgentId({});
        if (!agentId || !PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom requires an agent identity from ANIMA_AGENT_ID.');
        const meetingId = MeetingId.safeParse(options.meeting);
        if (!meetingId.success) throw new ZoomError('Use a meeting ID from anima zoom status.');
        await withToolActivity({
          audit: { agentId },
          effectType: 'zoom.leave',
          basePayload: { tool: 'anima.zoom.leave', platform: 'zoom' },
          op: async () => {
            const status = await requestZoomLeave(agentId, meetingId.data);
            if (status.meeting?.state === 'leave_failed') {
              throw new ZoomError('Could not finish leaving the meeting. Check Zoom status and retry Leave.');
            }
            return { result: undefined };
          },
        });
        console.log('Left the Zoom meeting.');
      } catch (error) {
        if (error instanceof ZoomError) throw cliError({ code: 'anima.zoom', hint: error.message, retryable: false });
        throw error;
      }
    });
}
