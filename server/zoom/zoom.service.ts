import { setTimeout as wait } from 'node:timers/promises';

import { agentAvatarUrl } from '../../shared/agent-transports.js';
import type { ApiKeys, ApiKeysRequest } from '../../shared/api-keys.js';
import type { LiveQuery, LiveTranscript, MeetingUpdate, TalkRequest, TalkResult, TranscriptFragment, ZoomActivity } from '../../shared/meeting.js';
import { defaultZoomVoice } from '../../shared/zoom-voices.js';
import { ZoomVoice, type MeetingOptions, type ZoomMeetingState, type ZoomSettingsRequest, type ZoomStatus, type ZoomVoiceId } from '../../shared/zoom.js';
import { AgentService } from '../agents/agent.service.js';
import { MeetingCapture, newMeetingId } from '../meetings/meeting.service.js';
import { defaultServerSettingsService } from '../settings/settings.service.js';
import { zoomHomeStore } from '../storage/schema/zoom.store.js';
import { MeetingSession, notifyMeetingOutcome, withdrawMeetingNotices } from './meeting-session.js';
import { meetingLink, ZoomError } from './invite.js';
import { openLive } from './live.js';
import { fetchOwnVoice } from './own-voice.js';
import { ZoomMedia, type MeetingSpeakerSignal, type ZoomAudience, type ZoomChatMessage } from './media.js';
import type { ChatCommand } from './chat-command.js';
import { closeBrowser } from './devtools.js';
import { MeetingPresentation } from './presentation.js';
import type { ScreenCommand, ScreenResult } from './screen-command.js';
import { createRecall, joinFailureReason, leaveReason, zoomName } from './recall.js';

const MINUTES = 60;
const terminal = new Set(['call_ended', 'done', 'fatal', 'media_expired']);
const mediaFailures = new Set(['peer-failed', 'mic-failed', 'audio-failed', 'live-failed', 'session-closed', 'sideband-closed']);

interface Meeting {
  agentId: string;
  meetingId: string;
  title?: string;
  session?: MeetingSession;
  presentation?: MeetingPresentation;
  /** The address of the browser the agent started for this call's pages. */
  browser?: string;
  people?: string[];
  startedAt: string;
  state: ZoomMeetingState;
  abort: AbortController;
  authorized: boolean;
  statusLostAt?: number;
  capture?: MeetingCapture;
  interruption?: string;
  /** What the agent is told about why it is out of the call. */
  left?: { reason?: string; cutOff?: boolean };
  /** Words that were waiting in the agent's inbox when the call ended. The notice at the end has them. */
  unread?: TranscriptFragment[];
  departed?: boolean;
  recall: ReturnType<typeof createRecall>;
  creating?: Promise<string>;
  botId?: string;
  poll?: NodeJS.Timeout;
  timeout?: NodeJS.Timeout;
  deadline?: NodeJS.Timeout;
  stopping?: Promise<void>;
  joinAccepted?: boolean;
}

async function checkRoute(pageUrl: string, signal: AbortSignal) {
  const response = await fetch(pageUrl, {
    method: 'HEAD', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
  });
  if (response.status !== 204) throw new Error('unreachable');
}

type BridgeFactory = (zoom: ZoomService) => Promise<() => Promise<void>>;

const defaults = {
  createRecall, openLive, checkRoute, fetchOwnVoice,
  pollMs: 2_000,
};

// One owner across the web host's listeners, including CLI invitations.
export class ZoomService {
  private readonly meetings = new Map<string, Meeting>();
  private readonly errors = new Map<string, string>();
  private readonly api: typeof defaults;
  private readonly openBridge?: BridgeFactory;
  private bridge?: Promise<() => Promise<void>>;
  private saving = false;
  private closing = false;

  constructor(readonly media = new ZoomMedia(), api: Partial<typeof defaults> & { openBridge?: BridgeFactory } = {}) {
    this.api = { ...defaults, ...api };
    this.openBridge = api.openBridge;
  }

  // Homes that never set up Zoom need no socket or private run directory.
  private async ensureBridge() {
    if (!this.openBridge) return;
    this.bridge ??= this.openBridge(this).catch(() => {
      this.bridge = undefined;
      throw new ZoomError('Could not start Zoom. Check the local run directory and socket.', 503);
    });
    await this.bridge;
  }

  async status(agentId: string): Promise<ZoomStatus> {
    const [agent, home, { publicUrl }] = await Promise.all([
      new AgentService(agentId).getConfig(),
      zoomHomeStore.read(), defaultServerSettingsService.getPublicUrl(),
    ]);
    const meeting = this.meetings.get(agentId);
    return {
      enabled: agent.zoom?.enabled ?? false, voice: agent.zoom?.voice ?? defaultZoomVoice, ownVoice: agent.zoom?.ownVoice,
      receiveScreen: agent.zoom?.receiveScreen ?? false,
      receiveCamera: !!agent.zoom?.receiveScreen && !!agent.zoom.receiveCamera,
      localPresentation: agent.zoom?.localPresentation ?? 'off',
      publicUrl: publicUrl ?? null,
      hasRecallKey: !!home.recallKey, hasOpenAIKey: !!home.openAIKey,
      meeting: meeting ? {
        state: meeting.state, startedAt: meeting.startedAt, id: meeting.meetingId,
        title: meeting.capture?.start.title ?? meeting.title,
        people: meeting.people,
        pendingRequests: meeting.session?.requests,
        presentation: meeting.presentation?.snapshot,
      } : null,
      lastError: this.errors.get(agentId) ?? null,
    };
  }

  async apiKeys(): Promise<ApiKeys> {
    const { recallKey, openAIKey, region } = await zoomHomeStore.read();
    return { recall: recallKey ? { region } : null, openAI: !!openAIKey };
  }

  // Every agent's calls use the same keys, so none may be running while one changes.
  async saveApiKeys({ recall, openAI }: ApiKeysRequest): Promise<ApiKeys> {
    if (this.saving) throw new ZoomError('Zoom settings are being saved. Try again.', 409);
    this.saving = true;
    try {
      if (this.meetings.size) throw new ZoomError('Wait until all meetings end to change the API keys.', 409);
      if (recall) {
        try {
          await this.api.createRecall({ apiKey: recall.key, region: recall.region }).check();
        } catch {
          throw new ZoomError('Could not verify the Recall key. Check the region and key.');
        }
      }
      await zoomHomeStore.update((home) => ({
        ...home,
        ...(recall && { recallKey: recall.key, region: recall.region }),
        ...(openAI && { openAIKey: openAI.key }),
      }));
      return await this.apiKeys();
    } finally {
      this.saving = false;
    }
  }

  async configure(agentId: string, input: ZoomSettingsRequest): Promise<ZoomStatus> {
    if (this.saving) throw new ZoomError('Zoom settings are being saved. Try again.', 409);
    this.saving = true;
    try {
      const current = await this.status(agentId);
      if (current.meeting) throw new ZoomError('Leave this meeting before changing Zoom settings.', 409);
      if (input.enabled && !(current.publicUrl && current.hasRecallKey && current.hasOpenAIKey)) {
        throw new ZoomError('Set the public address and both API keys first.');
      }
      if (input.enabled) await this.ensureBridge();
      await new AgentService(agentId).updateConfig((agent) => {
        const receiveScreen = input.enabled && (input.receiveScreen ?? agent.zoom?.receiveScreen ?? false);
        return {
          ...agent, zoom: {
            enabled: input.enabled, voice: input.voice ?? agent.zoom?.voice ?? defaultZoomVoice,
            ownVoice: input.voice ? undefined : agent.zoom?.ownVoice,
            receiveScreen,
            receiveCamera: receiveScreen && (input.receiveCamera ?? agent.zoom?.receiveCamera ?? false),
            localPresentation: input.enabled ? (input.localPresentation ?? agent.zoom?.localPresentation ?? 'off') : 'off',
          },
        };
      });
      this.errors.delete(agentId);
      return await this.status(agentId);
    } finally {
      this.saving = false;
    }
  }

  // A join snapshots its voice before calling Recall. A change during a call
  // only affects the next invitation, even if we're still in the lobby.
  async setVoice(agentId: string, id: ZoomVoiceId): Promise<void> {
    const builtIn = ZoomVoice.safeParse(id);
    const chosen = builtIn.success ? { voice: builtIn.data, ownVoice: undefined } : { ownVoice: await this.findOwnVoice(id) };
    if (this.saving || this.closing) throw new ZoomError('Zoom setup is changing. Try again shortly.', 409);
    await new AgentService(agentId).updateConfig((agent) => {
      if (!agent.enabled || !agent.zoom?.enabled) {
        throw new ZoomError('Enable this agent and Zoom under Profile → Connections → Zoom first.', 409);
      }
      return { ...agent, zoom: { ...agent.zoom, ...chosen } };
    });
  }

  private async findOwnVoice(id: string) {
    const { openAIKey } = await zoomHomeStore.read();
    if (!openAIKey) throw new ZoomError('Set the OpenAI API key first.');
    return this.api.fetchOwnVoice(openAIKey, id);
  }

  async join(agentId: string, link: string, options: MeetingOptions = {}): Promise<ZoomStatus> {
    const meetingUrl = meetingLink(link);
    const [agent, home, { publicUrl }] = await Promise.all([
      new AgentService(agentId).getConfig(),
      zoomHomeStore.read(), defaultServerSettingsService.getPublicUrl(),
    ]);
    const settings = agent.zoom;
    if (!agent.enabled || !settings?.enabled) throw new ZoomError('Enable this agent and Zoom under Profile → Connections → Zoom first.', 409);
    const { recallKey, openAIKey, region } = home;
    if (!publicUrl || !recallKey || !openAIKey) throw new ZoomError('Set the public address and both API keys in Settings → Server first.');
    await this.ensureBridge();
    if (this.saving || this.closing) throw new ZoomError('Zoom setup is changing. Try again shortly.', 409);
    if (this.meetings.has(agentId) || home.bots.some((bot) => bot.agentId === agentId)) throw new ZoomError('Already in a Zoom meeting. Leave it before joining another.', 409);
    const run: Meeting = {
      agentId, meetingId: newMeetingId(), startedAt: new Date().toISOString(), state: 'joining',
      title: options.title,
      abort: new AbortController(), authorized: false, recall: this.api.createRecall({ apiKey: recallKey, region }),
    };
    this.meetings.set(agentId, run);
    this.errors.delete(agentId);
    const { signal } = run.abort;
    const { displayName, role } = agent.profile;
    const speakerSignals: MeetingSpeakerSignal[] = [];
    // Host approval can precede the voice handshake by several seconds.
    let connectingChat: ZoomChatMessage[] = [];
    let audience: ZoomAudience = 'team';
    let soleParticipant: { id: string; name: string; since: number } | undefined;
    let voice: Awaited<ReturnType<typeof openLive>> | undefined;
    const onEvent = (key: string) => {
      if (signal.aborted) return;
      if (key === 'peer-ready' && run.authorized && voice) {
        run.session?.joined();
        clearTimeout(run.timeout);
        run.state = 'speaking';
        for (const message of connectingChat.splice(0)) run.session?.receiveChat(message);
      }
      if (mediaFailures.has(key)) void this.stop(run, 'The voice connection closed. Check GPT Live access and the public address.');
    };
    run.deadline = setTimeout(() => void this.stop(run, 'The 60-minute meeting limit was reached.'), MINUTES * 60_000);
    try {
      const { pageUrl, mixedAudioUrl, screenVideoUrl, setOwnScreen } = this.media.publish({
        signal, displayName, avatarUrl: agentAvatarUrl(agent), onEvent, publicUrl,
        receiveScreen: settings.receiveScreen, receiveCamera: settings.receiveCamera,
        onChat: (message) => {
          if (!run.authorized || signal.aborted) return;
          if (run.state === 'speaking') run.session?.receiveChat(message);
          else {
            connectingChat.push(message);
            if (connectingChat.length > 64) connectingChat.shift();
          }
        },
        onParticipantLeave: (id) => {
          connectingChat = connectingChat.filter(message => message.to !== 'only_bot' || message.participantId !== id);
          run.session?.participantLeft(id);
        },
        onSpeaker: (event) => {
          if (!run.authorized || signal.aborted) return;
          if (voice) voice.setSpeakerSignal(event);
          else {
            speakerSignals.push(event);
            if (speakerSignals.length > 64) speakerSignals.shift();
          }
        },
        canSend: () => run.authorized && !signal.aborted,
        getBotId: () => run.botId,
        onPeople: (names) => {
          if (signal.aborted) return;
          run.people = names;
          voice?.setPeople(names);
        },
        onAudience: (mode, participant) => {
          if (signal.aborted) return;
          soleParticipant = participant && { ...participant, since: performance.now() };
          if (audience === mode) return;
          audience = mode;
          voice?.setAudience(mode);
        },
        connect: async (offer) => {
          if (!run.authorized || !run.capture || signal.aborted) throw new ZoomError('Waiting for host permission.', 403);
          if (run.session) throw new ZoomError('Voice is already connected.', 409);
          const session = new MeetingSession(agentId, zoomName(displayName), run.capture, () => run.people);
          run.session = session;
          const initialAudience = audience;
          const voiceStart = performance.now();
          voice = await this.api.openLive({
            apiKey: openAIKey, offer, displayName, role, voice: settings.voice, ownVoice: settings.ownVoice, signal, log: onEvent,
            meeting: options, audience: initialAudience,
            onTranscript: (fragment) => {
              if (!run.authorized || signal.aborted) return;
              // Keep explicit speaker matches. A delayed group turn must never
              // inherit the name of someone now alone in the meeting.
              if (fragment.speaker === 'room' && !fragment.speakerId && !fragment.speakerName &&
                  soleParticipant && voiceStart + fragment.startMs >= soleParticipant.since) {
                fragment = { ...fragment, speakerId: soleParticipant.id, speakerName: soleParticipant.name };
              }
              session.hear(fragment);
            },
            onDelegate: (id, offsetMs) => session.delegate(id, offsetMs),
          });
          if (!signal.aborted) {
            if (initialAudience !== audience) voice.setAudience(audience);
            if (run.people) voice.setPeople(run.people);
            for (const event of speakerSignals.splice(0)) voice.setSpeakerSignal(event);
            session.attach(voice);
          }
          return voice;
        },
      });
      await this.api.checkRoute(pageUrl, signal);
      signal.throwIfAborted();
      run.creating = run.recall.join({ meetingUrl, pageUrl, mixedAudioUrl, screenVideoUrl, minutes: MINUTES, displayName })
        .then(async (id) => {
          run.botId = id;
          const pendingJoin = signal.aborted ? undefined : { id: run.meetingId, title: run.title ?? 'Zoom meeting' };
          await zoomHomeStore.update((current) => ({
            ...current, bots: [...current.bots, { agentId, id, startedAt: run.startedAt, pendingJoin }],
          }));
          return id;
        });
      const id = await run.creating;
      signal.throwIfAborted();
      run.presentation = new MeetingPresentation({
        signal, botId: id, recall: run.recall, publicUrl, output: this.media.output, localPresentation: settings.localPresentation,
        onPicture: setOwnScreen, onSharing: sharing => voice?.setSharing(sharing, Boolean(setOwnScreen)),
      });
      run.joinAccepted = true;
      void this.watch(run, id);
    } catch {
      if (signal.aborted) throw new ZoomError('Meeting invitation cancelled.', 409);
      const message = run.creating ? 'Could not join Zoom. Check the invitation and Recall account.'
        : 'The Zoom media page is unreachable. Check the public address and /webhooks/zoom/ forwarding.';
      await this.stop(run, message);
      throw new ZoomError(message, 502);
    }
    return this.status(agentId);
  }

  private async watch(run: Meeting, id: string) {
    const status = await run.recall.status(id).catch(() => undefined);
    const code = status?.code;
    if (run.abort.signal.aborted) return;
    if (!code) {
      // A short outage is recoverable. A prolonged one leaves us unable to check
      // host approval, so shut down media and attempt departure.
      run.statusLostAt ??= Date.now();
      if (Date.now() - run.statusLostAt > 30_000) return this.stop(run, 'Lost contact with Recall.');
    } else {
      run.statusLostAt = undefined;
    }
    if (status && terminal.has(status.code)) {
      if (!run.session?.hasJoined) return this.stop(run, joinFailureReason(status), { ended: true });
      const reason = leaveReason(status);
      const failed = !reason && code === 'fatal';
      return this.stop(run, failed ? 'Recall could not stay in this meeting.' : undefined, { ended: true, ...(reason && { reason }) });
    }
    // A lobby visit is not attendance. Persist the attendance ID before releasing
    // the voice page so a restart can still finalize any saved fragments.
    if (!run.capture && (code === 'in_call_recording' || code === 'in_call_not_recording' || code === 'recording_permission_allowed')) {
      const capture = MeetingCapture.admitted(run.agentId, run.title, run.meetingId);
      run.capture = capture;
      try {
        await zoomHomeStore.update((home) => ({
          ...home, bots: home.bots.map((bot) => bot.id === id ? { ...bot, pendingJoin: undefined, meeting: capture.start } : bot),
        }));
      } catch {
        return this.stop(run, 'Could not prepare the meeting record. Check the Anima home.');
      }
      if (run.abort.signal.aborted) return;
    }
    if (code === 'recording_permission_denied') return this.stop(run, 'Zoom did not grant permission for live audio capture.');
    if (code === 'in_call_recording' && !run.authorized) {
      run.authorized = true;
      run.state = 'connecting';
      clearTimeout(run.timeout);
      run.timeout = setTimeout(() => void this.stop(run, 'The voice connection timed out.'), 60_000);
    } else if (code === 'in_call_not_recording' || code === 'recording_permission_allowed') {
      if (run.authorized && code === 'in_call_not_recording') return this.stop(run, 'Live audio permission was revoked.');
      if (!run.authorized && run.state !== 'waiting_permission') {
        run.state = 'waiting_permission';
        run.timeout = setTimeout(() => void this.stop(run, 'Host approval timed out.'), 90_000);
      }
    } else if (code === 'in_waiting_room') {
      if (run.authorized) return this.stop(run, 'The agent was returned to the waiting room.');
      clearTimeout(run.timeout);
      run.state = 'waiting_room';
    }
    // A slow queue read or voice acknowledgment must not delay permission checks.
    void run.session?.checkUnanswered().catch(() => { console.warn('Could not check pending Zoom questions.'); });
    run.poll = setTimeout(() => void this.watch(run, id), this.api.pollMs);
  }

  private activeSession(agentId: string, meetingId: string) {
    const run = this.meetings.get(agentId);
    if (!run?.authorized || run.meetingId !== meetingId || !run.session) {
      throw new ZoomError('This meeting is not active for this agent.', 409);
    }
    return run.session;
  }

  async shareScreen(agentId: string, command: ScreenCommand, meetingId?: string): Promise<ScreenResult> {
    const run = this.meetings.get(agentId);
    if (command.kind === 'ready') {
      if (!run || run.abort.signal.aborted) throw new ZoomError('This meeting has ended.', 409);
      run.browser = command.address;
      return run.presentation?.snapshot ?? { state: 'idle' };
    }
    if (!run?.authorized || run.state !== 'speaking' || !run.presentation || (meetingId && meetingId !== run.meetingId)) {
      throw new ZoomError('Join a Zoom meeting and wait for voice to connect before sharing.', 409);
    }
    return run.presentation.run(command);
  }

  async chat(agentId: string, command: ChatCommand): Promise<void> {
    const run = this.meetings.get(agentId);
    const botId = run?.botId;
    if (!run?.authorized || run.state !== 'speaking' || !run.session || !botId) {
      throw new ZoomError('Join a Zoom meeting and wait for voice to connect before sending chat.', 409);
    }
    await run.session.chat(command, async recipient => {
      try {
        await run.recall.sendChat(botId, command.text, recipient);
      } catch {
        throw new ZoomError('Could not confirm Zoom chat delivery. Check the meeting chat permissions before retrying.', 502);
      }
    });
  }

  async context(agentId: string, update: MeetingUpdate): Promise<void> {
    await this.activeSession(agentId, update.meetingId).context(update);
  }

  say(agentId: string, { meetingId, text }: TalkRequest): Promise<TalkResult> {
    return this.activeSession(agentId, meetingId).say(text);
  }

  activity(agentId: string): ZoomActivity | null {
    const run = this.meetings.get(agentId);
    if (!run) return null;
    const activity = run.session?.activity();
    return {
      id: run.meetingId,
      startedAt: run.capture?.start.startedAt ?? run.startedAt,
      state: run.state,
      title: run.capture?.start.title ?? run.title,
      ...(activity?.voiceConnectedAt ? { voiceConnectedAt: activity.voiceConnectedAt } : {}),
      requests: activity?.requests ?? [],
    };
  }

  liveConversation(agentId: string, meetingId: string): LiveTranscript | null {
    const run = this.meetings.get(agentId);
    if (!run?.authorized || run.meetingId !== meetingId || run.state === 'leaving' || run.state === 'leave_failed') return null;
    return run.session?.liveConversation() ?? null;
  }

  transcript(agentId: string, query: LiveQuery): LiveTranscript {
    return this.activeSession(agentId, query.meetingId).transcript(query);
  }

  async leave(agentId: string, meetingId?: string, reason = 'You left with anima zoom leave.'): Promise<ZoomStatus> {
    const run = this.meetings.get(agentId);
    if (meetingId && run?.meetingId !== meetingId) throw new ZoomError('This meeting is no longer active.', 409);
    if (run) {
      if (run.state === 'leave_failed') this.errors.delete(agentId);
      await this.stop(run, undefined, { reason });
    }
    return this.status(agentId);
  }

  // After an error the others may still be in the call. The agent hears that, and why it left.
  private async stop(run: Meeting, error?: string,
    { ended = false, reason = error, cutOff = !!error }: { ended?: boolean; reason?: string; cutOff?: boolean } = {}): Promise<void> {
    if (run.stopping) return run.stopping;
    run.left ??= { ...(reason && { reason }), ...(cutOff && { cutOff }) };
    run.session?.flush();
    run.authorized = false;
    run.state = 'leaving';
    run.interruption ??= error;
    run.capture?.stop();
    const session = run.session;
    const closed = session?.close();
    run.abort.abort();
    if (run.browser) void closeBrowser(run.browser);
    clearTimeout(run.deadline);
    clearTimeout(run.timeout);
    clearTimeout(run.poll);
    if (error) this.errors.set(run.agentId, error);
    run.stopping = (async () => {
      const [rest = []] = await Promise.all([closed, run.creating?.catch(() => undefined)]);
      if (run.capture && new AgentService(run.agentId).exists()) {
        const unread = await withdrawMeetingNotices(run.agentId, run.meetingId).catch(() => {
          console.warn('Could not withdraw stale Zoom notices.');
          return [];
        });
        // A retry finds only what is left.
        run.unread = [...(run.unread ?? []), ...unread];
      }
      const id = run.botId;
      if (id && !ended && !run.departed) {
        // A manual cancellation stays silent even if Recall needs a retry
        // on the next startup. Keep the bot ID until departure is confirmed.
        if (!run.capture && !run.interruption) {
          await zoomHomeStore.update(home => ({
            ...home, bots: home.bots.map(bot => bot.id === id ? { ...bot, pendingJoin: undefined } : bot),
          })).catch(() => { console.warn('Could not save Zoom cancellation before leaving.'); });
        }
        try {
          await run.recall.leave(id);
        } catch {
          const status = await run.recall.status(id).catch(() => undefined);
          if (!status || !terminal.has(status.code)) throw new Error('Departure not confirmed');
        }
        if (run.left?.cutOff && run.capture && session?.hasJoined !== false) await this.checkWhyItLeft(run, id);
      }
      run.departed = true;
      if (new AgentService(run.agentId).exists()) {
        const record = await run.capture?.finish(Boolean(run.interruption), session?.activity());
        if (run.joinAccepted && run.interruption && !session?.hasJoined) {
          const meeting = run.capture?.start ?? {
            id: run.meetingId, startedAt: run.startedAt, title: run.title ?? 'Zoom meeting',
          };
          await notifyMeetingOutcome(run.agentId, { kind: 'meeting_join_failed', meeting, reason: run.interruption });
        } else if (record) {
          const segments = [...(run.unread ?? []), ...rest];
          await notifyMeetingOutcome(run.agentId, {
            kind: 'meeting_ended', meeting: record, ...run.left, ...(segments.length && { segments }),
          });
        }
        if (record?.transcript === 'unavailable' && !run.interruption) {
          this.errors.set(run.agentId, 'The meeting ended without any transcript text.');
        }
      }
      if (id) await zoomHomeStore.update((home) => ({
        ...home, bots: home.bots.filter((bot) => bot.id !== id),
      }));
      this.meetings.delete(run.agentId);
    })().catch(() => {
      run.state = 'leave_failed';
      run.stopping = undefined;
      this.errors.set(run.agentId, run.departed
        ? 'The agent left Zoom. Could not finish saving its history. Retry to finish.'
        : 'Could not confirm departure. Remove the agent in Zoom or retry Leave.');
    });
    return run.stopping;
  }

  // When the host ends the meeting or removes the agent, its voice can close before
  // Recall reports why. Wait until Recall has the bot out of the call, so the agent
  // isn't told that it dropped out and can go back.
  private async checkWhyItLeft(run: Meeting, id: string) {
    const giveUpAt = Date.now() + 10_000;
    while (!this.closing) {
      const status = await run.recall.status(id).catch(() => undefined);
      if (status && terminal.has(status.code)) {
        const reason = leaveReason(status);
        if (!reason) return;
        run.left = { reason };
        this.errors.delete(run.agentId);
        return;
      }
      if (Date.now() > giveUpAt) return;
      await wait(this.api.pollMs / 4);
    }
  }

  async retireInterruptedMeetings() {
    const { bots, recallKey, region } = await zoomHomeStore.read();
    if (!recallKey) return;
    await this.ensureBridge();
    const recall = this.api.createRecall({ apiKey: recallKey, region });
    await Promise.all(bots.map(({ id, agentId, startedAt, pendingJoin, meeting }) => {
      const run: Meeting = {
        agentId, meetingId: meeting?.id ?? pendingJoin?.id ?? newMeetingId(), startedAt,
        title: pendingJoin?.title, joinAccepted: !!pendingJoin && !meeting,
        state: 'leaving', abort: new AbortController(), authorized: false, recall, botId: id,
      };
      if (meeting) run.capture = new MeetingCapture(agentId, meeting);
      this.meetings.set(agentId, run);
      return this.stop(run, run.joinAccepted
        ? 'The Anima dashboard restarted before you could join.'
        : 'The dashboard restarted. Invite the agent again.', { reason: 'The Anima dashboard restarted.' });
    }));
  }

  async shutdown() {
    this.closing = true;
    await Promise.all([...this.meetings.values()].map((run) => {
      const pending = run.joinAccepted && !run.capture && !run.abort.signal.aborted;
      return this.stop(run, pending ? 'The Anima dashboard stopped before you could join.' : undefined,
        { reason: 'The Anima dashboard stopped or restarted.', cutOff: true });
    }));
    const closeBridge = await this.bridge;
    await closeBridge?.();
  }
}
