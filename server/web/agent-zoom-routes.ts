import type { FastifyInstance } from 'fastify';

import { ZoomJoinRequest, ZoomPreviewRequest, ZoomSettingsRequest } from '../../shared/zoom.js';
import type { ZoomService } from '../zoom/zoom.service.js';

type AgentRoute = { Params: { agentId: string } };

export function registerAgentZoomRoutes(app: FastifyInstance, zoom: ZoomService) {
  const path = '/api/agents/:agentId/zoom';
  app.get<AgentRoute>(path, async ({ params }) => zoom.status(params.agentId));
  app.put<AgentRoute>(path, async ({ params, body }) =>
    zoom.configure(params.agentId, ZoomSettingsRequest.parse(body)));
  app.post<AgentRoute>(path + '/join', async ({ params, body }) => {
    const { meetingUrl, consent: _consent, ...options } = ZoomJoinRequest.parse(body);
    return zoom.join(params.agentId, meetingUrl, options);
  });
  app.post<AgentRoute>(path + '/leave', async ({ params }) => zoom.leave(params.agentId));
  app.post<AgentRoute>(path + '/preview', async ({ params, body }, reply) => {
    const { voice, openAIKey } = ZoomPreviewRequest.parse(body);
    const audio = await zoom.preview(params.agentId, voice, openAIKey);
    return reply.type('audio/wav').header('cache-control', 'no-store').send(audio);
  });
}
