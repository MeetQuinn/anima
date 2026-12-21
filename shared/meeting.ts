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
