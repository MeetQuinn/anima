import { z } from 'zod';

import { MeetingRequestId } from '../../shared/meeting.js';

const ChatText = z.string().trim().min(1, 'Provide non-empty chat text.').max(2_000, 'Keep a Zoom chat message within 2000 characters.');

export const ChatCommand = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('send'), text: ChatText }).strict(),
  z.object({ kind: z.literal('reply'), requestId: MeetingRequestId, text: ChatText }).strict(),
]);
export type ChatCommand = z.infer<typeof ChatCommand>;
