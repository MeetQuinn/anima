import type { Server } from 'node:http';

import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

import { ZoomService } from '../zoom/zoom.service.js';
import { registerAgentZoomRoutes } from './agent-zoom-routes.js';
import { registerAgentIdGuard, registerAgentRoutes } from './agent-routes.js';
import { registerClientErrorRoutes } from './client-error-routes.js';
import { registerDashboardAuthGuard, registerDashboardAuthRoutes } from './dashboard-auth.js';
import { registerErrorHandler } from './http.js';
import { registerReadOnlyGuard } from './read-only.js';
import { registerStaticRoutes } from './static.js';
import { registerSystemRoutes } from './system-routes.js';
import { registerKbRoutes } from './kb-routes.js';
import { registerAgentTokenUsageRoutes } from './agent-token-usage-routes.js';
import { registerCrossSiteWriteGuard, registerWebListenerAccess, type WebListenerAccess } from './listener-access.js';
import { registerDoNotContactRoutes } from './do-not-contact-routes.js';
import { registerPublicIngressRoutes } from './public-ingress-routes.js';

export function buildWebApp(access?: WebListenerAccess, zoom = new ZoomService()): FastifyInstance {
  const fastify: FastifyInstance = Fastify({ logger: false });

  if (access) registerWebListenerAccess(fastify, access);
  registerCrossSiteWriteGuard(fastify);
  registerErrorHandler(fastify);
  registerDashboardAuthRoutes(fastify);
  registerDashboardAuthGuard(fastify);
  // AFTER the auth guard, and before every route. Both are `preHandler` hooks and
  // same-type hooks run in registration order, so an unauthenticated governed
  // request still gets `401 authentication_required` and never sees the read-only
  // refusal, which would otherwise leak the governed route inventory to a caller
  // who was never entitled to a reply.
  //
  // This ordering is not a convention: registerReadOnlyGuard throws at boot if the
  // auth guard has not been registered first. Swapping these two lines does not
  // produce a subtly-wrong server, it produces no server.
  //
  // Still ahead of the handler, so the governed handler never runs. And it cannot
  // be a UI state: `curl` reaches the route regardless of what the dashboard draws.
  registerReadOnlyGuard(fastify);
  registerAgentIdGuard(fastify);
  registerSystemRoutes(fastify);
  registerDoNotContactRoutes(fastify);
  registerClientErrorRoutes(fastify);
  registerKbRoutes(fastify);
  registerAgentTokenUsageRoutes(fastify);
  registerAgentRoutes(fastify);
  registerAgentZoomRoutes(fastify, zoom);
  if (!access) zoom.media.register(fastify);
  registerPublicIngressRoutes(fastify);
  registerStaticRoutes(fastify);

  return fastify;
}

export async function createWebServer(access?: WebListenerAccess, zoom = new ZoomService()): Promise<Server> {
  const fastify = buildWebApp(access, zoom);
  await fastify.ready();
  return fastify.server;
}
