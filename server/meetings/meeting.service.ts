import { randomUUID } from 'node:crypto';

import { MeetingSummary, type MeetingActivityRequest, type MeetingActivitySummary, type MeetingStart, type TranscriptFragment } from '../../shared/meeting.js';
import { wakeQueueServiceForAgent } from '../inbox/wake-queue.service.js';
import { MeetingStore } from '../storage/schema/meeting.store.js';

export function newMeetingId() {
  return 'mtg_' + randomUUID().replaceAll('-', '');
}

export class MeetingCapture {
  private readonly store: MeetingStore;
  private buffer: TranscriptFragment[] = [];
  private flushTimer?: NodeJS.Timeout;
  private writing = Promise.resolve();
  private failed = false;
  private stoppedAt?: string;

  constructor(private readonly agentId: string, readonly start: MeetingStart) {
    this.store = new MeetingStore(agentId);
  }

  static admitted(agentId: string, title: string | undefined, saveTranscript: boolean, id = newMeetingId()) {
    return new MeetingCapture(agentId, {
      id,
      startedAt: new Date().toISOString(), title: title ?? 'Zoom meeting', saveTranscript,
    });
  }

  // Keep disk I/O off the voice path. Each meeting owns its writer, even on a quick rejoin.
  receive(fragment: TranscriptFragment) {
    if (!this.start.saveTranscript || this.stoppedAt) return;
    this.buffer.push(fragment);
    if (this.buffer.length >= 64) this.flush();
    else this.flushTimer ??= setTimeout(() => this.flush(), 1000);
  }

  private flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    if (!this.buffer.length) return;
    const batch = this.buffer;
    this.buffer = [];
    this.writing = this.writing.then(() => this.store.append(this.start.id, batch))
      .catch(() => { this.failed = true; });
  }

  stop() {
    this.stoppedAt ??= new Date().toISOString();
    this.flush();
  }

  // Publish only after departure is confirmed. A restart can replay this step, so both
  // the index and the wake use the same durable, per-attendance key.
  async finish(interrupted: boolean, activity?: { requests: MeetingActivityRequest[]; voiceConnectedAt?: string }) {
    this.stop();
    await this.writing;
    const { id, startedAt, title, saveTranscript } = this.start;
    let transcript: MeetingSummary['transcript'] = 'not_saved';
    if (saveTranscript) {
      const available = await this.store.hasTranscript(id);
      transcript = !available ? 'unavailable' : interrupted || this.failed ? 'partial' : 'saved';
    }
    // A meeting without transcript consent may retain operational state, but never
    // the question/reply text heard or spoken during the call.
    const keepContent = transcript === 'saved' || transcript === 'partial';
    const requests = (activity?.requests ?? []).map((request) => keepContent ? request : {
      id: request.id, createdAt: request.createdAt, state: request.state,
    });
    const meeting: MeetingActivitySummary = {
      id, startedAt, title, endedAt: this.stoppedAt!, transcript,
      requests,
      ...(activity?.voiceConnectedAt ? { voiceConnectedAt: activity.voiceConnectedAt } : {}),
    };
    const saved = await this.store.insert(meeting);
    const now = new Date().toISOString();
    await wakeQueueServiceForAgent(this.agentId).enqueue({
      kind: 'meeting_ended', id: 'meeting-ended:' + id, receivedAt: now, meeting: MeetingSummary.parse(saved),
      handling: { createdAt: now, updatedAt: now, status: 'queued' },
    });
    return saved;
  }
}

// Room audio and the agent can overlap. Assemble each stream on its own timeline
// before merging. Keep the exact words and whitespace from the original fragments.
export function segments(fragments: TranscriptFragment[], maxLength = 500) {
  const lines: TranscriptFragment[] = [];
  const latest = new Map<string, TranscriptFragment>();
  for (const fragment of [...fragments].sort((a, b) => a.startMs - b.startMs)) {
    const previous = latest.get(fragment.speaker);
    // A quick reply in between starts a new turn even inside the pause
    // threshold. Simultaneous speech can still complete an overlapping line.
    const last = lines.at(-1);
    const interrupted = last && previous && last !== previous && last.startMs >= previous.endMs && last.endMs <= fragment.startMs;
    if (previous && !interrupted && fragment.startMs - previous.endMs < 1200 && previous.text.length < maxLength) {
      previous.text += fragment.text;
      previous.endMs = Math.max(previous.endMs, fragment.endMs);
    } else {
      const line = { ...fragment };
      lines.push(line);
      latest.set(fragment.speaker, line);
    }
  }
  return lines;
}

type HistoryQuery = { since?: number; before?: string; limit: number; keywords?: string[] };
export class MeetingHistory {
  private readonly store: MeetingStore;
  constructor(agentId: string) {
    this.store = new MeetingStore(agentId);
  }

  async list({ since, before, limit, keywords = [] }: HistoryQuery) {
    const index = await this.store.list();
    const position = before ? index.findIndex((row) => row.id === before) : -1;
    if (before && position === -1) return undefined;
    const terms = keywords.map((term) => term.toLowerCase());
    const meetings: Array<MeetingSummary & { match?: TranscriptFragment }> = [];
    for (const saved of index.slice(position + 1)) {
      const row = MeetingSummary.parse(saved);
      if (since !== undefined && Date.parse(row.startedAt) < since) continue;
      const missing = terms.filter((term) => !row.title.toLowerCase().includes(term));
      if (missing.length) {
        if (row.transcript !== 'saved' && row.transcript !== 'partial') continue;
        // Display pagination must not split a searchable phrase in a long utterance.
        const lines = segments(await this.store.read(row.id), Infinity);
        const lower = lines.map((line) => line.text.toLowerCase());
        const indices = missing.map((term) => lower.findIndex((text) => text.includes(term)));
        if (indices.includes(-1)) continue;
        const index = indices[0]!;
        const line = lines[index]!;
        const from = Math.max(0, lower[index]!.indexOf(missing[0]!) - 100);
        meetings.push({ ...row, match: { ...line, text: line.text.slice(from, from + 500) } });
      } else meetings.push(row);
      if (meetings.length > limit) {
        meetings.pop();
        return { meetings, nextBefore: meetings.at(-1)!.id };
      }
    }
    return { meetings };
  }

  async read(id: string, offset = 0, limit?: number) {
    const saved = (await this.store.list()).find((row) => row.id === id);
    if (!saved) return undefined;
    const meeting = MeetingSummary.parse(saved);
    const available = meeting.transcript === 'saved' || meeting.transcript === 'partial';
    const lines = available ? segments(await this.store.read(id)) : [];
    const end = limit === undefined ? lines.length : offset + limit;
    return {
      meeting, segments: lines.slice(offset, end), totalSegments: lines.length,
      nextOffset: end < lines.length ? end : undefined,
    };
  }
}
