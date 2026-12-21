import { z } from 'zod';

export const ZoomVoice = z.enum(['bailin', 'tanyang']);
export type ZoomVoice = z.infer<typeof ZoomVoice>;
export const ZoomRegion = z.enum(['ap-northeast-1', 'us-east-1', 'us-west-2', 'eu-central-1']);
export type ZoomRegion = z.infer<typeof ZoomRegion>;

const ApiKey = z.string().trim().min(8).max(512).regex(/^\S+$/, 'Check the API key.');
export const ZoomConfig = z.object({
  enabled: z.boolean(),
  voice: ZoomVoice,
});
export const ZoomSettingsRequest = ZoomConfig.extend({
  region: ZoomRegion.optional(),
  recallKey: ApiKey.optional(),
  openAIKey: ApiKey.optional(),
}).strict();
export type ZoomSettingsRequest = z.infer<typeof ZoomSettingsRequest>;

export const MeetingOptions = z.object({
  title: z.string().trim().min(1).max(160).regex(/^[^\r\n]+$/).refine(
    (title) => !/https?:\/\/|[?&]pwd=/i.test(title), 'Use a meeting title without links or passcodes.',
  ).optional(),
  context: z.string().trim().min(1).max(8000).optional(),
  saveTranscript: z.boolean().optional(),
}).strict();
export type MeetingOptions = z.infer<typeof MeetingOptions>;

export const ZoomJoinRequest = MeetingOptions.extend({
  meetingUrl: z.string().trim().min(1).max(4096),
  consent: z.literal(true),
}).strict();
export const ZoomPreviewRequest = z.object({ voice: ZoomVoice, openAIKey: ApiKey.optional() }).strict();

export type ZoomMeetingState = 'joining' | 'waiting_room' | 'waiting_permission' | 'connecting' | 'speaking' | 'leaving' | 'leave_failed';
export interface ZoomStatus {
  enabled: boolean;
  voice: ZoomVoice;
  publicUrl: string | null;
  hasRecallKey: boolean;
  hasOpenAIKey: boolean;
  region: ZoomRegion;
  meeting: {
    state: ZoomMeetingState;
    startedAt: string;
    id?: string;
    title?: string;
    saveTranscript?: boolean;
    pendingRequests?: string[];
  } | null;
  lastError: string | null;
}
