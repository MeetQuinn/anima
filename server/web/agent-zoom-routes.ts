import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { ApiKeysRequest } from '../../shared/api-keys.js';
import { MeetingId, MeetingSummary, type ZoomConversation } from '../../shared/meeting.js';
import { ZoomJoinRequest, ZoomPreviewRequest, ZoomSettingsRequest } from '../../shared/zoom.js';
import { MeetingHistory } from '../meetings/meeting.service.js';
import { MeetingStore } from '../storage/schema/meeting.store.js';
import { HttpError, queryParam } from './http.js';
import { zoomFaces } from '../zoom/faces.js';
import type { ZoomService } from '../zoom/zoom.service.js';

type AgentRoute = { Params: { agentId: string } };
type MeetingRoute = { Params: { agentId: string; meetingId: string } };

const Since = z.iso.datetime();
// One name in an address arrives as text, several as a list.
const Names = z.object({ name: z.preprocess(name => [name ?? []].flat(), z.array(z.string().min(1).max(160)).max(50)) });
const Offset = z.coerce.number().int().nonnegative();

export function registerAgentZoomRoutes(app: FastifyInstance, zoom: ZoomService) {
  // Shared by every agent, so they are saved for the server and not for one of them.
  app.get('/api/settings/api-keys', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return zoom.apiKeys();
  });
  app.put('/api/settings/api-keys', async ({ body }, reply) => {
    reply.header('cache-control', 'no-store');
    return zoom.saveApiKeys(ApiKeysRequest.parse(body));
  });
  const path = '/api/agents/:agentId/zoom';
  app.get<AgentRoute>(path, async ({ params }) => zoom.status(params.agentId));
  app.get<AgentRoute>(path + '/activity', async ({ params, url }, reply) => {
    reply.header('cache-control', 'no-store');
    const since = Since.optional().parse(queryParam(url, 'since'));
    const meetings = (await new MeetingStore(params.agentId).list())
      .filter((meeting) => !since || Date.parse(meeting.endedAt) >= Date.parse(since));
    return {
      active: zoom.activity(params.agentId),
      meetings: since ? meetings : meetings.slice(0, 20),
    };
  });
  app.get<AgentRoute>(path + '/conversations', async ({ params }, reply) => {
    reply.header('cache-control', 'private, no-store');
    const active = zoom.activity(params.agentId);
    const conversations: ZoomConversation[] = [];
    const ids = new Set<string>();
    if (active) {
      const { requests: _requests, ...conversation } = active;
      conversations.push(conversation);
      ids.add(conversation.id);
    }
    for (const meeting of await new MeetingStore(params.agentId).list()) {
      const conversation = MeetingSummary.parse(meeting);
      if (ids.has(conversation.id)) continue;
      ids.add(conversation.id);
      conversations.push(conversation);
    }
    return conversations;
  });
  app.get<AgentRoute>(path + '/faces', async ({ params, query }, reply) => {
    reply.header('cache-control', 'private, no-store');
    return zoomFaces(params.agentId, Names.parse(query).name);
  });
  app.get<MeetingRoute>(path + '/meetings/:meetingId/live', async ({ params }, reply) => {
    reply.header('cache-control', 'private, no-store');
    return zoom.liveConversation(params.agentId, MeetingId.parse(params.meetingId));
  });
  app.get<MeetingRoute>(path + '/meetings/:meetingId/transcript', async ({ params, url }, reply) => {
    reply.header('cache-control', 'no-store');
    const meetingId = MeetingId.parse(params.meetingId);
    const offset = Offset.default(0).parse(queryParam(url, 'offset'));
    const transcript = await new MeetingHistory(params.agentId).read(meetingId, offset, 80);
    if (!transcript || (transcript.meeting.transcript !== 'saved' && transcript.meeting.transcript !== 'partial')) {
      throw new HttpError(404, 'Meeting transcript is unavailable.');
    }
    return transcript;
  });
  app.put<AgentRoute>(path, async ({ params, body }) =>
    zoom.configure(params.agentId, ZoomSettingsRequest.parse(body)));
  app.post<AgentRoute>(path + '/join', async ({ params, body }) => {
    const { meetingUrl, consent: _consent, ...options } = ZoomJoinRequest.parse(body);
    return zoom.join(params.agentId, meetingUrl, options);
  });
  app.post<MeetingRoute>(path + '/meetings/:meetingId/stop-sharing', async ({ params }) =>
    zoom.shareScreen(params.agentId, { kind: 'stop' }, MeetingId.parse(params.meetingId)));
  app.post<AgentRoute>(path + '/leave', async ({ params }) =>
    zoom.leave(params.agentId, undefined, 'Someone selected Leave in the Anima dashboard.'));
  app.post<AgentRoute>(path + '/preview', async ({ params, body }, reply) => {
    const { voice } = ZoomPreviewRequest.parse(body);
    const audio = await zoom.preview(params.agentId, voice);
    return reply.type('audio/wav').header('cache-control', 'no-store').send(audio);
  });
}
