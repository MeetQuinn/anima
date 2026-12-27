import { once } from 'node:events';
import Fastify from 'fastify';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { withTempAnimaHome, writeAgentConfigs, waitFor } from './helpers/harness.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWebApp, createWebServer } from '../web/app.js';
import { registerErrorHandler } from '../web/http.js';
import { registerDashboardAuthRoutes } from '../web/dashboard-auth.js';
import { ProviderCliConflictError, ProviderCliUnavailableError } from '../provider-cli/provider-cli.service.js';
import { RuntimeUpgradeConflictError, RuntimeUpgradeUnavailableError } from '../runtime-management/runtime-upgrade.js';
import { DashboardAuthService, defaultDashboardAuthService } from '../settings/dashboard-auth.service.js';
import { defaultKbRegistryService } from '../kb/kb.service.js';
import { withAnimaHome } from './anima-home.js';
import { postJson, assertStatus } from './helpers/web-api.js';

test('web API serves the web app and agents API', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-web-api-server-test-'));
  await writeAgentConfigs(stateDir);
  await withAnimaHome(stateDir, async () => {
    const server = await createWebServer();
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') {
        throw new Error('Expected web API to listen on a TCP address.');
      }

      const html = await fetch(`http://127.0.0.1:${address.port}/`);
      assert.equal(html.status, 200);
      assert.match(await html.text(), /Anima/);

      const agentsRes = await fetch(`http://127.0.0.1:${address.port}/api/agents`);
      assert.equal(agentsRes.status, 200);
      const agentsBody = (await agentsRes.json()) as Array<{ id: string }>;
      assert.ok(Array.isArray(agentsBody));
      assert.ok(agentsBody.some((a) => a.id === 'anima'));

      const statusesRes = await fetch(`http://127.0.0.1:${address.port}/api/agent-statuses`);
      assert.equal(statusesRes.status, 200);
      const statusesBody = (await statusesRes.json()) as Array<{
        agentId: string;
      }>;
      assert.ok(Array.isArray(statusesBody));
      assert.ok(statusesBody.some((s) => s.agentId === 'anima'));

      const orderWrite = await fetch(`http://127.0.0.1:${address.port}/api/sidebar-order`, {
        body: JSON.stringify({ agents: ['anima'], kbs: ['team'] }),
        headers: { 'content-type': 'application/json' },
        method: 'PUT',
      });
      assert.equal(orderWrite.status, 200);
      assert.deepEqual(await orderWrite.json(), { sidebarOrder: { agents: ['anima'], kbs: ['team'] } });
      const orderRead = await fetch(`http://127.0.0.1:${address.port}/api/sidebar-order`);
      assert.equal(orderRead.status, 200);
      assert.deepEqual(await orderRead.json(), {
        sidebarOrder: { agents: ['anima'], kbs: ['team'] },
      });

      const platformReadDefault = await fetch(`http://127.0.0.1:${address.port}/api/workspace-platform`);
      assert.equal(platformReadDefault.status, 200);
      assert.deepEqual(await platformReadDefault.json(), { platform: 'slack' });
      const platformWrite = await fetch(`http://127.0.0.1:${address.port}/api/workspace-platform`, {
        body: JSON.stringify({ platform: 'feishu' }),
        headers: { 'content-type': 'application/json' },
        method: 'PUT',
      });
      assert.equal(platformWrite.status, 200);
      assert.deepEqual(await platformWrite.json(), { platform: 'feishu' });
      const platformRead = await fetch(`http://127.0.0.1:${address.port}/api/workspace-platform`);
      assert.equal(platformRead.status, 200);
      assert.deepEqual(await platformRead.json(), { platform: 'feishu' });
      const platformInvalid = await fetch(`http://127.0.0.1:${address.port}/api/workspace-platform`, {
        body: JSON.stringify({ platform: 'lark' }),
        headers: { 'content-type': 'application/json' },
        method: 'PUT',
      });
      assert.equal(platformInvalid.status, 400);
    } finally {
      server.close();
    }
  });
  await rm(stateDir, { force: true, recursive: true });
});

test('agent and KB routes refuse ids that would leave their directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'anima-web-path-ids-'));
  const stateDir = join(root, 'home');
  const outside = join(root, 'outside');
  await mkdir(stateDir);
  await mkdir(outside);
  await writeAgentConfigs(stateDir);
  try {
    await withAnimaHome(stateDir, async () => {
      const server = await createWebServer();
      try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected TCP address');
        const base = `http://127.0.0.1:${address.port}`;
        // fetch() would collapse a bare `%2e%2e` segment client-side, so the
        // dot-segment forms go out as raw request lines.
        const send = (method: string, path: string) =>
          new Promise<{ status: number; body: string }>((resolve, reject) => {
            const req = httpRequest({ host: '127.0.0.1', method, path, port: address.port }, (res) => {
              let body = '';
              res.on('data', (chunk) => (body += chunk));
              res.on('end', () => resolve({ body, status: res.statusCode ?? 0 }));
            });
            req.on('error', reject);
            if (method === 'POST') req.setHeader('content-type', 'application/json');
            req.end(method === 'POST' ? '{}' : undefined);
          });

        for (const [method, path] of [
          ['POST', '/api/agents/..%2F..%2Foutside/session/rotate'],
          ['GET', '/api/agents/..%2F..%2Foutside/reminders'],
          ['GET', '/api/agents/..%2F..%2Foutside/activities'],
          ['GET', '/api/agents/%2e%2e/reminders'],
          ['GET', '/api/agents/./reminders'],
        ] as const) {
          const res = await send(method, path);
          assert.equal(res.status, 400, `${method} ${path}`);
          assert.match(res.body, /invalid_agent_id/, `${method} ${path}`);
        }
        assert.deepEqual(await readdir(outside), [], 'nothing may be written outside the Anima home');

        const valid = await fetch(`${base}/api/agents/anima/reminders`);
        assert.equal(valid.status, 200, 'a real agent id still passes');

        const kb = await send('GET', '/api/kbs/%2e%2e');
        assert.equal(kb.status, 400, 'a KB id of `..` is refused');
      } finally {
        server.close();
      }
    });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test('web API reports provider availability', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-web-api-provider-availability-test-'));
  await writeAgentConfigs(stateDir);
  // No provider CLI on PATH: the availability check would otherwise run this machine's
  // real CLIs for their model lists.
  const previousPath = process.env.PATH;
  process.env.PATH = '/usr/bin:/bin';
  await withAnimaHome(stateDir, async () => {
    const server = await createWebServer();
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP address');

      const response = await fetch(`http://127.0.0.1:${address.port}/api/provider-availability`);
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        providers: Array<{ authed?: unknown; kind: string; present: unknown }>;
      };
      assert.deepEqual(body.providers.map((provider) => provider.kind).sort(), [
        'antigravity-cli',
        'claude-code',
        'codex-cli',
        'grok-cli',
        'kimi-cli',
        'opencode-cli',
        'pi',
      ]);
      for (const provider of body.providers) {
        assert.equal(typeof provider.present, 'boolean');
        assert.equal('authed' in provider, false);
      }
    } finally {
      server.close();
    }
  }).finally(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  });
  await rm(stateDir, { force: true, recursive: true });
});

test('web API manages global provider context limits without storing them in agent launch env', async () => {
  const stateDir = await mkdtemp(
    join(tmpdir(), 'anima-web-api-context-limit-'),
  );
  const kimiHome = join(stateDir, 'kimi-home');
  const previousKimiHome = process.env.KIMI_CODE_HOME;
  const previousMachineWrites = process.env.ANIMA_ALLOW_MACHINE_WRITES;
  process.env.KIMI_CODE_HOME = kimiHome;
  process.env.ANIMA_ALLOW_MACHINE_WRITES = '1';
  await writeAgentConfigs(stateDir);
  await writeFile(
    join(stateDir, 'agents', 'anima', 'config.json'),
    `${JSON.stringify(
      {
        homePath: join(stateDir, 'agent-homes', 'anima'),
        id: 'anima',
        provider: {
          env: { CODEX_SECRET: 'agent-secret-sentinel' },
          kind: 'kimi-cli',
          model: 'kimi-code/k3',
        },
        slack: { appToken: 'xapp-secret-value', botToken: 'xoxb-secret-value' },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  try {
    await withAnimaHome(stateDir, async () => {
      const server = await createWebServer();
      try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string')
          throw new Error('Expected TCP address');
        const base = `http://127.0.0.1:${address.port}`;

        const before = await fetch(`${base}/api/provider-context-limits`);
        assert.equal(before.status, 200);
        assert.equal(
          (
            (await before.json()) as {
              providers: Array<{ maxTokens: number | null; provider: string }>;
            }
          ).providers.find((row) => row.provider === 'kimi-cli')?.maxTokens,
          null,
        );

        const saved = await fetch(`${base}/api/provider-context-limits`, {
          body: JSON.stringify({ maxTokens: 262144, provider: 'kimi-cli' }),
          headers: { 'content-type': 'application/json' },
          method: 'PUT',
        });
        assert.equal(saved.status, 200);
        assert.match(
          await readFile(join(kimiHome, 'config.toml'), 'utf8'),
          /max_context_size = 262144/,
        );

        const persistedAgent = JSON.parse(
          await readFile(
            join(stateDir, 'agents', 'anima', 'config.json'),
            'utf8',
          ),
        ) as { provider: { env?: Record<string, string> } };
        assert.deepEqual(persistedAgent.provider.env, {
          CODEX_SECRET: 'agent-secret-sentinel',
        });
      } finally {
        server.close();
      }
    });
  } finally {
    if (previousKimiHome === undefined) delete process.env.KIMI_CODE_HOME;
    else process.env.KIMI_CODE_HOME = previousKimiHome;
    if (previousMachineWrites === undefined)
      delete process.env.ANIMA_ALLOW_MACHINE_WRITES;
    else process.env.ANIMA_ALLOW_MACHINE_WRITES = previousMachineWrites;
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('web API manages validated provider runtime command overrides in server config', async () => {
  const stateDir = await mkdtemp(
    join(tmpdir(), 'anima-web-api-provider-command-'),
  );
  const previousMachineWrites = process.env.ANIMA_ALLOW_MACHINE_WRITES;
  process.env.ANIMA_ALLOW_MACHINE_WRITES = '1';
  await writeAgentConfigs(stateDir);
  try {
    await withAnimaHome(stateDir, async () => {
      const server = await createWebServer();
      try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string')
          throw new Error('Expected TCP address');
        const base = `http://127.0.0.1:${address.port}`;

        const before = await fetch(`${base}/api/provider-runtime-commands`);
        assert.equal(before.status, 200);
        const beforeBody = (await before.json()) as {
          providers: Array<{
            args: string[];
            command: string | null;
            defaultCommand: string;
            provider: string;
          }>;
        };
        assert.deepEqual(
          beforeBody.providers.find((row) => row.provider === 'codex-cli'),
          { args: [], command: null, defaultCommand: 'codex', provider: 'codex-cli' },
        );

        const saved = await fetch(`${base}/api/provider-runtime-commands`, {
          body: JSON.stringify({
            args: ['--profile', 'team one'],
            command: process.execPath,
            provider: 'codex-cli',
          }),
          headers: { 'content-type': 'application/json' },
          method: 'PUT',
        });
        assert.equal(saved.status, 200);
        assert.equal(
          (
            (await saved.json()) as {
              providers: Array<{ command: string | null; provider: string }>;
            }
          ).providers.find((row) => row.provider === 'codex-cli')?.command,
          process.execPath,
        );
        assert.equal(
          (
            JSON.parse(
              await readFile(join(stateDir, 'config.json'), 'utf8'),
            ) as { providerCommands?: Record<string, string> }
          ).providerCommands?.['codex-cli'],
          process.execPath,
        );
        assert.deepEqual(
          (
            JSON.parse(
              await readFile(join(stateDir, 'config.json'), 'utf8'),
            ) as { providerArgs?: Record<string, string[]> }
          ).providerArgs?.['codex-cli'],
          ['--profile', 'team one'],
        );

        const rejected = await fetch(`${base}/api/provider-runtime-commands`, {
          body: JSON.stringify({
            command: '/definitely/missing/anima-provider-command',
            provider: 'codex-cli',
          }),
          headers: { 'content-type': 'application/json' },
          method: 'PUT',
        });
        assert.equal(rejected.status, 409);
        assert.equal(
          (
            JSON.parse(
              await readFile(join(stateDir, 'config.json'), 'utf8'),
            ) as { providerCommands?: Record<string, string> }
          ).providerCommands?.['codex-cli'],
          process.execPath,
        );

        const reset = await fetch(`${base}/api/provider-runtime-commands`, {
          body: JSON.stringify({ args: [], command: null, provider: 'codex-cli' }),
          headers: { 'content-type': 'application/json' },
          method: 'PUT',
        });
        assert.equal(reset.status, 200);
        assert.equal(
          (
            JSON.parse(
              await readFile(join(stateDir, 'config.json'), 'utf8'),
            ) as { providerCommands?: Record<string, string> }
          ).providerCommands,
          undefined,
        );
        assert.equal(
          (
            JSON.parse(
              await readFile(join(stateDir, 'config.json'), 'utf8'),
            ) as { providerArgs?: Record<string, string[]> }
          ).providerArgs,
          undefined,
        );
      } finally {
        server.close();
      }
    });
  } finally {
    if (previousMachineWrites === undefined)
      delete process.env.ANIMA_ALLOW_MACHINE_WRITES;
    else process.env.ANIMA_ALLOW_MACHINE_WRITES = previousMachineWrites;
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('server-info exposes the last standalone restart result for UI echoes', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-web-api-last-restart-test-'));
  await writeAgentConfigs(stateDir);
  await mkdir(join(stateDir, 'run'), { recursive: true });
  await writeFile(
    join(stateDir, 'run', 'services-restart-result.json'),
    `${JSON.stringify({
      completedAt: '2026-05-29T10:55:00.000Z',
      fallbackToIdle: false,
      mode: 'drain-active',
      requestedCount: 2,
      resumedCount: 2,
    })}\n`,
    'utf8',
  );
  await withAnimaHome(stateDir, async () => {
    const server = await createWebServer();
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP address');

      const response = await fetch(`http://127.0.0.1:${address.port}/api/server-info`);
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        lastRestart?: {
          completedAt: string;
          fallbackToIdle: boolean;
          logPath?: string;
          mode: string;
          requestedCount: number;
          resumedCount: number;
        };
      };
      assert.deepEqual(body.lastRestart, {
        completedAt: '2026-05-29T10:55:00.000Z',
        fallbackToIdle: false,
        logPath: join(stateDir, 'logs', 'services-restart.log'),
        mode: 'drain-active',
        requestedCount: 2,
        resumedCount: 2,
        status: 'succeeded',
      });
    } finally {
      server.close();
    }
  });
  await rm(stateDir, { force: true, recursive: true });
});

test('server-info exposes blocked standalone restart results for honest UI errors', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-web-api-blocked-restart-test-'));
  await writeAgentConfigs(stateDir);
  await mkdir(join(stateDir, 'run'), { recursive: true });
  await writeFile(
    join(stateDir, 'run', 'services-restart-result.json'),
    `${JSON.stringify({
      blockers: [
        {
          agentId: 'runner',
          itemId: 'item_running',
          since: '2026-05-29T12:38:45.950Z',
          status: 'running',
          summary: 'Long-running task',
          workerId: 'runner:123',
        },
      ],
      completedAt: '2026-05-29T12:46:22.000Z',
      message: 'Agents still working — restart did not run. Try again once they reach a safe point.',
      reason: 'drain_timeout',
      status: 'blocked',
    })}\n`,
    'utf8',
  );
  await withAnimaHome(stateDir, async () => {
    const server = await createWebServer();
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP address');

      const response = await fetch(`http://127.0.0.1:${address.port}/api/server-info`);
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        lastRestart?: {
          blockers?: Array<{ agentId: string; itemId: string; status: string }>;
          logPath?: string;
          reason?: string;
          status?: string;
        };
      };
      assert.equal(body.lastRestart?.status, 'blocked');
      assert.equal(body.lastRestart?.reason, 'drain_timeout');
      assert.deepEqual(
        body.lastRestart?.blockers?.map((blocker) => ({
          agentId: blocker.agentId,
          itemId: blocker.itemId,
          status: blocker.status,
        })),
        [{ agentId: 'runner', itemId: 'item_running', status: 'running' }],
      );
      assert.equal(body.lastRestart?.logPath, join(stateDir, 'logs', 'services-restart.log'));
    } finally {
      server.close();
    }
  });
  await rm(stateDir, { force: true, recursive: true });
});

test('server-info shows the last restart result only to a signed-in dashboard', async () => withTempAnimaHome(async (stateDir) => {
  await writeAgentConfigs(stateDir);
  await mkdir(join(stateDir, 'run'), { recursive: true });
  await writeFile(
    join(stateDir, 'run', 'services-restart-result.json'),
    `${JSON.stringify({
      blockers: [{
        agentId: 'runner',
        itemId: 'item_running',
        since: '2026-05-29T12:38:45.950Z',
        status: 'running',
        summary: 'synthetic message preview',
      }],
      completedAt: '2026-05-29T12:46:22.000Z',
      message: 'Agents still working — restart did not run.',
      reason: 'drain_timeout',
      status: 'blocked',
    })}\n`,
    'utf8',
  );
  const app = buildWebApp();
  const serverInfo = (cookie?: string) => app.inject({
    headers: cookie ? { cookie } : {},
    method: 'GET',
    url: '/api/server-info',
  });
  try {
    // Without a dashboard password, every caller is signed in.
    assert.equal((await serverInfo()).json().lastRestart?.status, 'blocked');

    await defaultDashboardAuthService.setPassword('synthetic-dashboard-password');
    const anonymous = await serverInfo();
    assert.equal(anonymous.statusCode, 200);
    const anonymousBody = anonymous.json();
    assert.equal(anonymousBody.ok, true);
    assert.equal(anonymousBody.animaHome, stateDir);
    assert.equal(typeof anonymousBody.version, 'string');
    assert.equal(typeof anonymousBody.startedAt, 'string');
    assert.equal('lastRestart' in anonymousBody, false);
    assert.doesNotMatch(anonymous.body, /synthetic message preview/);

    const login = await app.inject({
      method: 'POST',
      payload: { password: 'synthetic-dashboard-password' },
      url: '/api/auth/login',
    });
    assert.equal(login.statusCode, 200);
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    const signedIn = (await serverInfo(cookie)).json();
    assert.equal(signedIn.lastRestart?.blockers?.[0]?.summary, 'synthetic message preview');
  } finally {
    await app.close();
  }
}));

test('dashboard auth protects dashboard APIs and static app while leaving health checks public', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-dashboard-auth-test-'));
  const kbRepoDir = await mkdtemp(join(tmpdir(), 'anima-dashboard-auth-kb-'));
  try {
    await writeAgentConfigs(stateDir);
    await mkdir(join(kbRepoDir, 'docs'), { recursive: true });
    await writeFile(join(kbRepoDir, 'docs', 'report.html'), '<!doctype html><h1>Private KB</h1>\n', 'utf8');
    await mkdir(join(stateDir, 'kbs', 'test'), { recursive: true });
    await writeFile(
      join(stateDir, 'kbs', 'test', 'config.json'),
      `${JSON.stringify({ label: 'Test', path: kbRepoDir }, null, 2)}\n`,
      'utf8',
    );
    await withAnimaHome(stateDir, async () => {
      defaultKbRegistryService.clearCaches();
      await defaultDashboardAuthService.setPassword('correct horse battery staple');
      const storedConfig = await readFile(join(stateDir, 'config.json'), 'utf8');
      assert.match(storedConfig, /"dashboardAuth"/);
      assert.match(storedConfig, /"passwordHash"/);
      assert.doesNotMatch(storedConfig, /correct horse battery staple/);

      const server = await createWebServer();
      try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected TCP address');
        const base = `http://127.0.0.1:${address.port}`;

        await assertStatus(await fetch(`${base}/api/health`), 200, 'health');
        await assertStatus(await fetch(`${base}/api/server-info`), 200, 'server-info');

        const unauthenticatedAgents = await fetch(`${base}/api/agents`);
        await assertStatus(unauthenticatedAgents, 401, 'unauthenticated agents');
        const unauthenticatedBody = (await unauthenticatedAgents.json()) as {
          error?: string;
        };
        assert.equal(unauthenticatedBody.error, 'authentication_required');

        const unauthenticatedKbRaw = await fetch(`${base}/kb/raw/test/docs/report.html`);
        await assertStatus(unauthenticatedKbRaw, 401, 'unauthenticated kb raw');
        const unauthenticatedKbRawBody = (await unauthenticatedKbRaw.json()) as { error?: string };
        assert.equal(unauthenticatedKbRawBody.error, 'authentication_required');

        // The router percent-decodes paths before matching, so these reach the same
        // handlers as /api/... and /kb/raw/... and must be refused the same way.
        for (const [method, path] of [
          ['GET', '/%61pi/agents'],
          ['GET', '/api/%61gents/anima'],
          ['POST', '/%61pi/agents/anima/disable'],
          ['GET', '/%6bb/raw/test/docs/report.html'],
          ['GET', '/api/no-such-route'],
          ['GET', '/api/agents/..%2F..%2Foutside/reminders'],
        ] as const) {
          const encoded = await fetch(`${base}${path}`, { method });
          await assertStatus(encoded, 401, `unauthenticated ${method} ${path}`);
          assert.equal(((await encoded.json()) as { error?: string }).error, 'authentication_required');
        }

        const rootRedirect = await fetch(`${base}/`, { redirect: 'manual' });
        await assertStatus(rootRedirect, 302, 'dashboard root redirect');
        assert.equal(rootRedirect.headers.get('location'), '/login?next=%2F');
        const agentRouteRedirect = await fetch(`${base}/agents/anima/activity`, { redirect: 'manual' });
        await assertStatus(agentRouteRedirect, 302, 'dashboard agent route redirect');
        assert.equal(agentRouteRedirect.headers.get('location'), '/login?next=%2Fagents%2Fanima%2Factivity');
        await assertStatus(await fetch(`${base}/login`), 200, 'login page');
        await assertStatus(await fetch(`${base}/favicon.svg`), 200, 'favicon');
        const partOfAsset = await fetch(`${base}/favicon.svg`, { headers: { range: 'bytes=0-1' } });
        await assertStatus(partOfAsset, 206, 'part of an asset');
        assert.equal(partOfAsset.headers.get('content-length'), '2');

        const missingAsset = await fetch(`${base}/assets/missing.js`);
        await assertStatus(missingAsset, 404, 'missing asset');
        assert.doesNotMatch(missingAsset.headers.get('content-type') ?? '', /text\/html/);
        const assetDirectory = await fetch(`${base}/assets/`);
        await assertStatus(assetDirectory, 404, 'asset directory');
        const assetLikeAppRoute = await fetch(`${base}/agents/anima/activity.json`);
        await assertStatus(assetLikeAppRoute, 404, 'asset-like app route');
        assert.doesNotMatch(assetLikeAppRoute.headers.get('content-type') ?? '', /text\/html/);

        const badLogin = await postJson(`${base}/api/auth/login`, {
          password: 'wrong password',
        });
        await assertStatus(badLogin, 401, 'bad login');
        assert.equal(badLogin.headers.get('set-cookie')?.includes('Max-Age=0'), true);

        const goodLogin = await postJson(`${base}/api/auth/login`, {
          password: 'correct horse battery staple',
        });
        await assertStatus(goodLogin, 200, 'good login');
        const sessionCookie = goodLogin.headers.get('set-cookie')?.split(';')[0];
        assert.ok(sessionCookie?.startsWith('anima_dashboard_session='));
        if (!sessionCookie) throw new Error('Expected dashboard auth session cookie');

        await assertStatus(
          await fetch(`${base}/api/agents`, {
            headers: { cookie: sessionCookie },
          }),
          200,
          'authenticated agents',
        );
        const appRouteNamedLikeDirectory = await fetch(`${base}/assets`, { headers: { cookie: sessionCookie } });
        await assertStatus(appRouteNamedLikeDirectory, 200, 'app route named like a directory');
        assert.match(appRouteNamedLikeDirectory.headers.get('content-type') ?? '', /text\/html/);
        const authenticatedKbRaw = await fetch(`${base}/kb/raw/test/docs/report.html`, {
          headers: { cookie: sessionCookie },
        });
        await assertStatus(authenticatedKbRaw, 200, 'authenticated kb raw');
        assert.match(await authenticatedKbRaw.text(), /Private KB/);

        const logout = await fetch(`${base}/api/auth/logout`, {
          headers: { cookie: sessionCookie },
          method: 'POST',
        });
        await assertStatus(logout, 200, 'logout');
        assert.equal(logout.headers.get('set-cookie')?.includes('Max-Age=0'), true);
      } finally {
        server.close();
        defaultKbRegistryService.clearCaches();
      }
    });
  } finally {
    await rm(kbRepoDir, { force: true, recursive: true });
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('route errors carry their own status through the shared error handler', async () => {
  const fastify = Fastify({ logger: false });
  registerErrorHandler(fastify);
  const errors = {
    'cli-conflict': new ProviderCliConflictError('update running'),
    'cli-unavailable': new ProviderCliUnavailableError('not installed'),
    'upgrade-conflict': new RuntimeUpgradeConflictError('upgrade running'),
    'upgrade-unavailable': new RuntimeUpgradeUnavailableError('already up to date'),
  };
  fastify.get<{ Params: { kind: keyof typeof errors } }>('/:kind', async (request) => {
    throw errors[request.params.kind];
  });
  try {
    const seen: Record<string, [number, unknown]> = {};
    for (const kind of Object.keys(errors)) {
      const response = await fastify.inject({ method: 'GET', url: `/${kind}` });
      seen[kind] = [response.statusCode, response.json()];
    }
    assert.deepEqual(seen, {
      'cli-conflict': [409, { error: 'update running' }],
      'cli-unavailable': [503, { error: 'not installed' }],
      'upgrade-conflict': [409, { error: 'upgrade running' }],
      'upgrade-unavailable': [503, { error: 'already up to date' }],
    });
  } finally {
    await fastify.close();
  }
});

test('team routes report service errors with their status', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-web-api-team-errors-'));
  await writeAgentConfigs(stateDir);
  try {
    await withAnimaHome(stateDir, async () => {
      const server = await createWebServer();
      try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected TCP address');
        const base = `http://127.0.0.1:${address.port}`;
        const send = (method: string, path: string, body: object) => fetch(`${base}${path}`, {
          body: JSON.stringify(body),
          headers: { 'content-type': 'application/json' },
          method,
        });

        assert.equal((await send('POST', '/api/teams', { name: 'Ops' })).status, 201);
        const duplicate = await send('POST', '/api/teams', { name: 'Ops' });
        assert.equal(duplicate.status, 409);
        assert.deepEqual(await duplicate.json(), { error: 'team already exists: ops' });
        const missing = await send('PATCH', '/api/teams/nope', { name: 'Other' });
        assert.equal(missing.status, 404);
        assert.deepEqual(await missing.json(), { error: 'unknown team: nope' });
      } finally {
        server.close();
      }
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('failed-login limit keys on the connecting address, or the last address a local proxy added', async () => withTempAnimaHome(async () => {
  await defaultDashboardAuthService.setPassword('synthetic-dashboard-password');
  const app = buildWebApp();
  const login = (remoteAddress: string, forwardedFor?: string) => app.inject({
    headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {},
    method: 'POST',
    payload: { password: 'wrong-password' },
    remoteAddress,
    url: '/api/auth/login',
  });
  try {
    // Behind a local proxy, rotating the client-supplied entries does not reset the budget.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      assert.equal((await login('127.0.0.1', `198.51.100.${attempt}, 203.0.113.7`)).statusCode, 401);
    }
    assert.equal((await login('127.0.0.1', '198.51.100.99, 203.0.113.7')).statusCode, 429);
    // Another client behind the same proxy keeps its own budget.
    assert.equal((await login('127.0.0.1', '203.0.113.8')).statusCode, 401);
    // A direct peer cannot pick its key with the header.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      assert.equal((await login('192.0.2.5', `198.51.100.${attempt}`)).statusCode, 401);
    }
    assert.equal((await login('192.0.2.5', '203.0.113.9')).statusCode, 429);
  } finally {
    await app.close();
  }
}));


test('login limit reserves concurrent checks and keeps other reservations after success or expiry', { timeout: 5_000 }, async (t) => {
  const app = Fastify();
  const auth = new DashboardAuthService();
  const pending: Array<{ resolve: (ok: boolean) => void; reject: (error: Error) => void }> = [];
  t.mock.method(auth, 'login', () => new Promise((resolve, reject) => {
    pending.push({
      resolve: (ok) => resolve({ cookie: 'synthetic=1', ok, status: { authenticated: ok, enabled: true } }),
      reject,
    });
  }));
  registerDashboardAuthRoutes(app, auth);
  await app.ready();
  t.after(() => {
    pending.forEach((attempt) => attempt.resolve(false));
    return app.close();
  });
  const login = (remoteAddress = '192.0.2.40') => app.inject({ method: 'POST', url: '/api/auth/login', payload: { password: 'synthetic' }, remoteAddress }).then((response) => response.statusCode);
  const responses = Array.from({ length: 24 }, () => login());
  await waitFor(() => pending.length === 10);
  assert.equal(await login(), 429);
  // A success may reset prior failures, but nine concurrent guesses remain reserved.
  pending[0]!.resolve(true);
  assert.equal(await responses[0], 200);
  const next = login();
  await waitFor(() => pending.length === 11);
  assert.equal(await login(), 429);
  // Even a long-running verification continues to occupy its slot across a window.
  const now = Date.now();
  let clock = now + 5 * 60 * 1000 + 1;
  t.mock.method(Date, 'now', () => clock);
  assert.equal(await login(), 429);
  // A different client has an independent budget.
  const other = login('192.0.2.41');
  await waitFor(() => pending.length === 12);
  pending[11]!.resolve(false);
  assert.equal(await other, 401);
  pending.slice(1, 11).forEach((attempt) => attempt.resolve(false));
  const statuses = await Promise.all(responses);
  assert.equal(statuses.filter((status) => status === 429).length, 14);
  assert.equal(statuses.filter((status) => status === 401).length, 9);
  assert.equal(await next, 401);
  assert.equal(await login(), 429);
  // Failed attempts expire; verification exceptions release their reserved slots.
  clock = now + 10 * 60 * 1000 + 2;
  const afterWindow = login();
  await waitFor(() => pending.length === 13);
  pending[12]!.reject(new Error('synthetic verification failure'));
  assert.equal(await afterWindow, 500);
  const batch = Array.from({ length: 10 }, () => login());
  await waitFor(() => pending.length === 23);
  assert.equal(await login(), 429);
  pending.slice(13).forEach((attempt) => attempt.resolve(true));
  assert.deepEqual(await Promise.all(batch), Array(10).fill(200));
});

test('a concurrent wrong-password burst uses the real verifier only within the login budget', async () => withTempAnimaHome(async () => {
  await defaultDashboardAuthService.setPassword('synthetic-dashboard-password');
  const app = buildWebApp();
  try {
    const responses = await Promise.all(Array.from({ length: 24 }, () => app.inject({
      method: 'POST', url: '/api/auth/login', payload: { password: 'wrong-password' }, remoteAddress: '192.0.2.42',
    })));
    assert.equal(responses.filter((response) => response.statusCode === 401).length, 10);
    assert.equal(responses.filter((response) => response.statusCode === 429).length, 14);
  } finally { await app.close(); }
}));
