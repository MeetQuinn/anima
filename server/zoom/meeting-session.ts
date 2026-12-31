import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

import { privateRequest, type LiveQuery, type LiveTranscript, type MeetingActivityRequest, type MeetingStart, type MeetingSummary, type MeetingUpdate, type TalkResult, type TranscriptFragment } from '../../shared/meeting.js';
import { wakeQueueServiceForAgent } from '../inbox/wake-queue.service.js';
import { segments, type MeetingCapture } from '../meetings/meeting.service.js';
import type { ChatCommand } from './chat-command.js';
import { currentStep } from './current-step.js';
import type { ZoomChatMessage } from './media.js';
import { ZoomError } from './invite.js';
import type { openLive } from './live.js';
import { PART_INTRO, PAUSE_MS, speechMs, TalkPart } from './talk-part.js';

type Voice = Awaited<ReturnType<typeof openLive>>;
// With `replyId`, the request was about a private message, and so is its chat reply.
type Pending = { delegationId: string; replyId?: string; sending: boolean; createdAt: string };
const maxHeardChars = 1200;
// Often enough to answer "how's it going?", without filling the voice's context.
const stepEveryMs = 8_000;
// With no new step to tell, people still wait.
const waitEveryMs = 15_000;
const maxStepChars = 200;
const betweenPartsMs = 5_000;
const isPrivateMessage = (part: TranscriptFragment) => Boolean(part.private) && part.speaker === 'room';

function newRequestId() {
  return 'req_' + randomUUID().replaceAll('-', '');
}

// The full message goes to the backend. Bound this context update in UTF-8
// bytes so even unusual pasted text fits Live's token limit.
function chatContext(line: TranscriptFragment) {
  const where = line.private ? 'private Zoom chat, which only one other person can see' : 'public Zoom chat';
  const prefix = line.speaker === 'agent' ? `You sent this in ${where}. No need to repeat it aloud. `
    : line.private ? `Someone typed in ${where}. Delegate if it needs a reply. `
      : `Someone typed in ${where}. Decide whether to respond or delegate. `;
  const text = prefix + JSON.stringify({ name: line.speakerName?.slice(0, 64), text: line.text });
  if (Buffer.byteLength(text) <= 480) return text;
  let preview = '';
  for (const char of text) {
    if (Buffer.byteLength(preview) + Buffer.byteLength(char) > 440) break;
    preview += char;
  }
  return preview + '… [your backend gets the full message]';
}

// Zoom clients differ in how they send line breaks.
function chatKey(text: string) {
  return text.replace(/\s+/g, ' ').trim();
}

// The end of what was handed over, in whole turns. The transcript has the rest.
function lastTurns(excerpt: TranscriptFragment[]) {
  const turns: TranscriptFragment[] = [];
  let chars = 0;
  for (const line of excerpt.filter(part => part.speaker === 'room' && part.text.trim()).reverse()) {
    chars += line.text.length;
    if (turns.length && chars > maxHeardChars) break;
    turns.unshift({ ...line, text: line.text.trim() });
  }
  return turns;
}

function queued(id: string) {
  const now = new Date().toISOString();
  return { id, receivedAt: now, handling: { createdAt: now, updatedAt: now, status: 'queued' as const } };
}

// One voice connection, one agent inbox. Provider IDs never need to leave this process.
export class MeetingSession {
  private readonly queue;
  private readonly seen = new Set<string>();
  private readonly pending = new Map<string, Pending>();
  // Requests that carry a private message, from the moment the voice hands it over.
  private readonly privateRequests = new Set<string>();
  // Inbox items with a private message. The agent can go on with one after its reply, until its turn ends.
  private readonly privateItems = new Set<string>();
  private readonly privateReplies = new Map<string, { participantId: string; sending: boolean }>();
  private readonly sentChats = new Set<string>();
  private readonly activities = new Map<string, MeetingActivityRequest>();
  private readonly archive: TranscriptFragment[] = [];
  private started = performance.now();
  // What the agent hasn't been given yet. Each request takes all of it, and the end of the call the rest.
  private unheard: TranscriptFragment[] = [];
  private toldStep = { text: '', at: 0 };
  private talk?: TalkPart;
  // How much of the last part the voice may still say, and when it last spoke.
  private talkLeft = 0;
  private voiceEndMs = 0;
  // Where the last part ended in the archive, if the talk can go on from there.
  private talkedUntil = Infinity;
  // Steps up to here may have been about a private message.
  private privateUntil = '';
  private closed = false;
  private writing = Promise.resolve();
  private voice?: Voice;
  private voiceConnectedAt?: string;

  constructor(private readonly agentId: string, private readonly zoomName: string, private readonly capture: Pick<MeetingCapture, 'start' | 'receive'>,
    private readonly people: () => string[] | undefined = () => undefined) {
    this.queue = wakeQueueServiceForAgent(agentId);
  }

  get meeting() {
    return this.capture.start;
  }

  attach(voice: Voice) {
    if (this.closed) return;
    this.voice = voice;
  }

  /** Take in the words still waiting for a name before the meeting closes. */
  flush() {
    this.voice?.flush();
  }

  get hasJoined() {
    return Boolean(this.voiceConnectedAt);
  }

  joined() {
    if (this.closed || this.voiceConnectedAt) return;
    // Exclude time spent creating the WebRTC session from chat timestamps.
    this.started = performance.now();
    this.voiceConnectedAt = new Date().toISOString();
    this.writing = this.writing.then(async () => {
      await this.queue.enqueue({
        ...queued('meeting-joined:' + this.meeting.id), kind: 'meeting_joined', meeting: this.meeting,
      });
    }).catch(() => { console.warn('Could not notify the agent of Zoom attendance.'); });
  }

  hear(fragment: TranscriptFragment) {
    if (this.closed || !fragment.text) return;
    // Speech can arrive before the page reports peer-ready.
    this.joined();
    // The room's record is for everyone who was there. A private message is not.
    if (!fragment.private) {
      this.capture.receive(fragment);
      this.archive.push(fragment);
    }
    this.unheard.push(fragment);
    this.talk?.hear(fragment);
    if (fragment.speaker === 'agent' && !fragment.medium) {
      const silent = fragment.startMs - this.voiceEndMs > PAUSE_MS;
      if (!this.talk) this.talkLeft = silent ? 0 : Math.max(0, this.talkLeft - speechMs(fragment.text));
      this.voiceEndMs = fragment.endMs;
    }
  }

  receiveChat(message: ZoomChatMessage) {
    if (this.closed) return;
    const { participantId, name, text, to } = message;
    // Recall doesn't say whether it returns the agent's own chat, or under which
    // participant ID. Someone else can use the same name, so match the text too.
    if (name === this.zoomName && this.sentChats.has(chatKey(text))) return;
    if (to === 'everyone') {
      void this.takeChat({ speaker: 'room', text }, message);
      return;
    }
    const requestId = newRequestId();
    this.privateReplies.set(requestId, { participantId, sending: false });
    // "Let me check your notice period" would tell the room what the message said.
    // It can hand the message over again, even after the reply. See finish().
    this.voice?.setQuiet(true);
    void this.takeChat({ speaker: 'room', text, private: true, replyId: requestId }, message).then(told => {
      if (!told) this.passOn(requestId);
    });
  }

  // Nobody else would tell the agent about this private message.
  private passOn(requestId: string) {
    this.writing = this.writing.then(async () => {
      // A request may have taken it along. If the call or its sender is gone, the rest of the words takes it.
      const turn = this.unheard.find(part => part.replyId === requestId);
      if (!turn || this.closed || !this.privateReplies.has(requestId)) return;
      this.unheard = this.unheard.filter(part => part !== turn);
      const item = {
        ...queued('zoom:' + requestId), kind: 'zoom_dm' as const, meeting: this.meeting, requestId, name: turn.speakerName, text: turn.text,
      };
      this.privateItems.add(item.id);
      try { await this.queue.enqueue(item); } catch {
        this.unheard.unshift(turn);
        console.warn('Could not deliver a private Zoom message.');
      }
    });
  }

  participantLeft(id: string) {
    for (const [requestId, reply] of this.privateReplies) {
      if (reply.participantId === id) this.privateReplies.delete(requestId);
    }
  }

  // Everything said or typed in the call reaches the voice first, and the voice
  // decides what to hand over. Resolves to whether the voice was told.
  private async takeChat(chat: Pick<TranscriptFragment, 'speaker' | 'text' | 'private' | 'replyId'>, sender?: ZoomChatMessage, delegationId?: string) {
    const at = Math.max(Math.round(performance.now() - this.started), this.archive.at(-1)?.endMs ?? 0);
    const turn: TranscriptFragment = { ...chat, medium: 'chat', startMs: at, endMs: at };
    if (sender) {
      turn.speakerId = sender.participantId;
      if (sender.name) turn.speakerName = sender.name;
    }
    this.hear(turn);
    // A failed context acknowledgment must never cause a second send to Zoom.
    try {
      if (!this.voice) return false;
      await this.voice.update('inform', chatContext(turn), delegationId);
      return true;
    } catch {
      console.warn('Could not update Zoom voice with chat.');
      return false;
    }
  }

  async chat(command: ChatCommand, send: (recipient: string) => Promise<void>) {
    const id = command.kind === 'reply' ? command.requestId : undefined;
    const asked = id ? this.pending.get(id) : undefined;
    const replyId = asked ? asked.replyId : id;
    const direct = replyId ? this.privateReplies.get(replyId) : undefined;
    // Answering a private message also answers the request that was about it.
    const requestId = asked ? id : [...this.pending].find(([, item]) => replyId && item.replyId === replyId)?.[0];
    const room = requestId ? this.pending.get(requestId) : undefined;
    // Never fall back to everyone when the private route is gone.
    if (id && !(replyId ? direct : room)) throw new ZoomError('This Zoom request is no longer pending.', 409);
    if (direct?.sending || room?.sending) throw new ZoomError('An update is in progress for this request.', 409);
    if (direct) direct.sending = true;
    if (room) room.sending = true;
    this.sentChats.add(chatKey(command.text));
    try {
      await send(direct?.participantId ?? 'everyone');
      if (this.closed) return;
      if (replyId) this.privateReplies.delete(replyId);
      if (requestId) {
        this.finish(requestId);
        const activity = this.activities.get(requestId);
        if (activity) Object.assign(activity, { state: 'result', reply: command.text, replyMedium: 'chat', repliedAt: new Date().toISOString() });
      }
      void this.takeChat({ speaker: 'agent', text: command.text, ...(direct ? { private: true } : {}) }, undefined, room?.delegationId);
    } finally {
      if (direct) direct.sending = false;
      if (room) room.sending = false;
    }
  }

  private finish(requestId: string) {
    this.pending.delete(requestId);
    // The voice can revisit a private message at the next pause, even after a reply.
    // Keep the privacy reminder until a request only about the room has finished.
    if (this.privateRequests.delete(requestId) || this.privateRequests.size || this.unheard.some(isPrivateMessage)) return;
    this.voice?.setQuiet(false);
  }

  get requests() {
    return [...this.pending.keys()];
  }

  activity() {
    return {
      requests: [...this.activities.values()].map((request) => ({ ...request })),
      ...(this.voiceConnectedAt ? { voiceConnectedAt: this.voiceConnectedAt } : {}),
    };
  }

  private takeUnheard(offsetMs?: number) {
    // Live's offset refers to audio. A typed turn can arrive in complete silence,
    // with the last audio offset still behind the chat we already showed Live.
    const before = (part: TranscriptFragment) => part.medium === 'chat' || offsetMs === undefined || part.startMs <= offsetMs;
    const taken = this.unheard.filter(before);
    if (!taken.some(part => part.speaker === 'room' && part.text.trim())) return;
    this.unheard = this.unheard.filter(part => !before(part));
    return taken;
  }

  delegate(delegationId: string, offsetMs?: number) {
    if (this.closed || this.seen.has(delegationId)) return;
    // The voice callback can beat the page's peer-ready HTTP event.
    this.joined();
    this.seen.add(delegationId);
    const requestId = newRequestId();
    // Take the snapshot now so a second question arriving during a slow disk write
    // cannot become part of the first. Some transcript events lag the delegation.
    const take = () => {
      const taken = this.takeUnheard(offsetMs);
      if (taken?.some(isPrivateMessage)) {
        this.privateRequests.add(requestId);
        this.privateItems.add('zoom:' + requestId);
      }
      return taken;
    };
    let heard = take();
    let delivered = false;
    this.writing = this.writing.then(async () => {
      if (this.closed) return;
      if (!heard) {
        await wait(300);
        if (this.closed) return;
        // By now the words are here, but they can still be waiting for a name.
        await new Promise<void>(taken => {
          const retake = () => { heard = take(); taken(); };
          if (this.voice) this.voice.afterWords(retake);
          else retake();
        });
        if (this.closed) return;
      }
      if (!heard) throw new Error('No new room input');
      const turns = segments(heard);
      const replyId = privateRequest(turns);
      const createdAt = new Date().toISOString();
      this.pending.set(requestId, { delegationId, replyId, sending: false, createdAt });
      // The dashboard shows what the room said, not what someone wrote privately.
      if (!replyId) this.activities.set(requestId, {
        id: requestId, createdAt, state: 'pending',
        heard: lastTurns(turns.filter(part => !part.private)),
      });
      await this.queue.enqueue({
        ...queued('zoom:' + requestId), kind: 'zoom_consult', meeting: this.meeting, requestId, people: this.people(), segments: turns,
      });
      delivered = true;
    }).catch(() => {
      if (this.pending.has(requestId)) this.finish(requestId);
      const activity = this.activities.get(requestId);
      if (activity) activity.state = 'unanswered';
      if (this.closed) return;
      // Without new words, asking again fails the same way. Give the voice the whole fact, or it keeps retrying aloud.
      this.reportUnanswered(heard ? 'This request did not reach your backend.'
        : this.pending.size ? 'Your backend already has those words. Nothing new has been said since.'
          : "This request was not sent. Your backend can't take it again until someone says or types something new.", delegationId);
    }).finally(() => {
      // The next request or the end of the call takes these words along instead.
      if (heard && !delivered) this.unheard.unshift(...heard);
    });
  }

  // The queue retains the item through steering, retries and restarts. Only
  // after it settles can we tell that a turn ended without closing the request.
  async checkUnanswered() {
    const candidates = this.requests;
    if (!candidates.length || this.closed) return;
    const privateItems = [...this.privateItems];
    // A request becomes addressable just before its enqueue hits disk.
    await this.writing;
    const active = new Set((await this.queue.list()).map(item => item.id));
    for (const id of privateItems) if (!active.has(id)) {
      this.privateItems.delete(id);
      this.privateUntil = new Date().toISOString();
    }
    for (const id of candidates) {
      const request = this.pending.get(id);
      if (this.closed || !this.voice) return;
      if (!request || request.sending || active.has('zoom:' + id)) continue;
      this.finish(id);
      const activity = this.activities.get(id);
      if (activity) activity.state = 'unanswered';
      this.reportUnanswered("Your backend ended this request without a result. It can't take it again until someone says or types something new.", request.delegationId);
    }
    await this.tellStep();
  }

  // Only an explicit progress update tells us that someone is waiting for work.
  // A new discussion shouldn't start a clock or reset one that's already running.
  private async tellStep() {
    const work = [...this.pending].find(([id]) => this.activities.get(id)?.state === 'progress');
    // In a talk the voice would say it aloud.
    if (!work || this.talk) return;
    const [id, request] = work;
    // What it does about a private message stays out of the room. An answer on its way ends the work.
    const canTell = () => this.pending.has(id) && !request.sending && !this.privateItems.size && !this.closed;
    if (!canTell() || Date.now() - this.toldStep.at < stepEveryMs) return;
    const step = await currentStep(this.agentId);
    if (!canTell()) return;
    const begun = step && step.startedAt >= request.createdAt;
    const text = step && step.startedAt > this.privateUntil ? step.text : undefined;
    const isNews = begun && text && text !== this.toldStep.text;
    const asked = Date.parse(request.createdAt);
    if (!isNews && Date.now() - Math.max(asked, this.toldStep.at) < waitEveryMs) return;
    this.toldStep = { text: begun && text || this.toldStep.text, at: Date.now() };
    const waited = Math.round((Date.now() - asked) / 1000);
    const status = begun || !step ? `Still working on it, no result yet after ${waited} seconds.`
      : `Not started on this yet, ${waited} seconds so far: still busy with something from before.`;
    const short = text && text.length > maxStepChars ? text.slice(0, maxStepChars) + '…' : text;
    await this.voice?.update('inform', short ? `${status} Right now: ${short}` : status, request.delegationId);
  }

  // The voice followed the whole conversation, so it gets the fact and decides
  // whether anyone needs to hear it.
  private reportUnanswered(fact: string, delegationId: string) {
    void this.voice?.update('inform', fact, delegationId)
      .catch(() => { console.warn('Could not tell Zoom voice that a request went unanswered.'); });
  }

  async context(update: MeetingUpdate) {
    if (this.closed || !this.voice) throw new ZoomError('Voice is not connected.', 409);
    const { kind, requestId } = update;
    if (kind === 'inform') return this.voice.update(kind, update.text);
    const request = requestId && this.pending.get(requestId);
    if (!request || !requestId) throw new ZoomError('This meeting request is no longer pending.', 409);
    if (request.sending) throw new ZoomError('An update is in progress for this request.', 409);
    const activity = this.activities.get(requestId);
    if (kind === 'noted') {
      if (activity?.state === 'progress') throw new ZoomError('Work is in progress. Finish it with a result, chat reply or cancel.', 409);
      // Older versions reject the entire meeting index on an unknown state.
      // The tool audit records 'noted'. The meeting has a result without a reply.
      if (activity) activity.state = 'result';
      this.finish(requestId);
      return;
    }
    request.sending = true;
    try {
      await this.voice.update(kind, update.text, request.delegationId);
      if (activity) {
        activity.state = kind;
        if (kind === 'result') Object.assign(activity, { reply: update.text.trim(), repliedAt: new Date().toISOString() });
      }
      if (kind !== 'progress') this.finish(requestId);
    } finally {
      request.sending = false;
    }
  }

  /** Gives the voice one part of a talk. Resolves when the next part can follow, or when the talk was cut short. */
  async say(text: string): Promise<TalkResult> {
    if (this.closed || !this.voice) throw new ZoomError('Voice is not connected.', 409);
    this.talk?.finish('stopped');
    let talkedUntil = Infinity;
    const part = this.talk = new TalkPart(text, this.talkLeft, this.voiceEndMs);
    // Someone may have spoken up or typed while the screen changed.
    const now = performance.now() - this.started;
    for (const words of this.archive.slice(this.talkedUntil)) {
      if (words.speaker === 'room' && words.endMs > now - betweenPartsMs) part.hear(words);
    }
    try {
      if (part.asked && !part.interrupted) part.finish('interrupted');
      if (!part.asked && !part.interrupted) await this.voice.update('inform', PART_INTRO + text);
      const result = await part.done;
      if (this.closed) throw new ZoomError('The call has ended.', 409);
      talkedUntil = result.state === 'said' ? this.archive.length : Infinity;
      return result;
    } finally {
      part.finish('stopped');
      if (this.talk === part) this.talk = undefined;
      this.talkLeft = part.left;
      this.talkedUntil = talkedUntil;
    }
  }

  transcript({ meetingId, lastMs, keywords = [], offset = 0, limit = 40 }: LiveQuery): LiveTranscript {
    const now = Math.max(performance.now() - this.started, this.archive.at(-1)?.endMs ?? 0);
    const from = lastMs === undefined ? 0 : now - lastMs;
    const terms = keywords.map(term => term.toLowerCase());
    const matches = segments(this.archive.filter(part => part.endMs >= from))
      .filter(line => terms.every(term => line.text.toLowerCase().includes(term)));
    const end = offset + limit;
    return {
      meetingId, segments: matches.slice(offset, end), totalSegments: matches.length,
      nextOffset: end < matches.length ? end : undefined,
    };
  }

  liveConversation(): LiveTranscript | null {
    if (this.closed || !this.voice) return null;
    const turns = segments(this.archive);
    return { meetingId: this.meeting.id, segments: turns, totalSegments: turns.length };
  }

  /** Resolves to what the agent has not been given yet. */
  async close() {
    this.closed = true;
    this.talk?.finish('stopped');
    this.voice = undefined;
    this.archive.length = 0;
    await this.writing;
    for (const activity of this.activities.values()) {
      if (activity.state === 'pending' || activity.state === 'progress') activity.state = 'unanswered';
    }
    this.pending.clear();
    this.privateReplies.clear();
    return segments(this.unheard);
  }
}

// A retry or restart can replay departure. Both outcomes use the same durable
// key so one visit can never deliver both a failed join and a normal ending.
export function notifyMeetingOutcome(agentId: string, outcome:
  | { kind: 'meeting_ended'; meeting: MeetingSummary; reason?: string; cutOff?: boolean; segments?: TranscriptFragment[] }
  | { kind: 'meeting_join_failed'; meeting: MeetingStart; reason: string }
) {
  return wakeQueueServiceForAgent(agentId).enqueue({
    ...queued('meeting-ended:' + outcome.meeting.id), ...outcome,
  });
}

// A restart loses the in-memory request map. Match the durable attendance ID
// and only withdraw queued messages. Running turns may own unrelated work.
// Returns the words that the agent never got to see.
export async function withdrawMeetingNotices(agentId: string, meetingId: string) {
  const queue = wakeQueueServiceForAgent(agentId);
  const ids = (await queue.list())
    .filter(event => (event.kind === 'meeting_joined' || event.kind === 'zoom_consult' || event.kind === 'zoom_dm') && event.meeting.id === meetingId)
    .map(event => event.id);
  return (await queue.withdrawQueuedBatch(ids)).flatMap((event): TranscriptFragment[] => {
    if (event.kind === 'zoom_consult') return event.segments;
    if (event.kind !== 'zoom_dm') return [];
    const at = Math.max(0, Date.parse(event.receivedAt) - Date.parse(event.meeting.startedAt));
    return [{ speaker: 'room', speakerName: event.name, medium: 'chat', private: true, startMs: at, endMs: at, text: event.text }];
  });
}
