import { z } from 'zod';
import { PublicHttpsUrl } from '../../shared/public-url.js';
import { ScreenStatus } from '../../shared/zoom.js';

const sourceId = z.int().positive().max(0xffff_ffff);
export const ScreenCommand = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('list') }).strict(),
  z.object({ kind: z.literal('status') }).strict(),
  z.object({ kind: z.literal('stop') }).strict(),
  z.object({ kind: z.literal('window'), id: sourceId }).strict(),
  z.object({ kind: z.literal('display'), id: sourceId }).strict(),
  z.object({ kind: z.literal('url'), url: PublicHttpsUrl }).strict(),
]);
export type ScreenCommand = z.infer<typeof ScreenCommand>;

export const ScreenResult = ScreenStatus.extend({
  windows: z.array(z.object({ id: sourceId, app: z.string(), title: z.string(), onScreen: z.boolean() }).strict()).optional(),
  displays: z.array(z.object({ id: sourceId, width: z.number(), height: z.number() }).strict()).optional(),
});
export type ScreenResult = z.infer<typeof ScreenResult>;
