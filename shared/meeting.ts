import { z } from 'zod';

export const MeetingId = z.string().regex(/^mtg_[a-f0-9]{32}$/, 'Use a meeting ID from anima meeting list.');
const Attendance = z.object({
  id: MeetingId,
  title: z.string().min(1).max(160),
  startedAt: z.iso.datetime(),
});
export const MeetingStart = Attendance.extend({ saveTranscript: z.boolean() });
export type MeetingStart = z.infer<typeof MeetingStart>;

export const MeetingSummary = Attendance.extend({
  endedAt: z.iso.datetime(),
  transcript: z.enum(['not_saved', 'unavailable', 'partial', 'saved']),
});
export type MeetingSummary = z.infer<typeof MeetingSummary>;

export const TranscriptFragment = z.object({
  speaker: z.enum(['room', 'agent']),
  startMs: z.number().nonnegative(),
  endMs: z.number().nonnegative(),
  text: z.string(),
});
export type TranscriptFragment = z.infer<typeof TranscriptFragment>;

export const MeetingRequestId = z.string().regex(/^req_[a-f0-9]{32}$/);
export const MeetingUpdate = z.object({
  meetingId: MeetingId,
  kind: z.enum(['inform', 'progress', 'result', 'cancel']),
  requestId: MeetingRequestId.optional(),
  text: z.string().trim().min(1).refine(
    text => new TextEncoder().encode(text).length <= 480, 'Keep the update within 480 UTF-8 bytes.',
  ),
}).strict().refine(
  update => update.kind === 'inform' ? !update.requestId : !!update.requestId,
  'Use --request for progress, result and cancel only.',
);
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
