import { z } from 'zod';
import type { ZoomMeetingState } from './zoom.js';

export const MeetingId = z.string().regex(/^mtg_[a-f0-9]{32}$/, 'Use a meeting ID from anima meeting list.');
export const MeetingStart = z.object({
  id: MeetingId,
  title: z.string().min(1).max(160),
  startedAt: z.iso.datetime(),
});
export type MeetingStart = z.infer<typeof MeetingStart>;

export const MeetingSummary = MeetingStart.extend({
  endedAt: z.iso.datetime(),
  // Older meetings could be attended without saving their transcript.
  transcript: z.enum(['not_saved', 'unavailable', 'partial', 'saved']),
});
export type MeetingSummary = z.infer<typeof MeetingSummary>;

export const MeetingRequestId = z.string().regex(/^req_[a-f0-9]{32}$/, 'Use a pending request ID from anima zoom status.');

export const TranscriptFragment = z.object({
  speaker: z.enum(['room', 'agent']),
  // Speech is made of deltas. Each chat message is already a complete turn.
  medium: z.literal('chat').optional(),
  // Between the agent and one person. Never saved with the meeting.
  private: z.literal(true).optional(),
  // Answers this private message, where only its sender sees it.
  replyId: MeetingRequestId.optional(),
  // Zoom display names are meeting-local labels, never verified identities.
  speakerId: z.string().min(1).max(160).optional(),
  speakerName: z.string().min(1).max(160).optional(),
  startMs: z.number().nonnegative(),
  endMs: z.number().nonnegative(),
  text: z.string(),
});
export type TranscriptFragment = z.infer<typeof TranscriptFragment>;

/** The private message a request is about, when nobody said anything to the room. */
export function privateRequest(excerpt: TranscriptFragment[]) {
  const asked = excerpt.filter(part => part.speaker === 'room' && part.text.trim());
  return asked.every(part => part.private) ? asked.at(-1)?.replyId : undefined;
}

export const MeetingActivityRequest = z.object({
  id: MeetingRequestId,
  createdAt: z.iso.datetime(),
  state: z.enum(['pending', 'progress', 'result', 'cancel', 'unanswered']),
  // What the room had said when it was handed over. Older meetings kept only
  // the end of it, without names.
  heard: z.array(TranscriptFragment).optional(),
  question: z.string().optional(),
  reply: z.string().optional(),
  replyMedium: z.literal('chat').optional(),
  repliedAt: z.iso.datetime().optional(),
});
export type MeetingActivityRequest = z.infer<typeof MeetingActivityRequest>;

export const MeetingActivitySummary = MeetingSummary.extend({
  requests: z.array(MeetingActivityRequest).optional(),
  voiceConnectedAt: z.iso.datetime().optional(),
});
export type MeetingActivitySummary = z.infer<typeof MeetingActivitySummary>;

export interface ZoomActivity {
  id: string;
  startedAt: string;
  state: ZoomMeetingState;
  title?: string;
  voiceConnectedAt?: string;
  requests: MeetingActivityRequest[];
}

export type ZoomConversation = Omit<ZoomActivity, 'requests'> | MeetingSummary;

// Anima counts Unicode code points. GPT-Live separately limits the final event to 500 tokens.
const maxUpdateCharacters = 480;
export const MeetingUpdateText = z.string().trim().min(1, 'Provide non-empty update text.').superRefine((text, ctx) => {
  const length = Array.from(text).length;
  if (length > maxUpdateCharacters) {
    ctx.addIssue({
      code: 'custom',
      message: `Meeting update has ${length} characters. Shorten it to at most ${maxUpdateCharacters} characters and retry.`,
    });
  }
});
// Leaves room for what Anima tells the voice about a talk.
const maxPartCharacters = 300;
export const TalkRequest = z.object({
  meetingId: MeetingId,
  text: z.string().trim().min(1, 'Provide the words of this part.').superRefine((text, ctx) => {
    const length = Array.from(text).length;
    if (length > maxPartCharacters) {
      ctx.addIssue({ code: 'custom', message: `This part has ${length} characters. Split it into parts of at most ${maxPartCharacters} characters.` });
    }
  }),
}).strict();
export type TalkRequest = z.infer<typeof TalkRequest>;
export const TalkResult = z.object({
  state: z.enum(['said', 'interrupted', 'stopped']),
  // What the voice said, in its own words, and what it heard from the room meanwhile.
  said: z.string(),
  heard: z.string(),
});
export type TalkResult = z.infer<typeof TalkResult>;
const VoiceUpdate = z.object({
  meetingId: MeetingId,
  kind: z.enum(['inform', 'progress', 'result', 'cancel']),
  requestId: MeetingRequestId.optional(),
  text: MeetingUpdateText,
}).strict().refine(
  update => update.kind === 'inform' ? !update.requestId : !!update.requestId,
  'Use --request for progress, result, noted and cancel. Omit it for inform.',
);
export const MeetingUpdate = z.discriminatedUnion('kind', [
  VoiceUpdate,
  // Acknowledging a discussion closes the request locally. There is nothing to send to Live.
  z.object({ meetingId: MeetingId, kind: z.literal('noted'), requestId: MeetingRequestId }).strict(),
]);
export type MeetingUpdate = z.infer<typeof MeetingUpdate>;

export const LiveQuery = z.object({
  meetingId: MeetingId,
  lastMs: z.number().int().positive().max(3_600_000).optional(),
  keywords: z.array(z.string().trim().min(1).max(160)).max(20).optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().max(100).optional(),
}).strict();
export type LiveQuery = z.infer<typeof LiveQuery>;
export const LiveTranscript = z.object({
  meetingId: MeetingId,
  segments: z.array(TranscriptFragment),
  totalSegments: z.number().int().nonnegative(),
  nextOffset: z.number().int().nonnegative().optional(),
});
export type LiveTranscript = z.infer<typeof LiveTranscript>;
