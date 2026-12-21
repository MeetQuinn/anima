import { join } from 'node:path';

import { z } from 'zod';

import { MeetingStart } from '../../../shared/meeting.js';
import { ZoomRegion } from '../../../shared/zoom.js';
import { resolveAnimaHome } from '../../anima-home.js';
import { JsonStore } from '../json-store.js';
import { AGENT_ID, agentsDir } from './agent.store.js';

const ZoomHome = z.object({
  region: ZoomRegion.default('ap-northeast-1'),
  recallKey: z.string().optional(),
  openAIKey: z.string().optional(),
  // The dashboard can exit unexpectedly. Keep just enough to retire its bots on restart.
  bots: z.array(z.object({
    agentId: z.string().regex(AGENT_ID),
    id: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    startedAt: z.string(),
    meeting: MeetingStart.optional(),
  })).default([]),
});

export const zoomHomeStore = new JsonStore<z.infer<typeof ZoomHome>>({
  empty: () => ZoomHome.parse({}),
  mode: 0o600,
  parse: (value) => ZoomHome.parse(value),
  path: () => join(resolveAnimaHome(), 'zoom.json'),
});

// The dashboard and agent run in different processes. There is at most one
// outstanding spoken answer per agent, superseded when the speaker corrects it.
const ZoomReply = z.object({
  id: z.string().optional(),
  expires: z.number().optional(),
  reply: z.string().nullable().optional(),
});

export function zoomReplyStore(agentId: string) {
  return new JsonStore<z.infer<typeof ZoomReply>>({
    empty: () => ({}),
    mode: 0o600,
    parse: (value) => ZoomReply.parse(value),
    path: () => join(agentsDir(), agentId, 'zoom-reply.json'),
  });
}
