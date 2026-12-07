import type { ServerResponse } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FastifyInstance } from 'fastify';

import { defaultDashboardAuthService } from '../settings/dashboard-auth.service.js';
import { defaultServerSettingsService } from '../settings/settings.service.js';
import { answerProbe, checkPublicUrl, DASHBOARD_PROBE_PATH } from '../settings/public-url-check.js';
import { defaultSystemService } from '../services/system.service.js';
import { defaultProviderUsageService } from '../provider-usage/provider-usage.service.js';
import { defaultProviderCliService } from '../provider-cli/provider-cli.service.js';
import { defaultRuntimeUpgradeService } from '../runtime-management/runtime-upgrade.js';
import { ProviderUsageKind } from '../../shared/provider-usage.js';
import { SidebarOrder, WorkspacePlatform } from '../../shared/server-settings.js';
import { ProviderContextLimitRequest } from '../../shared/provider-context-limits.js';
import { ProviderRuntimeCommandRequest } from '../../shared/provider-runtime-commands.js';
import { ProviderLoginCodeRequest, ProviderLoginStartRequest } from '../../shared/provider-login.js';
import { defaultProviderLoginService } from '../providers/login.service.js';
import { defaultProviderContextLimitService } from '../provider-context/provider-context-limit.service.js';
import { defaultProviderRuntimeCommandService } from '../providers/runtime-command.service.js';
import { defaultTeamService } from '../teams/team.service.js';
import { defaultAgentRegistryService } from '../agents/agent.service.js';
import { z } from 'zod';

const TeamCreateRequest = z.object({
  name: z.string().trim().min(1),
  home: z.string().trim().min(1).optional(),
}).strict();

// Edit an existing team. Both fields optional, but at least one must be present.
const TeamUpdateRequest = z
  .object({
    name: z.string().trim().min(1).optional(),
    home: z.string().trim().min(1).optional(),
  })
  .strict()
  .refine((v) => v.name !== undefined || v.home !== undefined, {
    message: 'at least one of name or home must be provided',
  });

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const ANIMACTL_SCRIPT = join(PROJECT_ROOT, 'dist/server/cli/animactl.js');

export function registerSystemRoutes(fastify: FastifyInstance): void {
  fastify.get('/api/settings/public-url', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return defaultServerSettingsService.getPublicUrl();
  });
  fastify.put('/api/settings/public-url', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    return defaultServerSettingsService.setPublicUrl(request.body);
  });
  fastify.post('/api/settings/public-url/check', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return checkPublicUrl();
  });
  // Answers the check's own request only while it runs. Not a public path: with a
  // dashboard password it answers 401, so an echo through the public address means
  // the dashboard is open there.
  fastify.get(`${DASHBOARD_PROBE_PATH}/:nonce`, async (request, reply) => {
    const nonce = (request.params as { nonce?: string }).nonce ?? '';
    reply.header('cache-control', 'no-store');
    if (!answerProbe(nonce, 'dashboard')) return reply.code(404).send({ error: 'unknown_probe' });
    return { probe: nonce };
  });
  fastify.get('/api/health', async () => ({ ok: true }));
  fastify.get('/api/provider-availability', async () => defaultSystemService.providerAvailability());
  fastify.get('/api/provider-usage', async (request) => defaultProviderUsageService.list({
    force: providerUsageRefreshRequested(request.query),
  }));
  fastify.get('/api/provider-cli-status', async () => defaultProviderCliService.status());
  fastify.post('/api/provider-cli-status/check', async () => defaultProviderCliService.checkNow());
  fastify.post('/api/provider-cli-status/:provider/check', async (request, reply) => {
    const parsed = ProviderUsageKind.safeParse((request.params as { provider?: unknown }).provider);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid provider CLI provider' });
    return defaultProviderCliService.checkNow(parsed.data);
  });
  fastify.post('/api/provider-cli-status/:provider/apply', async (request, reply) => {
    const parsed = ProviderUsageKind.safeParse((request.params as { provider?: unknown }).provider);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid provider CLI provider' });
    return defaultProviderCliService.apply(parsed.data);
  });
  fastify.get('/api/provider-context-limits', async () =>
    defaultProviderContextLimitService.status(),
  );
  fastify.put('/api/provider-context-limits', async (request, reply) => {
    const parsed = ProviderContextLimitRequest.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: 'Invalid provider context limit payload' });
    }
    return defaultProviderContextLimitService.set(parsed.data);
  });
  fastify.get('/api/provider-runtime-commands', async () =>
    defaultProviderRuntimeCommandService.status(),
  );
  fastify.put('/api/provider-runtime-commands', async (request, reply) => {
    const parsed = ProviderRuntimeCommandRequest.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: 'Invalid provider runtime launch payload' });
    }
    return defaultProviderRuntimeCommandService.set(parsed.data);
  });

  fastify.get('/api/provider-login', async (request) => {
    const refresh = (request.query as { refresh?: unknown }).refresh;
    return defaultProviderLoginService.status({ force: refresh === '1' || refresh === 'true' });
  });

  fastify.post('/api/provider-login/:provider', async (request, reply) => {
    const provider = ProviderUsageKind.safeParse((request.params as { provider?: unknown }).provider);
    if (!provider.success) return reply.status(400).send({ error: 'Invalid provider login provider' });
    const parsed = ProviderLoginStartRequest.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid provider login payload' });
    return defaultProviderLoginService.start(provider.data, parsed.data.mode);
  });

  // The body is a one-time code from the provider's sign-in page. It is passed
  // to the waiting CLI and must not be logged or echoed in an error.
  fastify.post('/api/provider-login/:provider/code', async (request, reply) => {
    const provider = ProviderUsageKind.safeParse((request.params as { provider?: unknown }).provider);
    if (!provider.success) return reply.status(400).send({ error: 'Invalid provider login provider' });
    const parsed = ProviderLoginCodeRequest.safeParse(request.body);
    if (!parsed.success) return reply.status(400).send({ error: 'Invalid provider login code' });
    return defaultProviderLoginService.submitCode(provider.data, parsed.data.code);
  });

  fastify.delete('/api/provider-login/:provider', async (request, reply) => {
    const provider = ProviderUsageKind.safeParse((request.params as { provider?: unknown }).provider);
    if (!provider.success) return reply.status(400).send({ error: 'Invalid provider login provider' });
    return defaultProviderLoginService.cancel(provider.data);
  });
  fastify.get('/api/system-update', async () => defaultRuntimeUpgradeService.status());
  fastify.post('/api/system-update/check', async () => defaultRuntimeUpgradeService.checkNow());
  // Public so the upgrade check can confirm which instance answered. The last restart
  // result names the work that blocked it, including message previews, so only a
  // signed-in dashboard sees it.
  fastify.get('/api/server-info', async (request) => {
    const info = await defaultSystemService.serverInfo();
    if (await defaultDashboardAuthService.isRequestAuthenticated(request.headers)) return info;
    const { lastRestart: _lastRestart, ...publicInfo } = info;
    return publicInfo;
  });
  fastify.post('/api/system-update/apply', async (_request, reply) => {
    const config = await defaultServerSettingsService.readConfig();
    const prepared = await defaultRuntimeUpgradeService.prepareApply({
      animactlScript: ANIMACTL_SCRIPT,
      dashboardHost: config.dashboardHost ?? '127.0.0.1',
      dashboardPort: config.dashboardPort ?? 4174,
      previousStartedAt: defaultSystemService.serverStartedAt(),
    });
    queueAfterResponse(reply.raw, prepared.response.delayMs, prepared.spawn, 'Failed to queue runtime upgrade');
    return reply.status(202).send(prepared.response);
  });
  fastify.post('/api/services/restart', async (_request, reply) => {
    const prepared = defaultSystemService.prepareServicesRestart();
    queueAfterResponse(reply.raw, prepared.response.delayMs, prepared.spawn, 'Failed to queue services restart');
    return reply.status(202).send(prepared.response);
  });

  // Sidebar order — global, persisted in ANIMA_HOME/config.json.
  fastify.get('/api/sidebar-order', async () => {
    return { sidebarOrder: await defaultServerSettingsService.getSidebarOrder() };
  });

  fastify.put('/api/sidebar-order', async (request, reply) => {
    const parsed = SidebarOrder.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid sidebar order payload' });
    }
    return { sidebarOrder: await defaultServerSettingsService.setSidebarOrder(parsed.data) };
  });

  // Teams — the effective registry (default team always present + first). Absent config
  // yields exactly [default], so N=1 installs need no migration write.
  fastify.get('/api/teams', async () => {
    const [teams, agents] = await Promise.all([
      defaultTeamService.listTeams(),
      defaultAgentRegistryService.listAgentConfigs(),
    ]);
    // Surface the "repairable warning" half of the degrade contract: any agent whose teamId
    // no longer resolves. The dashboard renders these as a repair cue; the list still degrades
    // that agent into the default team so nothing is ever hidden.
    const warnings = await defaultTeamService.collectAgentTeamWarnings(
      agents.map((agent) => ({ id: agent.id, teamId: agent.teamId })),
    );
    return { teams, warnings };
  });

  fastify.post('/api/teams', async (request, reply) => {
    const parsed = TeamCreateRequest.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid team payload' });
    }
    const team = await defaultTeamService.createTeam(parsed.data);
    return reply.status(201).send({ team });
  });

  fastify.patch('/api/teams/:teamId', async (request, reply) => {
    const teamId = (request.params as { teamId?: string }).teamId;
    if (!teamId) return reply.status(400).send({ error: 'Missing team id' });
    const parsed = TeamUpdateRequest.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid team update payload' });
    }
    const team = await defaultTeamService.updateTeam(teamId, parsed.data);
    return reply.send({ team });
  });

  // Workspace platform — global default inherited by newly-created agents.
  fastify.get('/api/workspace-platform', async () => {
    return { platform: await defaultServerSettingsService.getWorkspacePlatform() };
  });

  fastify.put('/api/workspace-platform', async (request, reply) => {
    const parsed = WorkspacePlatform.safeParse(
      typeof request.body === 'object' && request.body !== null && 'platform' in request.body
        ? (request.body as { platform?: unknown }).platform
        : request.body,
    );
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Invalid workspace platform payload' });
    }
    return { platform: await defaultServerSettingsService.setWorkspacePlatform(parsed.data) };
  });
}

function providerUsageRefreshRequested(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const refresh = (value as { refresh?: unknown }).refresh;
  return refresh === '1' || refresh === 'true';
}

function queueAfterResponse(
  response: ServerResponse,
  delayMs: number,
  task: () => Promise<void>,
  errorPrefix: string,
): void {
  response.once('finish', () => {
    const timer = setTimeout(() => {
      void task().catch((error) => {
        console.error(`${errorPrefix}: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, delayMs);
    timer.unref();
  });
}
