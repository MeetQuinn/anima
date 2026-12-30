import { z } from 'zod';
import { ScreenStatus } from '../../shared/zoom.js';

/** The debugging address of a browser on this computer, as Chrome prints it. */
const BrowserAddress = z.string().max(300).regex(/^ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}\/devtools\/browser\/[\w-]+$/);
const sourceId = z.int().positive().max(0xffff_ffff);
export const ScreenCommand = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('list') }).strict(),
  z.object({ kind: z.literal('status') }).strict(),
  z.object({ kind: z.literal('stop') }).strict(),
  z.object({ kind: z.literal('window'), id: sourceId }).strict(),
  z.object({ kind: z.literal('display'), id: sourceId }).strict(),
  z.object({ kind: z.literal('browser'), address: BrowserAddress }).strict(),
  /** The browser for the pages of this call. It closes when the call ends. */
  z.object({ kind: z.literal('ready'), address: BrowserAddress }).strict(),
]);
export type ScreenCommand = z.infer<typeof ScreenCommand>;

export const ScreenResult = ScreenStatus.extend({
  windows: z.array(z.object({ id: sourceId, app: z.string(), title: z.string(), onScreen: z.boolean() }).strict()).optional(),
  displays: z.array(z.object({ id: sourceId, width: z.number(), height: z.number() }).strict()).optional(),
});
export type ScreenResult = z.infer<typeof ScreenResult>;
