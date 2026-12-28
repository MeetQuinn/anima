import type { Command } from 'commander';

import { z } from 'zod';
import { MeetingId } from '../../shared/meeting.js';
import { zoomVoices } from '../../shared/zoom-voices.js';
import { MeetingOptions } from '../../shared/zoom.js';
import { PATH_SAFE_ID } from '../../shared/path-ids.js';
import { requestZoomChat, requestZoomJoin, requestZoomLeave, requestZoomShareScreen, requestZoomStatus, requestZoomVoice } from '../zoom/bridge.js';
import { ChatCommand } from '../zoom/chat-command.js';
import { ScreenCommand, type ScreenResult } from '../zoom/screen-command.js';
import { meetingLink, ZoomError } from '../zoom/invite.js';
import { readStdin, resolveToolAgentId, withToolActivity } from './tool-context.js';
import { cliError } from '../cli/cli-errors.js';

const PrivateInvite = MeetingOptions.extend({
  meetingUrl: z.string(),
});

export function registerZoomCommands(program: Command): void {
  const zoom = program.command('zoom').description('Join a Zoom meeting or check this agent’s Zoom status.');
  zoom.command('join [meeting-url]').description('Join a Zoom meeting.')
    .option('--stdin', 'read a private link or JSON containing meetingUrl, optional title and context from stdin')
    .option('--context <brief>', 'a page for your voice on how things stand: recent work, decisions, open questions, promises (optional, up to 8000 characters)')
    .option('--title <title>', 'optional label for meeting history, without links or passcodes')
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
          if (!invite.success) throw new ZoomError('Expected meetingUrl and optional title and context.');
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
          ...(meeting.people?.length ? [`in the call with ${meeting.people.map(name => JSON.stringify(name)).join(', ')}`] : []),
          ...(meeting.pendingRequests?.length ? [`pending ${meeting.pendingRequests.join(', ')}`] : []),
        ];
        console.log(`Zoom ${status.enabled ? 'enabled' : 'disabled'}; ${details.join('; ')}.`);
      } catch (error) {
        if (error instanceof ZoomError) throw cliError({ code: 'anima.zoom', hint: error.message, retryable: false });
        throw error;
      }
    });
  zoom.command('voice [action] [voice]').description('Show, list, or change the voice for your next Zoom meeting.')
    .addHelpText('after', [
      '', 'Actions:',
      '  list              List built-in GPT-Live voices.',
      '  set <voice-id>    Use a built-in voice for your next meeting.',
    ].join('\n'))
    .action(async (action: string | undefined, voiceId: string | undefined) => {
      try {
        const agentId = resolveToolAgentId({});
        if (!agentId || !PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom requires an agent identity from ANIMA_AGENT_ID.');
        if (action === undefined) {
          const status = await requestZoomStatus(agentId);
          const voice = zoomVoices.find(({ id }) => id === status.voice)!;
          console.log(`Voice for your next Zoom meeting: ${status.voice} · ${formatVoice(voice)}.`);
          return;
        }
        if (action === 'list') {
          if (voiceId !== undefined) throw new ZoomError('voice list does not take a voice ID.');
          for (const voice of zoomVoices) console.log(`${voice.id}\t${formatVoice(voice)}`);
          return;
        }
        if (action !== 'set' || !voiceId) throw new ZoomError('Use anima zoom voice, list, or set <voice-id>.');
        const voice = zoomVoices.find(({ id }) => id === voiceId);
        if (!voice) throw new ZoomError('Unknown Zoom voice. Run anima zoom voice list to see the available IDs.');
        await withToolActivity({
          audit: { agentId }, effectType: 'zoom.voice.set',
          basePayload: { tool: 'anima.zoom.voice', platform: 'zoom', voice: voice.id },
          op: async () => {
            await requestZoomVoice(agentId, voice.id);
            return { result: undefined };
          },
        });
        console.log(`Zoom voice set to ${voice.id} · ${formatVoice(voice)}. It will apply to your next meeting.`);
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
  const chat = zoom.command('chat').description('Send a message to the current Zoom meeting or reply to a pending chat request.');
  chat.command('send [text]').description('Send a message to everyone in the current Zoom meeting.')
    .option('--stdin', 'read the chat text from stdin')
    .action(async (text: string | undefined, options: { stdin?: boolean }) => {
      await runZoomChat({ kind: 'send', text }, options);
    });
  chat.command('reply <request-id> [text]').description('Reply to a pending Zoom chat request through its original audience.')
    .option('--stdin', 'read the chat text from stdin')
    .action(async (requestId: string, text: string | undefined, options: { stdin?: boolean }) => {
      await runZoomChat({ kind: 'reply', requestId, text }, options);
    });
  zoom.command('share-screen [source] [value]').description('Share a browser, window, display, or public webpage in the current Zoom meeting.')
    .addHelpText('after', [
      '', 'Sources and controls:',
      '  browser <address>  Show a headless browser of your own while you use it.',
      '  url <https-url>    Show an embeddable public webpage.',
      '  list               List allowed Mac windows and displays (default).',
      '  window <id>        Show one window from the list.',
      '  display <id>       Show a whole display, including other apps.',
      '  status             Check presentation status.',
      '  stop               End the presentation and stay in the meeting.',
    ].join('\n'))
    .action(async (source: string | undefined, value: string | undefined) => {
      try {
        const agentId = resolveToolAgentId({});
        if (!agentId || !PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom requires an agent identity from ANIMA_AGENT_ID.');
        const command = parseScreenCommand(source, value);
        const result = await runShareScreen(agentId, command);
        printScreenResult(result);
      } catch (error) {
        if (error instanceof ZoomError) throw cliError({ code: 'anima.zoom', hint: error.message, retryable: false });
        throw error;
      }
    });
}

async function runZoomChat(input: { kind: 'send'; text?: string } | { kind: 'reply'; requestId: string; text?: string }, options: { stdin?: boolean }) {
  try {
    const agentId = resolveToolAgentId({});
    if (!agentId || !PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom requires an agent identity from ANIMA_AGENT_ID.');
    if (Boolean(input.text) === Boolean(options.stdin)) throw new ZoomError('Provide chat text either as an argument or with --stdin.');
    const command = ChatCommand.safeParse({ ...input, text: options.stdin ? await readStdin() : input.text });
    if (!command.success) throw new ZoomError(command.error.issues[0]?.message ?? 'The Zoom chat command was invalid.');
    await withToolActivity({
      audit: { agentId }, effectType: 'zoom.chat',
      basePayload: { tool: 'anima.zoom.chat', platform: 'zoom', action: command.data.kind },
      op: async () => {
        await requestZoomChat(agentId, command.data);
        return { result: undefined };
      },
    });
    console.log(command.data.kind === 'reply' ? 'Zoom chat reply sent.' : 'Zoom chat message sent.');
  } catch (error) {
    if (error instanceof ZoomError) throw cliError({ code: 'anima.zoom', hint: error.message, retryable: false });
    throw error;
  }
}

function formatVoice(voice: typeof zoomVoices[number]) {
  return [voice.name, voice.language, voice.region, voice.presentation].filter(Boolean).join(' · ');
}

function parseScreenCommand(source: string | undefined, value: string | undefined): ScreenCommand {
  if (!source) {
    return { kind: 'list' };
  }
  if (source === 'list' || source === 'status' || source === 'stop') {
    if (value !== undefined) throw new ZoomError(`${source} does not take a value.`);
    return { kind: source };
  }
  if (source === 'window' || source === 'display') {
    if (!value || !/^\d+$/.test(value)) throw new ZoomError(`Use ${source} followed by its numeric ID from anima zoom share-screen list.`);
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id < 1 || id > 0xffff_ffff) throw new ZoomError(`Use ${source} followed by a valid numeric ID.`);
    return { kind: source, id };
  }
  if (source === 'url') {
    if (!value) throw new ZoomError('Use url followed by an HTTPS webpage address.');
    const command = { kind: 'url' as const, url: value };
    if (!ScreenCommand.safeParse(command).success) {
      throw new ZoomError('Use a public HTTPS webpage address without credentials, query parameters, or fragments.');
    }
    return command;
  }
  if (source === 'browser') {
    const command = ScreenCommand.safeParse({ kind: source, address: value });
    if (!command.success) throw new ZoomError('Use browser followed by its debugging address on this computer, like ws://127.0.0.1:9222/devtools/browser/<id>.');
    return command.data;
  }
  throw new ZoomError('Use share-screen browser <address>, list, window <id>, display <id>, url <https-url>, status, or stop.');
}

async function runShareScreen(agentId: string, command: ScreenCommand): Promise<ScreenResult> {
  if (command.kind === 'list' || command.kind === 'status') return requestZoomShareScreen(agentId, command);
  const effect = command.kind === 'stop' ? 'zoom.share_screen.stop' : 'zoom.share_screen.start';
  return withToolActivity({
    audit: { agentId },
    effectType: effect,
    basePayload: { tool: 'anima.zoom.share-screen', platform: 'zoom', source: command.kind },
    op: async () => ({ result: await requestZoomShareScreen(agentId, command), completedPayload: { source: command.kind } }),
  });
}

function printScreenResult(result: ScreenResult): void {
  if (result.windows || result.displays) {
    if (!result.windows?.length && !result.displays?.length) {
      console.log('No shareable windows or displays are available.');
      return;
    }
    for (const display of result.displays ?? []) console.log(`display ${display.id} ${display.width}×${display.height}`);
    for (const window of result.windows ?? []) console.log(`window ${window.id} ${JSON.stringify(window.app)} ${JSON.stringify(window.title)}${window.onScreen ? '' : ' (not on the screen now: minimised, hidden or on another desktop)'}`);
    return;
  }
  const source = result.source === 'url' ? 'webpage' : result.source === 'browser' ? 'your browser' : [result.source ?? 'screen', result.id].filter(Boolean).join(' ');
  if (result.state === 'sharing') {
    console.log(`Sharing ${source}. Zoom doesn't say whether the room can see it: if only the host may share, nothing shows until the host allows participants to share. Ask the room. If they see nothing, read “Common problems” in the Zoom guide.`);
    return;
  }
  if (result.state === 'idle') {
    console.log('Zoom is not sharing a screen.');
    return;
  }
  if (result.state === 'stopping') {
    console.log('Zoom is stopping screen sharing.');
    return;
  }
  if (result.state === 'starting') {
    console.log(`Starting Zoom presentation of ${source}. Check anima zoom share-screen status in a few seconds.`);
    return;
  }
  throw new ZoomError(result.error ?? 'Zoom could not update screen sharing.');
}
