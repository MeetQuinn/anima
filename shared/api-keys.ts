import { z } from 'zod';
import { ZoomRegion } from './zoom.js';

// The person who pasted it reads this.
const ApiKey = z.string().trim().regex(/^\S{8,512}$/, 'This doesn’t look like a whole API key. Paste it again.');

/**
 * Keys for outside services that this Anima pays for, whichever agent uses them.
 * A Recall key only works in the region it was made in, so the two are saved together.
 */
export const ApiKeysRequest = z.object({
  recall: z.object({ key: ApiKey, region: ZoomRegion }).strict().optional(),
  openAI: z.object({ key: ApiKey }).strict().optional(),
}).strict().refine(({ recall, openAI }) => recall || openAI, 'Enter a key.');
export type ApiKeysRequest = z.infer<typeof ApiKeysRequest>;

/** Which keys are saved. The keys themselves never leave the server. */
export interface ApiKeys {
  recall: { region: ZoomRegion } | null;
  openAI: boolean;
}
