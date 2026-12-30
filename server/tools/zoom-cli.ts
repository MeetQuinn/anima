import type { Command } from 'commander';

import { z } from 'zod';
import { MeetingId } from '../../shared/meeting.js';
import { zoomVoices } from '../../shared/zoom-voices.js';
import { MeetingOptions, ZoomVoiceId, type ZoomStatus } from '../../shared/zoom.js';
import { PATH_SAFE_ID } from '../../shared/path-ids.js';
import { requestZoomChat, requestZoomJoin, requestZoomLeave, requestZoomShareScreen, requestZoomStatus, requestZoomVoice } from '../zoom/bridge.js';
import { ChatCommand } from '../zoom/chat-command.js';
import { ScreenCommand, type ScreenResult } from '../zoom/screen-command.js';
import { meetingLink, ZoomError } from '../zoom/invite.js';
import { readOptionalStdin, readStdin, resolveToolAgentId, withToolActivity } from './tool-context.js';
import type { Page } from './zoom-page.js';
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
        // Ready before anybody asks to see something. Without agent-browser, the first share says what's missing.
        await (await pages()).meetingBrowser(agentId).catch(() => undefined);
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
      '  set <voice-id>    Use a built-in voice, or one made for you (voice_…), for your next meeting.',
    ].join('\n'))
    .action(async (action: string | undefined, voiceId: string | undefined) => {
      try {
        const agentId = resolveToolAgentId({});
        if (!agentId || !PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom requires an agent identity from ANIMA_AGENT_ID.');
        if (action === undefined) {
          console.log(`Voice for your next Zoom meeting: ${formatChosenVoice(await requestZoomStatus(agentId))}.`);
          return;
        }
        if (action === 'list') {
          if (voiceId !== undefined) throw new ZoomError('voice list does not take a voice ID.');
          for (const voice of zoomVoices) console.log(`${voice.id}\t${formatVoice(voice)}`);
          return;
        }
        if (action !== 'set' || !voiceId) throw new ZoomError('Use anima zoom voice, list, or set <voice-id>.');
        const voice = ZoomVoiceId.safeParse(voiceId);
        if (!voice.success) throw new ZoomError('Unknown Zoom voice. Run anima zoom voice list to see the available IDs.');
        await withToolActivity({
          audit: { agentId }, effectType: 'zoom.voice.set',
          basePayload: { tool: 'anima.zoom.voice', platform: 'zoom', voice: voice.data },
          op: async () => {
            await requestZoomVoice(agentId, voice.data);
            return { result: undefined };
          },
        });
        console.log(`Zoom voice set to ${formatChosenVoice(await requestZoomStatus(agentId))}. It will apply to your next meeting.`);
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
  zoom.command('share-screen [source] [value]').description('Share a page, browser, window, or display in the current Zoom meeting.')
    .addHelpText('after', [
      '', 'Sources and controls:',
      '  markdown [file]    Show the Markdown you write on stdin, or a file, in large type. Run it again to change it.',
      '  html [file]        Show the HTML you write on stdin, or a file.',
      '  url <address>      Show a website.',
      '  browser <address>  Show a headless browser of your own while you use it.',
      '  list               List allowed Mac windows and displays (default).',
      '  window <id>        Show one window from the list.',
      '  display [id]       Show a whole display, including other apps. With several, choose one from the list.',
      '  status             Check presentation status.',
      '  stop               End the presentation and stay in the meeting.',
    ].join('\n'))
    .action(async (source: string | undefined, value: string | undefined) => {
      try {
        const agentId = resolveToolAgentId({});
        if (!agentId || !PATH_SAFE_ID.test(agentId)) throw new ZoomError('Zoom requires an agent identity from ANIMA_AGENT_ID.');
        if (source === 'markdown' || source === 'html' || source === 'url') {
          await sharePage(agentId, source === 'url' ? { kind: source, address: value ?? '' }
            : { kind: source, ...(value === undefined ? { text: await readOptionalStdin() } : { file: value }) });
          return;
        }
        const command = parseScreenCommand(source, value ?? (source === 'display' ? await onlyDisplay(agentId) : undefined));
        const result = await runShareScreen(agentId, command);
        if (command.kind === 'stop') await (await pages()).clearPage(agentId);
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

function formatChosenVoice({ voice, ownVoice }: Pick<ZoomStatus, 'voice' | 'ownVoice'>) {
  return ownVoice ? `${ownVoice.id} · ${ownVoice.name}` : `${voice} · ${formatVoice(zoomVoices.find(({ id }) => id === voice)!)}`;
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
  if (source === 'browser') {
    const command = ScreenCommand.safeParse({ kind: source, address: value });
    if (!command.success) throw new ZoomError('Use browser followed by its debugging address on this computer, like ws://127.0.0.1:9222/devtools/browser/<id>.');
    return command.data;
  }
  throw new ZoomError('Use share-screen markdown, html, url <address>, browser <address>, list, window <id>, display <id>, status, or stop.');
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

/** With one display there is nothing to choose. */
async function onlyDisplay(agentId: string): Promise<string> {
  const { displays = [] } = await requestZoomShareScreen(agentId, { kind: 'list' });
  if (displays.length > 1) throw new ZoomError('This Mac has several displays. Choose one from anima zoom share-screen list.');
  // An empty list means that displays are not allowed here. Asking for one says so.
  return String(displays[0]?.id ?? 1);
}

// Every anima command loads this file. The browser and the Markdown are only for showing a page.
const pages = () => import('./zoom-page.js');

async function sharePage(agentId: string, source: Page): Promise<void> {
  // This also fails when there is no meeting to share in, before a browser starts.
  const sharing = (await requestZoomShareScreen(agentId, { kind: 'status' })).state === 'sharing';
  const { meetingBrowser, openPage, pageSession } = await pages();
  const address = await meetingBrowser(agentId);
  const page = await openPage(agentId, address, source);
  const result = await runShareScreen(agentId, { kind: 'browser', address });
  if (sharing) console.log('The room sees the new page.');
  else printScreenResult(result);
  console.log(`On show: ${JSON.stringify(page.title)} ${page.url}${page.cutOff ? ' (longer than the screen, so the room sees only a part)' : ''}`);
  console.log(`Use it with agent-browser --session ${pageSession(agentId)}, for example: agent-browser --session ${pageSession(agentId)} scroll down 600`);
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
  const source = result.source === 'browser' ? 'your browser' : [result.source ?? 'screen', result.id].filter(Boolean).join(' ');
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
