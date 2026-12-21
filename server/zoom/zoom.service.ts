import type { MeetingOptions, ZoomMeetingState, ZoomSettingsRequest, ZoomStatus, ZoomVoice } from '../../shared/zoom.js';
import { AgentService } from '../agents/agent.service.js';
import { MeetingCapture } from '../meetings/meeting.service.js';
import { defaultServerSettingsService } from '../settings/settings.service.js';
import { zoomHomeStore } from '../storage/schema/zoom.store.js';
import { consultZoomAgent } from './consult.service.js';
import { meetingLink, ZoomError } from './invite.js';
import { openLive } from './live.js';
import { ZoomMedia } from './media.js';
import { previewVoice } from './preview.js';
import { createRecall } from './recall.js';

const MINUTES = 60;
const terminal = new Set(['call_ended', 'done', 'fatal']);
const mediaFailures = new Set(['peer-failed', 'mic-failed', 'audio-failed', 'live-failed', 'session-closed', 'sideband-closed']);

interface Meeting {
  agentId: string;
  startedAt: string;
  state: ZoomMeetingState;
  abort: AbortController;
  authorized: boolean;
  statusLostAt?: number;
  capture?: MeetingCapture;
  interrupted?: boolean;
  departed?: boolean;
  recall: ReturnType<typeof createRecall>;
  creating?: Promise<string>;
  botId?: string;
  poll?: NodeJS.Timeout;
  timeout?: NodeJS.Timeout;
  deadline?: NodeJS.Timeout;
  stopping?: Promise<void>;
}

async function checkRoute(pageUrl: string, signal: AbortSignal) {
  const response = await fetch(pageUrl, {
    method: 'HEAD', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
  });
  if (response.status !== 204) throw new Error('unreachable');
}

const defaults = {
  createRecall, openLive, checkRoute, previewVoice, consultZoomAgent,
  pollMs: 2_000,
};

// One owner across the web host's listeners, including CLI invitations.
export class ZoomService {
  private readonly meetings = new Map<string, Meeting>();
  private readonly errors = new Map<string, string>();
  private readonly api: typeof defaults;
  private saving = false;
  private closing = false;
  private previewing = false;

  constructor(readonly media = new ZoomMedia(), api: Partial<typeof defaults> = {}) {
    this.api = { ...defaults, ...api };
  }

  async status(agentId: string): Promise<ZoomStatus> {
    const [agent, home, { publicUrl }] = await Promise.all([
      new AgentService(agentId).getConfig(),
      zoomHomeStore.read(), defaultServerSettingsService.getPublicUrl(),
    ]);
    const meeting = this.meetings.get(agentId);
    return {
      enabled: agent.zoom?.enabled ?? false, voice: agent.zoom?.voice ?? 'bailin',
      publicUrl: publicUrl ?? null, region: home.region,
      hasRecallKey: !!home.recallKey, hasOpenAIKey: !!home.openAIKey,
      meeting: meeting ? { state: meeting.state, startedAt: meeting.startedAt } : null,
      lastError: this.errors.get(agentId) ?? null,
    };
  }

  async configure(agentId: string, input: ZoomSettingsRequest): Promise<ZoomStatus> {
    if (this.saving) throw new ZoomError('Zoom settings are being saved. Try again.', 409);
    this.saving = true;
    try {
      const current = await this.status(agentId);
      if (current.meeting) throw new ZoomError('Leave this meeting before changing Zoom settings.', 409);
      const region = input.region ?? current.region;
      const changed = input.recallKey || input.openAIKey || region !== current.region;
      if (changed && this.meetings.size) throw new ZoomError('Wait until all meetings end to change shared keys.', 409);
      if (region !== current.region && !input.recallKey) throw new ZoomError('Enter a Recall key for the new region.');
      if (input.enabled && (!current.publicUrl || !(input.openAIKey || current.hasOpenAIKey)
        || !(input.recallKey || current.hasRecallKey))) {
        throw new ZoomError('Set the public address and both API keys first.');
      }
      if (input.recallKey) {
        try {
          await this.api.createRecall({ apiKey: input.recallKey, region }).check();
        } catch {
          throw new ZoomError('Could not verify the Recall key. Check the region and key.');
        }
      }
      if (changed) {
        await zoomHomeStore.update((home) => ({
          ...home, region, recallKey: input.recallKey ?? home.recallKey, openAIKey: input.openAIKey ?? home.openAIKey,
        }));
      }
      await new AgentService(agentId).updateConfig((agent) => ({
        ...agent, zoom: { enabled: input.enabled, voice: input.voice },
      }));
      this.errors.delete(agentId);
      return await this.status(agentId);
    } finally {
      this.saving = false;
    }
  }

  async preview(agentId: string, voice: ZoomVoice, openAIKey?: string): Promise<Buffer> {
    await new AgentService(agentId).getConfig();
    const apiKey = openAIKey ?? (await zoomHomeStore.read()).openAIKey;
    if (!apiKey) throw new ZoomError('Enter the OpenAI project key first.');
    if (this.previewing) throw new ZoomError('A preview is already playing.', 409);
    this.previewing = true;
    try {
      return await this.api.previewVoice(apiKey, voice);
    } catch {
      throw new ZoomError('Voice preview failed. Check GPT Live access for this project.', 502);
    } finally {
      this.previewing = false;
    }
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
    if (!publicUrl || !recallKey || !openAIKey) throw new ZoomError('Finish Zoom setup in Profile → Connections → Zoom first.');
    if (this.saving || this.closing) throw new ZoomError('Zoom setup is changing. Try again shortly.', 409);
    if (this.meetings.has(agentId) || home.bots.some((bot) => bot.agentId === agentId)) throw new ZoomError('Already in a Zoom meeting. Leave it before joining another.', 409);
    const run: Meeting = {
      agentId, startedAt: new Date().toISOString(), state: 'joining',
      abort: new AbortController(), authorized: false, recall: this.api.createRecall({ apiKey: recallKey, region }),
    };
    this.meetings.set(agentId, run);
    this.errors.delete(agentId);
    const { signal } = run.abort;
    const { displayName, role } = agent.profile;
    const onEvent = (key: string) => {
      if (signal.aborted) return;
      if (key === 'peer-ready' && run.authorized) {
        clearTimeout(run.timeout);
        run.state = 'speaking';
      }
      if (mediaFailures.has(key)) void this.stop(run, 'The voice connection closed. Check GPT Live access and the public address.');
    };
    run.deadline = setTimeout(() => void this.stop(run, 'The 60-minute meeting limit was reached.'), MINUTES * 60_000);
    try {
      const { pageUrl, mixedAudioUrl } = this.media.publish({
        signal, displayName, onEvent, publicUrl, saveTranscript: options.saveTranscript,
        canSend: () => run.authorized && !signal.aborted,
        getBotId: () => run.botId,
        connect: (offer) => {
          if (!run.authorized || signal.aborted) throw new ZoomError('Waiting for host permission.', 403);
          return this.api.openLive({
            apiKey: openAIKey, offer, displayName, role, voice: settings.voice, signal, log: onEvent,
            meeting: options,
            onTranscript: (fragment) => {
              if (run.authorized && !signal.aborted) run.capture?.receive(fragment);
            },
            reason: ({ text, signal }) => this.api.consultZoomAgent({ agentId, text, signal }),
          });
        },
      });
      await this.api.checkRoute(pageUrl, signal);
      signal.throwIfAborted();
      run.creating = run.recall.join({ meetingUrl, pageUrl, mixedAudioUrl, minutes: MINUTES, displayName })
        .then(async (id) => {
          run.botId = id;
          await zoomHomeStore.update((current) => ({
            ...current, bots: [...current.bots, { agentId, id, startedAt: run.startedAt }],
          }));
          return id;
        });
      const id = await run.creating;
      signal.throwIfAborted();
      void this.watch(run, id, options);
    } catch {
      if (signal.aborted) throw new ZoomError('Meeting invitation cancelled.', 409);
      const message = run.creating ? 'Could not join Zoom. Check the invitation and Recall account.'
        : 'The Zoom media page is unreachable. Check the public address and /webhooks/zoom/ forwarding.';
      await this.stop(run, message);
      throw new ZoomError(message, 502);
    }
    return this.status(agentId);
  }

  private async watch(run: Meeting, id: string, options: MeetingOptions) {
    const code = await run.recall.status(id).catch(() => undefined);
    if (run.abort.signal.aborted) return;
    if (!code) {
      // A short outage is recoverable. A prolonged one leaves us unable to check
      // host approval, so shut down media and attempt departure.
      run.statusLostAt ??= Date.now();
      if (Date.now() - run.statusLostAt > 30_000) return this.stop(run, 'Lost contact with Recall.');
    } else {
      run.statusLostAt = undefined;
    }
    if (code && terminal.has(code)) {
      return this.stop(run, code === 'fatal' ? 'Recall could not join or stay in this meeting.' : undefined, true);
    }
    // A lobby visit is not attendance. Persist the attendance ID before releasing
    // the voice page so a restart can still finalize any saved fragments.
    if (!run.capture && (code === 'in_call_recording' || code === 'in_call_not_recording' || code === 'recording_permission_allowed')) {
      const capture = MeetingCapture.admitted(run.agentId, options.title, options.saveTranscript === true);
      run.capture = capture;
      try {
        await zoomHomeStore.update((home) => ({
          ...home, bots: home.bots.map((bot) => bot.id === id ? { ...bot, meeting: capture.start } : bot),
        }));
      } catch {
        return this.stop(run, 'Could not prepare the meeting record. Check the Anima home.');
      }
      if (run.abort.signal.aborted) return;
    }
    if (code === 'recording_permission_denied') return this.stop(run, 'The host declined live audio capture.');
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
    run.poll = setTimeout(() => void this.watch(run, id, options), this.api.pollMs);
  }

  async leave(agentId: string): Promise<ZoomStatus> {
    const run = this.meetings.get(agentId);
    if (run) {
      if (run.state === 'leave_failed') this.errors.delete(agentId);
      await this.stop(run);
    }
    return this.status(agentId);
  }

  private async stop(run: Meeting, error?: string, ended = false): Promise<void> {
    if (run.stopping) return run.stopping;
    run.authorized = false;
    run.state = 'leaving';
    run.interrupted ||= Boolean(error);
    run.capture?.stop();
    run.abort.abort();
    clearTimeout(run.deadline);
    clearTimeout(run.timeout);
    clearTimeout(run.poll);
    if (error) this.errors.set(run.agentId, error);
    run.stopping = (async () => {
      await run.creating?.catch(() => undefined);
      const id = run.botId;
      if (id && !ended && !run.departed) {
        try {
          await run.recall.leave(id);
        } catch {
          const code = await run.recall.status(id).catch(() => '');
          if (!terminal.has(code)) throw new Error('Departure not confirmed');
        }
      }
      run.departed = true;
      if (run.capture && new AgentService(run.agentId).exists()) {
        const record = await run.capture.finish(Boolean(run.interrupted));
        if (record.transcript === 'unavailable' && !error) {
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

  async retireInterruptedMeetings() {
    const { bots, recallKey, region } = await zoomHomeStore.read();
    if (!recallKey) return;
    const recall = this.api.createRecall({ apiKey: recallKey, region });
    await Promise.all(bots.map(({ id, agentId, startedAt, meeting }) => {
      const run: Meeting = {
        agentId, startedAt, state: 'leaving', abort: new AbortController(), authorized: false, recall, botId: id,
      };
      if (meeting) run.capture = new MeetingCapture(agentId, meeting);
      this.meetings.set(agentId, run);
      return this.stop(run, 'The dashboard restarted. Invite the agent again.');
    }));
  }

  async shutdown() {
    this.closing = true;
    await Promise.all([...this.meetings.values()].map((run) => this.stop(run)));
  }
}
