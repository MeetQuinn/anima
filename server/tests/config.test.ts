import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

import { defaultAgentRegistryService } from '../agents/agent.service.js';
import { loadRuntimeAgents } from '../runtime/host.js';
import { SessionStore } from '../storage/schema/session.store.js';
import { defaultServerSettingsService } from '../settings/settings.service.js';
import { resolveAnimaHome } from '../anima-home.js';
import {
  installManagedRuntime,
  packageSpecifier,
  readManagedRuntimeStatus,
  resolveManagedAnimaHome,
} from '../runtime-management/managed-runtime.js';
import {
  AgentCreateRequest,
  agentIdFromName,
  PROVIDER_CHILD_IDLE_TIMEOUT_MS_DEFAULT,
  PROVIDER_IDLE_TIMEOUT_MS_DEFAULT,
} from '../../shared/agent-config.js';
import {
  catalogModelLabel,
  isSupportedProviderModel,
  isSupportedReasoningEffort,
  providerCatalogEntry,
  reasoningEffortsForModel,
} from '../../shared/provider-catalog.js';
import { AGENT_ID } from '../storage/schema/agent.store.js';
import { feishuFileCacheDir, slackFileCacheDir } from '../storage/schema/cache.js';
import { KB_ID } from '../storage/schema/kb.store.js';
import { withAnimaHome } from './anima-home.js';

const agentService = (agentId: string) => defaultAgentRegistryService.serviceFor(agentId);

test('agent and KB ids are one path segment, never `.` or `..`', async () => {
  for (const id of ['milo', 'u-5c0f-7f8a', 'a.b', '...', 'A_1']) {
    assert.ok(AGENT_ID.test(id), id);
    assert.ok(KB_ID.test(id), id);
  }
  for (const id of ['.', '..', '', '../x', 'a/b', 'a\\b']) {
    assert.ok(!AGENT_ID.test(id), id);
    assert.ok(!KB_ID.test(id), id);
  }

  const home = await mkdtemp(join(tmpdir(), 'anima-path-ids-'));
  try {
    await withAnimaHome(home, async () => {
      const slackRoot = join(home, 'cache', 'slack', 'files');
      assert.equal(slackFileCacheDir('T0123', 'F0456'), join(slackRoot, 'T0123', 'F0456'), 'real ids are unchanged');
      for (const [teamId, fileId] of [['T0123', '..'], ['T0123', '../../x'], ['..', '.'], ['T0123', '..%2F..']]) {
        const dir = slackFileCacheDir(teamId!, fileId!);
        assert.ok(dir.startsWith(`${slackRoot}/`) && !dir.slice(slackRoot.length).split('/').includes('..'), `${teamId}/${fileId} -> ${dir}`);
      }
      assert.equal(feishuFileCacheDir('..'), join(home, 'cache', 'feishu', 'files', 'resource'));
    });
  } finally {
    await rm(home, { force: true, recursive: true });
  }
});

test('agent creation accepts unicode-only display names with URL-safe generated ids', () => {
  assert.equal(agentIdFromName('小羊'), 'u-5c0f-7f8a');
  assert.equal(agentIdFromName('Ａｒｉａ'), 'aria');
  assert.equal(agentIdFromName('✨'), '');

  assert.equal(
    AgentCreateRequest.parse({
      name: '小羊',
      homePath: 'agents/u-5c0f-7f8a',
      role: 'Feishu test agent.',
      provider: {
        kind: 'codex-cli',
        model: 'gpt-5.5',
      },
    }).name,
    '小羊',
  );
});

test('anima home resolution prefers explicit overrides and fixes each cwd default on first use', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'anima-home-resolve-test-'));
  const explicitDir = join(rootDir, 'explicit');
  const previousCwd = process.cwd();
  const previousHome = process.env.ANIMA_HOME;
  try {
    delete process.env.ANIMA_HOME;
    process.chdir(rootDir);

    // No env var, no local .anima → default to ~/.anima
    assert.equal(resolveAnimaHome(), join(homedir(), '.anima'));

    // A new local directory does not redirect a default already in use.
    await mkdir(join(rootDir, '.anima'));
    assert.equal(resolveAnimaHome(), join(homedir(), '.anima'));

    // Local .anima present before first use wins; config.json itself is optional.
    const localCwd = join(rootDir, 'local');
    await mkdir(join(localCwd, '.anima'), { recursive: true });
    process.chdir(localCwd);
    assert.equal(resolveAnimaHome(), resolve('.anima'));

    // Explicit env and async scopes still win over the fixed default.
    await writeConfig(explicitDir, [{ id: 'explicit' }]);
    process.env.ANIMA_HOME = explicitDir;
    assert.equal(resolveAnimaHome(), resolve(explicitDir));
    delete process.env.ANIMA_HOME;
    await withAnimaHome(explicitDir, async () => {
      assert.equal(resolveAnimaHome(), resolve(explicitDir));
    });
  } finally {
    process.chdir(previousCwd);
    if (previousHome === undefined) delete process.env.ANIMA_HOME;
    else process.env.ANIMA_HOME = previousHome;
    await rm(rootDir, { force: true, recursive: true });
  }
});

test('managed runtime home defaults to ~/.anima instead of the cwd .anima', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'anima-managed-home-test-'));
  const previousCwd = process.cwd();
  const previousHome = process.env.ANIMA_HOME;
  try {
    delete process.env.ANIMA_HOME;
    process.chdir(rootDir);
    await mkdir(join(rootDir, '.anima'));

    assert.equal(resolveAnimaHome(), resolve('.anima'));
    assert.equal(resolveManagedAnimaHome(), join(homedir(), '.anima'));

    process.env.ANIMA_HOME = join(rootDir, 'explicit-home');
    assert.equal(resolveManagedAnimaHome(), resolve(rootDir, 'explicit-home'));
  } finally {
    process.chdir(previousCwd);
    if (previousHome === undefined) delete process.env.ANIMA_HOME;
    else process.env.ANIMA_HOME = previousHome;
    await rm(rootDir, { force: true, recursive: true });
  }
});

test('managed runtime install writes package metadata', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'anima-managed-runtime-test-'));
  try {
    const runtimeDir = join(rootDir, 'runtime', 'current');
    assert.equal(
      packageSpecifier({ packageName: '@meetquinn/animactl', version: '0.1.0' }),
      '@meetquinn/animactl@0.1.0',
    );
    assert.equal(
      packageSpecifier({ packageName: '@meetquinn/animactl', channel: 'canary' }),
      '@meetquinn/animactl@canary',
    );
    assert.throws(
      () => packageSpecifier({ packageName: '@meetquinn/animactl', channel: 'canary', version: '0.1.0' }),
      /Choose either --version or --channel/,
    );

    const result = await installManagedRuntime({
      packageName: '@meetquinn/animactl',
      runtimeDir,
      version: '0.1.0',
      runner: async (command, args, options) => {
        assert.equal(command, 'npm');
        assert.deepEqual(args, [
          'install',
          '--prefix',
          runtimeDir,
          '--omit=dev',
          '--no-audit',
          '--fund=false',
          '@meetquinn/animactl@0.1.0',
        ]);
        assert.equal(options.cwd, runtimeDir);
        const packageDir = join(runtimeDir, 'node_modules', '@meetquinn', 'animactl');
        await mkdir(packageDir, { recursive: true });
        await writeFile(
          join(packageDir, 'package.json'),
          `${JSON.stringify({ name: '@meetquinn/animactl', version: '0.1.0' }, null, 2)}\n`,
          'utf8',
        );
        await mkdir(join(packageDir, 'dist', 'server', 'cli'), {
          recursive: true,
        });
        await writeFile(join(packageDir, 'dist', 'server', 'cli', 'animactl.js'), '', 'utf8');
        return { stdout: 'installed', stderr: '' };
      },
    });

    assert.equal(result.metadata.packageName, '@meetquinn/animactl');
    assert.equal(result.metadata.version, '0.1.0');
    assert.equal(result.metadata.specifier, '@meetquinn/animactl@0.1.0');

    const status = await readManagedRuntimeStatus({
      packageName: '@meetquinn/animactl',
      runtimeDir,
    });
    assert.equal(status.installed, true);
    assert.equal(status.version, '0.1.0');
    assert.equal(status.metadata?.specifier, '@meetquinn/animactl@0.1.0');
  } finally {
    await rm(rootDir, { force: true, recursive: true });
  }
});

test('server config defaults to empty when config.json is missing', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'anima-config-test-'));
  const previousCwd = process.cwd();
  try {
    process.chdir(rootDir);
    await withAnimaHome(rootDir, async () => {
      assert.deepEqual(await defaultServerSettingsService.readConfig(), {});
    });
  } finally {
    process.chdir(previousCwd);
    await rm(rootDir, { force: true, recursive: true });
  }
});

test('config loader resolves homePath relative to the anima home', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'anima-config-test-'));
  try {
    const configDir = join(rootDir, 'config-root');
    await writeConfig(configDir, [
      {
        id: 'anima',
        provider: {
          kind: 'codex-cli',
          model: 'gpt-5.5',
          reasoningEffort: 'high',
        },
        slack: {
          appToken: 'xapp-config',
          botToken: 'xoxb-config',
        },
        homePath: 'agents/anima',
      },
    ]);

    await withAnimaHome(configDir, async () => {
      const agent = await agentService('anima').getConfig();
      assert.equal(agent.homePath, 'agents/anima');
      assert.equal(agent.provider?.kind, 'codex-cli');
      assert.equal(agent.provider.model, 'gpt-5.5');
      assert.equal(agent.provider.idleTimeoutMs, PROVIDER_IDLE_TIMEOUT_MS_DEFAULT);
      assert.ok('reasoningEffort' in agent.provider);
      assert.equal(agent.provider.reasoningEffort, 'high');
      assert.equal(agent.slack?.botToken, 'xoxb-config');
    });
  } finally {
    await rm(rootDir, { force: true, recursive: true });
  }
});

test('config loader reads legacy runtime key as provider config', async () => {
  const rootDir = await mkdtemp(join(tmpdir(), 'anima-config-test-'));
  try {
    const configDir = join(rootDir, 'config-root');
    await writeConfig(configDir, [
      {
        id: 'legacy',
        runtime: {
          env: { LEGACY_PROVIDER_SECRET: 'kept' },
          kind: 'codex-cli',
          model: 'gpt-5.5',
          reasoningEffort: 'high',
        },
        homePath: 'agents/legacy',
      },
    ]);

    await withAnimaHome(configDir, async () => {
      const agent = await agentService('legacy').getConfig();
      assert.equal(agent.provider.kind, 'codex-cli');
      assert.equal(agent.provider.model, 'gpt-5.5');
      assert.equal(agent.provider.env?.['LEGACY_PROVIDER_SECRET'], 'kept');
      assert.equal(agent.provider.idleTimeoutMs, PROVIDER_IDLE_TIMEOUT_MS_DEFAULT);
      assert.ok('reasoningEffort' in agent.provider);
      assert.equal(agent.provider.reasoningEffort, 'high');
      assert.equal('runtime' in agent, false);
    });
  } finally {
    await rm(rootDir, { force: true, recursive: true });
  }
});

test('kimi provider exposes and retains graded effort only for K3', async () => {
  // The menu for a model id the built-in list lacks (the live list can offer one).
  assert.deepEqual(providerCatalogEntry('kimi-cli')?.reasoningEfforts, ['low', 'high', 'max']);
  assert.deepEqual(
    reasoningEffortsForModel('kimi-cli', 'kimi-code/k3'),
    ['low', 'high', 'max'],
  );
  assert.deepEqual(
    reasoningEffortsForModel('kimi-cli', 'kimi-code/kimi-for-coding'),
    [],
  );
  assert.throws(
    () =>
      AgentCreateRequest.parse({
        name: 'Kimi',
        homePath: 'agents/kimi',
        role: 'general purpose',
        provider: {
          kind: 'kimi-cli',
          model: 'kimi-code/kimi-for-coding',
          reasoningEffort: 'high',
        },
      }),
    /unsupported reasoningEffort high/,
  );

  const configDir = await mkdtemp(join(tmpdir(), 'anima-config-test-'));
  try {
    await writeConfig(configDir, [
      {
        id: 'kimi',
        provider: {
          kind: 'kimi-cli',
          model: 'kimi-code/k3',
          reasoningEffort: 'high',
        },
        homePath: 'agents/kimi',
      },
    ]);

    await withAnimaHome(configDir, async () => {
      const agent = await agentService('kimi').getConfig();
      assert.equal(agent.provider.kind, 'kimi-cli');
      assert.equal(agent.provider.model, 'kimi-code/k3');
      assert.equal(agent.provider.reasoningEffort, 'high');
    });
  } finally {
    await rm(configDir, { force: true, recursive: true });
  }
});

test('kimi-cli catalog exposes K3 and the current managed aliases without changing the default', () => {
  const entry = providerCatalogEntry('kimi-cli');
  assert.deepEqual(entry?.models, [
    'kimi-code/k3',
    'kimi-code/kimi-for-coding',
    'kimi-code/kimi-for-coding-highspeed',
  ]);
  assert.equal(entry?.defaultModel, 'kimi-code/kimi-for-coding');

  assert.equal(
    AgentCreateRequest.parse({
      name: 'Kimi K3',
      homePath: 'agents/kimi-k3',
      role: 'general purpose',
      provider: {
        kind: 'kimi-cli',
        model: 'kimi-code/k3',
      },
    }).provider.model,
    'kimi-code/k3',
  );
});

// The built-in OpenCode list is DeepSeek's; the live list can offer any model OpenCode
// can run, so any model id saves.
test('opencode-cli catalog lists DeepSeek V4 Pro and V4.1 Flash, and saves any OpenCode model', () => {
  const entry = providerCatalogEntry('opencode-cli');
  assert.deepEqual(entry?.models, [
    'deepseek/deepseek-v4-pro',
    'deepseek/deepseek-flash',
  ]);
  assert.equal(entry?.defaultModel, 'deepseek/deepseek-v4-pro');
  assert.deepEqual(entry?.reasoningEfforts, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(
    reasoningEffortsForModel('opencode-cli', 'deepseek/deepseek-v4-pro'),
    ['high', 'max'],
  );
  assert.deepEqual(
    reasoningEffortsForModel('opencode-cli', 'deepseek/deepseek-flash'),
    ['high', 'max'],
  );

  assert.equal(
    AgentCreateRequest.parse({
      name: 'OpenCode',
      homePath: 'agents/opencode',
      role: 'general purpose',
      provider: {
        kind: 'opencode-cli',
        model: 'deepseek/deepseek-v4-flash',
      },
    }).provider.model,
    'deepseek/deepseek-v4-flash',
  );
  assert.equal(
    AgentCreateRequest.parse({
      name: 'OpenCode Zen',
      homePath: 'agents/opencode-zen',
      role: 'general purpose',
      provider: {
        kind: 'opencode-cli',
        model: 'opencode/big-pickle',
      },
    }).provider.model,
    'opencode/big-pickle',
  );
  assert.throws(
    () =>
      AgentCreateRequest.parse({
        name: 'OpenCode effort',
        homePath: 'agents/opencode-effort',
        role: 'general purpose',
        provider: {
          kind: 'opencode-cli',
          model: 'deepseek/deepseek-v4-pro',
          reasoningEffort: 'low',
        },
      }),
    /unsupported reasoningEffort low/,
  );
  assert.equal(
    AgentCreateRequest.parse({
      name: 'OpenCode effort',
      homePath: 'agents/opencode-effort',
      role: 'general purpose',
      provider: {
        kind: 'opencode-cli',
        model: 'deepseek/deepseek-v4-pro',
        reasoningEffort: 'max',
      },
    }).provider.reasoningEffort,
    'max',
  );
});

test('claude-code catalog keeps family aliases and adds version-pinned models', () => {
  const entry = providerCatalogEntry('claude-code');
  assert.deepEqual(entry?.models, [
    'opus',
    'sonnet',
    'haiku',
    'fable',
    'claude-opus-4-8',
    'claude-opus-4-6',
    'claude-sonnet-4-6',
  ]);
  assert.equal(entry?.defaultModel, 'opus');
  assert.deepEqual(
    reasoningEffortsForModel('claude-code', 'opus'),
    ['low', 'medium', 'high', 'xhigh', 'max'],
  );
  // `haiku` is Haiku 5.5, which takes effort; an older CLI's live list narrows this.
  assert.deepEqual(reasoningEffortsForModel('claude-code', 'haiku'), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(
    reasoningEffortsForModel('claude-code', 'claude-opus-4-8'),
    ['low', 'medium', 'high', 'xhigh', 'max'],
  );
  assert.deepEqual(
    reasoningEffortsForModel('claude-code', 'claude-opus-4-6'),
    ['low', 'medium', 'high', 'max'],
  );
  assert.deepEqual(
    reasoningEffortsForModel('claude-code', 'claude-sonnet-4-6'),
    ['low', 'medium', 'high', 'max'],
  );
  for (const model of ['claude-opus-4-8', 'claude-opus-4-6', 'claude-sonnet-4-6']) {
    assert.equal(
      AgentCreateRequest.parse({
        name: model,
        homePath: `agents/${model}`,
        role: 'general purpose',
        provider: {
          kind: 'claude-code',
          model,
          reasoningEffort: 'max',
        },
      }).provider.model,
      model,
    );
  }
  assert.equal(
    AgentCreateRequest.parse({
      name: 'Claude max',
      homePath: 'agents/claude-max',
      role: 'general purpose',
      provider: {
        kind: 'claude-code',
        model: 'fable',
        reasoningEffort: 'max',
      },
    }).provider.reasoningEffort,
    'max',
  );
  assert.equal(
    AgentCreateRequest.parse({
      name: 'Haiku effort',
      homePath: 'agents/haiku-effort',
      role: 'general purpose',
      provider: {
        kind: 'claude-code',
        model: 'haiku',
        reasoningEffort: 'low',
      },
    }).provider.reasoningEffort,
    'low',
  );
  for (const model of ['claude-opus-4-6', 'claude-sonnet-4-6']) {
    assert.throws(
      () =>
        AgentCreateRequest.parse({
          name: `${model} xhigh`,
          homePath: `agents/${model}-xhigh`,
          role: 'general purpose',
          provider: {
            kind: 'claude-code',
            model,
            reasoningEffort: 'xhigh',
          },
        }),
      /unsupported reasoningEffort xhigh/,
    );
  }
});

// Codex's model list is live (`model/list`), but saves are still checked against the
// built-in catalog, so the live effort menu is cut to what a save accepts.
test('codex-cli effort menu follows the live list, within what a save accepts', () => {
  const live = {
    modelReasoningEfforts: {
      'gpt-6.3-astra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
      'gpt-6.2-astra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
      'gpt-6-luna': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
      'gpt-6.2-sol': ['low', 'high'],
      'gpt-6-sol': [],
      'gpt-7-astra': ['minimal', 'low', 'medium', 'persistent'],
    },
  };
  const menus: Record<string, string[]> = {
    'gpt-6.3-astra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
    'gpt-6.2-astra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    'gpt-6-luna': ['low', 'medium', 'high', 'xhigh', 'max'],
    'gpt-6.2-sol': ['low', 'high'],
    'gpt-6-sol': [],
    'gpt-7-astra': ['low', 'medium', 'persistent'],
    // Not in the live read: the built-in menu.
    'gpt-5.5': ['low', 'medium', 'high', 'xhigh'],
  };
  for (const [model, menu] of Object.entries(menus)) {
    const offered = reasoningEffortsForModel('codex-cli', model, live);
    assert.deepEqual(offered, menu, model);
    for (const effort of offered) assert.equal(isSupportedReasoningEffort('codex-cli', effort, model), true, `${model} ${effort}`);
  }
});

// Claude Code's live list comes from its `initialize` answer. A listed model's live
// menu is cut to what a save accepts; a model only the live list has (the 1M-context
// Fable id) gets its live menu within Claude's effort vocabulary.
test('claude-code effort menus follow the live list, within what a save accepts', () => {
  const cases: Array<[string, string[], string[]]> = [
    ['opus', ['low'], ['low']],
    ['haiku', [], []],
    ['claude-opus-4-6', ['low', 'medium', 'high', 'xhigh', 'max'], ['low', 'medium', 'high', 'max']],
    ['claude-fable-5-1[1m]', ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], ['low', 'medium', 'high', 'xhigh', 'max']],
  ];
  for (const [model, live, menu] of cases) {
    const offered = reasoningEffortsForModel('claude-code', model, { modelReasoningEfforts: { [model]: live } });
    assert.deepEqual(offered, menu, model);
    assert.equal(isSupportedProviderModel('claude-code', model), true, model);
    for (const effort of offered) assert.equal(isSupportedReasoningEffort('claude-code', effort, model), true, `${model} ${effort}`);
  }
  // Without a live list, the built-in menus apply.
  assert.deepEqual(reasoningEffortsForModel('claude-code', 'opus'), ['low', 'medium', 'high', 'xhigh', 'max']);
});

// OpenCode (`opencode models --verbose`) and Kimi Code (`kimi provider list --json`)
// read their lists live the same way: a listed model's live menu is cut to what a
// save accepts, and a model only the live list has gets its live menu within the
// provider's effort vocabulary.
test('opencode-cli and kimi-cli effort menus follow the live list, within what a save accepts', () => {
  const cases: Array<[string, string, string[], string[]]> = [
    ['opencode-cli', 'deepseek/deepseek-v4-pro', ['low', 'high', 'max'], ['high', 'max']],
    ['opencode-cli', 'opencode/big-pickle', [], []],
    ['opencode-cli', 'opencode/nemotron-3.5-super-vl-free', ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'ultra'], ['none', 'minimal', 'low', 'medium', 'high', 'xhigh']],
    ['kimi-cli', 'kimi-code/k3', ['low'], ['low']],
    ['kimi-cli', 'kimi-code/kimi-for-coding', ['high'], []],
    ['kimi-cli', 'kimi-code/k4', ['low', 'medium', 'high', 'max'], ['low', 'high', 'max']],
  ];
  for (const [kind, model, live, menu] of cases) {
    const offered = reasoningEffortsForModel(kind, model, { modelReasoningEfforts: { [model]: live } });
    assert.deepEqual(offered, menu, `${kind} ${model}`);
    assert.equal(isSupportedProviderModel(kind, model), true, `${kind} ${model}`);
    for (const effort of offered) assert.equal(isSupportedReasoningEffort(kind, effort, model), true, `${kind} ${model} ${effort}`);
  }
});

// A live alias may name an Object member. It is an id like any other: the built-in
// catalog has no menu or label for it, so it gets the provider's vocabulary, the
// same as an ordinary unlisted alias.
test('live aliases that name Object members save like any other unlisted alias', () => {
  for (const model of ['review-builder', 'constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const live = JSON.parse(`{${JSON.stringify(model)}: ["low", "high"]}`) as Record<string, string[]>;
    assert.deepEqual(reasoningEffortsForModel('kimi-cli', model, { modelReasoningEfforts: live }), ['low', 'high'], model);
    assert.deepEqual(reasoningEffortsForModel('kimi-cli', model), ['low', 'high', 'max'], model);
    assert.equal(isSupportedReasoningEffort('kimi-cli', 'high', model), true, model);
    assert.equal(catalogModelLabel(model), undefined, model);
    const request = AgentCreateRequest.parse({
      name: 'Kimi',
      homePath: 'agents/kimi',
      role: 'general purpose',
      provider: { kind: 'kimi-cli', model, reasoningEffort: 'high' },
    });
    assert.equal(request.provider?.model, model);
    assert.equal(request.provider && 'reasoningEffort' in request.provider ? request.provider.reasoningEffort : undefined, 'high');
  }
});

test('codex-cli catalog includes GPT-6.3 Astra, GPT-6.2 Astra/Sol, GPT-6.1 Terra/Sol, GPT-6 Astra/Sol/Luna, and current GPT-5 models', () => {
  const entry = providerCatalogEntry('codex-cli');
  assert.deepEqual(entry?.models, [
    'gpt-6.3-astra',
    'gpt-6.2-astra',
    'gpt-6.2-sol',
    'gpt-6.1-terra',
    'gpt-6.1-sol',
    'gpt-6-astra',
    'gpt-6-sol',
    'gpt-6-luna',
    'gpt-5.6-sol',
    'gpt-5.6-terra',
    'gpt-5.6-luna',
    'gpt-5.5',
  ]);
  assert.equal(entry?.defaultModel, 'gpt-6.3-astra');
  assert.deepEqual(
    reasoningEffortsForModel('codex-cli', 'gpt-6.3-astra'),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
  );
  assert.deepEqual(
    reasoningEffortsForModel('codex-cli', 'gpt-6.2-astra'),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  );
  assert.deepEqual(
    reasoningEffortsForModel('codex-cli', 'gpt-6.2-sol'),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  );
  assert.deepEqual(
    reasoningEffortsForModel('codex-cli', 'gpt-6.1-terra'),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  );
  assert.deepEqual(
    reasoningEffortsForModel('codex-cli', 'gpt-6.1-sol'),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  );
  assert.deepEqual(
    reasoningEffortsForModel('codex-cli', 'gpt-6-astra'),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  );
  assert.deepEqual(
    reasoningEffortsForModel('codex-cli', 'gpt-6-sol'),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  );
  assert.deepEqual(
    reasoningEffortsForModel('codex-cli', 'gpt-6-luna'),
    ['low', 'medium', 'high', 'xhigh', 'max'],
  );
  assert.deepEqual(
    reasoningEffortsForModel('codex-cli', 'gpt-5.6-sol'),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  );
  assert.deepEqual(
    reasoningEffortsForModel('codex-cli', 'gpt-5.6-luna'),
    ['low', 'medium', 'high', 'xhigh', 'max'],
  );
  assert.deepEqual(
    reasoningEffortsForModel('codex-cli', 'gpt-5.5'),
    ['low', 'medium', 'high', 'xhigh'],
  );

  assert.equal(
    AgentCreateRequest.parse({
      name: 'Codex',
      homePath: 'agents/codex',
      role: 'general purpose',
      provider: {
        kind: 'codex-cli',
        model: 'gpt-6.1-sol',
      },
    }).provider.model,
    'gpt-6.1-sol',
  );
  assert.equal(
    AgentCreateRequest.parse({
      name: 'Codex Astra Ultra',
      homePath: 'agents/codex-astra-ultra',
      role: 'general purpose',
      provider: {
        kind: 'codex-cli',
        model: 'gpt-6-astra',
        reasoningEffort: 'ultra',
      },
    }).provider.reasoningEffort,
    'ultra',
  );
  assert.equal(
    AgentCreateRequest.parse({
      name: 'Codex Astra Persistent',
      homePath: 'agents/codex-astra-persistent',
      role: 'general purpose',
      provider: {
        kind: 'codex-cli',
        model: 'gpt-6.3-astra',
        reasoningEffort: 'persistent',
      },
    }).provider.reasoningEffort,
    'persistent',
  );
  assert.throws(
    () =>
      AgentCreateRequest.parse({
        name: 'Codex 6.2 Astra Persistent',
        homePath: 'agents/codex-62-astra-persistent',
        role: 'general purpose',
        provider: {
          kind: 'codex-cli',
          model: 'gpt-6.2-astra',
          reasoningEffort: 'persistent',
        },
      }),
    /unsupported reasoningEffort persistent/,
  );
  assert.throws(
    () =>
      AgentCreateRequest.parse({
        name: 'Codex Luna Ultra',
        homePath: 'agents/codex-luna-ultra',
        role: 'general purpose',
        provider: {
          kind: 'codex-cli',
          model: 'gpt-5.6-luna',
          reasoningEffort: 'ultra',
        },
      }),
    /unsupported reasoningEffort ultra/,
  );
});

test('codex-cli accepts a model id its catalog does not list yet', () => {
  // A newer Codex CLI can ship a model before Anima's catalog names it.
  assert.equal(isSupportedProviderModel('codex-cli', 'gpt-7-astra'), true);
  assert.equal(isSupportedProviderModel('codex-cli', '  '), false);
  assert.deepEqual(
    reasoningEffortsForModel('codex-cli', 'gpt-7-astra'),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
  );
  assert.equal(
    AgentCreateRequest.parse({
      name: 'Codex Next',
      homePath: 'agents/codex-next',
      role: 'general purpose',
      provider: {
        kind: 'codex-cli',
        model: 'gpt-7-astra',
        reasoningEffort: 'xhigh',
      },
    }).provider.model,
    'gpt-7-astra',
  );
  // Kimi Code, OpenCode and Claude Code read live lists too, and take unlisted ids the same way.
  assert.equal(isSupportedProviderModel('kimi-cli', 'kimi-code/k4'), true);
  assert.equal(isSupportedProviderModel('opencode-cli', 'deepseek/deepseek-chat'), true);
  assert.equal(isSupportedProviderModel('claude-code', 'claude-opus-5-5'), true);
  assert.equal(isSupportedProviderModel('claude-code', '  '), false);
});

test('grok-cli effort write-validates the provider vocabulary; per-model support is a runtime gate', () => {
  const entry = providerCatalogEntry('grok-cli');
  assert.equal(entry?.dynamicModels, true);
  assert.equal(entry?.defaultModel, '');
  assert.deepEqual(entry?.models, []);
  // Provider-wide effort menu stays empty; capability is per model.
  assert.deepEqual(entry?.reasoningEfforts, []);
  assert.equal(
    AgentCreateRequest.parse({
      name: 'Grok',
      homePath: 'agents/grok',
      role: 'general purpose',
      provider: {
        kind: 'grok-cli',
        model: 'grok-4.5',
        reasoningEffort: 'high',
      },
    }).provider.model,
    'grok-4.5',
  );
  // A valid effort token is stored as a preference regardless of the model name:
  // whether *this* model actually supports it is decided at runtime by the live ACP
  // catalog (session/set_model is gated on it), never inferred from the name at write.
  assert.equal(
    AgentCreateRequest.parse({
      name: 'Grok Composer',
      homePath: 'agents/grok-composer',
      role: 'general purpose',
      provider: {
        kind: 'grok-cli',
        model: 'grok-composer-2.5-fast',
        reasoningEffort: 'low',
      },
    }).provider.reasoningEffort,
    'low',
  );
  // xhigh is in Grok's write vocabulary (live ACP can advertise it, e.g. grok-4.6).
  assert.equal(
    AgentCreateRequest.parse({
      name: 'Grok xhigh',
      homePath: 'agents/grok-xhigh',
      role: 'general purpose',
      provider: {
        kind: 'grok-cli',
        model: 'grok-4.6',
        reasoningEffort: 'xhigh',
      },
    }).provider.reasoningEffort,
    'xhigh',
  );
  // Live menu present for the model → that menu is authoritative at write time.
  assert.equal(
    isSupportedReasoningEffort('grok-cli', 'xhigh', 'grok-4.6', {
      modelReasoningEfforts: { 'grok-4.6': ['low', 'medium', 'high', 'xhigh'] },
    }),
    true,
  );
  assert.equal(
    isSupportedReasoningEffort('grok-cli', 'xhigh', 'grok-4.6', {
      modelReasoningEfforts: { 'grok-4.6': ['low', 'medium', 'high'] },
    }),
    false,
  );
  // Empty live menu (e.g. composer) ⇒ no effort may be stored when Live is present.
  assert.equal(
    isSupportedReasoningEffort('grok-cli', 'low', 'grok-composer-2.5-fast', {
      modelReasoningEfforts: { 'grok-composer-2.5-fast': [] },
    }),
    false,
  );
  // No live snapshot ⇒ vocabulary fallback still accepts xhigh.
  assert.equal(isSupportedReasoningEffort('grok-cli', 'xhigh', 'grok-4.6'), true);
  assert.throws(
    () =>
      AgentCreateRequest.parse({
        name: 'Grok alias',
        homePath: 'agents/grok-alias',
        role: 'general purpose',
        provider: {
          kind: 'grok-cli',
          model: 'grok-build',
        },
      }),
    /unsupported model for grok-cli: grok-build/,
  );
  assert.throws(
    () =>
      AgentCreateRequest.parse({
        name: 'Grok bad effort',
        homePath: 'agents/grok-effort',
        role: 'general purpose',
        provider: {
          kind: 'grok-cli',
          model: 'grok-4.5',
          reasoningEffort: 'ultra',
        },
      }),
    /unsupported reasoningEffort ultra/,
  );
});

test('antigravity-cli models and thinking levels are live; writes accept the vocabulary', () => {
  const entry = providerCatalogEntry('antigravity-cli');
  assert.equal(entry?.command, 'agy');
  assert.equal(entry?.dynamicModels, true);
  assert.deepEqual(entry?.models, []);
  assert.deepEqual(entry?.reasoningEfforts, []);
  const parsed = AgentCreateRequest.parse({
    name: 'Antigravity',
    homePath: 'agents/antigravity',
    role: 'general purpose',
    provider: { kind: 'antigravity-cli', model: 'gemini-3.8-flash', reasoningEffort: 'high' },
  }).provider;
  assert.equal(parsed.kind, 'antigravity-cli');
  assert.equal(parsed.model, 'gemini-3.8-flash');
  const live = { modelReasoningEfforts: { 'gemini-3.8-flash': ['low', 'medium', 'high'] } };
  assert.equal(isSupportedReasoningEffort('antigravity-cli', 'high', 'gemini-3.8-flash', live), true);
  assert.equal(isSupportedReasoningEffort('antigravity-cli', 'max', 'gemini-3.8-flash', live), false);
  // A model the live snapshot does not describe falls back to the vocabulary.
  assert.equal(isSupportedReasoningEffort('antigravity-cli', 'max', 'gemini-4-argon', live), true);
  assert.deepEqual(reasoningEffortsForModel('antigravity-cli', 'gemini-3.8-flash', live), ['low', 'medium', 'high']);
  assert.deepEqual(reasoningEffortsForModel('antigravity-cli', 'gemini-3.8-flash'), []);
  assert.throws(
    () =>
      AgentCreateRequest.parse({
        name: 'Antigravity bad effort',
        homePath: 'agents/antigravity-effort',
        role: 'general purpose',
        provider: { kind: 'antigravity-cli', model: 'gemini-3.8-flash', reasoningEffort: 'ultra' },
      }),
    /unsupported reasoningEffort ultra/,
  );
});

test('provider turn and child idle timeouts default for all providers', async () => {
  for (const provider of [
    { kind: 'claude-code', model: 'opus' },
    { kind: 'codex-cli', model: 'gpt-5.5' },
    { kind: 'grok-cli', model: 'grok-4.5' },
    { kind: 'kimi-cli', model: 'kimi-code/kimi-for-coding' },
    { kind: 'opencode-cli', model: 'deepseek/deepseek-v4-pro' },
    { kind: 'pi', model: 'google/gemini-2.5-pro' },
    { kind: 'antigravity-cli', model: 'gemini-3.8-flash' },
  ]) {
    const configDir = await mkdtemp(join(tmpdir(), 'anima-config-timeout-test-'));
    try {
      await writeConfig(configDir, [
        {
          id: provider.kind,
          provider,
          homePath: `agents/${provider.kind}`,
        },
      ]);
      await withAnimaHome(configDir, async () => {
        const agent = await agentService(provider.kind).getConfig();
        assert.equal(agent.provider.idleTimeoutMs, PROVIDER_IDLE_TIMEOUT_MS_DEFAULT);
        assert.equal(agent.provider.providerChildIdleTimeoutMs, PROVIDER_CHILD_IDLE_TIMEOUT_MS_DEFAULT);
      });
    } finally {
      await rm(configDir, { force: true, recursive: true });
    }
  }
});

test('claude-code provider transport defaults to stream-json', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'anima-config-claude-transport-default-test-'));
  try {
    await writeConfig(configDir, [
      {
        id: 'anima',
        provider: {
          kind: 'claude-code',
          model: 'opus',
        },
        homePath: 'agents/anima',
      },
    ]);
    await withAnimaHome(configDir, async () => {
      const agent = await agentService('anima').getConfig();
      assert.equal(agent.provider.kind, 'claude-code');
      assert.equal(agent.provider.transport, 'stream-json');
    });
  } finally {
    await rm(configDir, { force: true, recursive: true });
  }
});

test('removed tmux transport is rejected and leaves the provider session untouched', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'anima-config-claude-transport-switch-test-'));
  try {
    await writeConfig(configDir, [
      {
        id: 'anima',
        provider: {
          kind: 'claude-code',
          model: 'opus',
          transport: 'stream-json',
        },
        homePath: 'agents/anima',
      },
    ]);
    await withAnimaHome(configDir, async () => {
      await new SessionStore('anima').write({
        createdAt: '2026-05-26T00:00:00.000Z',
        current: {
          id: 'claude-session-1',
          kind: 'claude-code',
          updatedAt: '2026-05-26T00:01:00.000Z',
        },
        updatedAt: '2026-05-26T00:01:00.000Z',
      });

      // 'tmux' was removed from ClaudeCodeTransport; stale configs must fail loudly,
      // naming the offending field and the value it expected.
      await assert.rejects(agentService('anima').updateProvider({ transport: 'tmux' as never }), (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        return message.includes('"transport"') && message.includes('stream-json');
      });

      const agent = await agentService('anima').getConfig();
      assert.equal(agent.provider.kind, 'claude-code');
      assert.equal(agent.provider.transport, 'stream-json');

      const session = await new SessionStore('anima').read();
      assert.ok(session);
      assert.equal(session.current?.id, 'claude-session-1');
      assert.equal(session.archived, undefined);
    });
  } finally {
    await rm(configDir, { force: true, recursive: true });
  }
});

test('legacy claude-code channel transport config falls back to standard mode', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'anima-config-claude-channel-legacy-test-'));
  try {
    await writeConfig(configDir, [
      {
        id: 'anima',
        provider: {
          kind: 'claude-code',
          model: 'opus',
          transport: 'channel',
        },
        homePath: 'agents/anima',
      },
    ]);
    await withAnimaHome(configDir, async () => {
      const agent = await agentService('anima').getConfig();
      assert.equal(agent.provider.kind, 'claude-code');
      assert.equal(agent.provider.transport, 'stream-json');
    });
  } finally {
    await rm(configDir, { force: true, recursive: true });
  }
});

test('agent provider env patch preserves, updates, and deletes write-only keys', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'anima-config-env-patch-test-'));
  try {
    await writeConfig(configDir, [
      {
        id: 'anima',
        provider: {
          env: {
            KEEP_ME: 'keep',
            REMOVE_ME: 'remove',
          },
          kind: 'codex-cli',
          model: 'gpt-5.5',
        },
        homePath: 'agents/anima',
      },
    ]);
    await withAnimaHome(configDir, async () => {
      const agent = await agentService('anima').updateProvider({
        env: {
          ADD_ME: 'add',
          REMOVE_ME: null,
        },
      });

      assert.deepEqual(agent.provider.env, {
        ADD_ME: 'add',
        KEEP_ME: 'keep',
      });
    });
  } finally {
    await rm(configDir, { force: true, recursive: true });
  }
});

test('agent provider env patch rejects Anima-managed launch keys', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'anima-config-env-patch-test-'));
  try {
    await writeConfig(configDir, [
      {
        id: 'anima',
        provider: {
          kind: 'codex-cli',
          model: 'gpt-5.5',
        },
        homePath: 'agents/anima',
      },
    ]);
    await withAnimaHome(configDir, async () => {
      await assert.rejects(
        agentService('anima').updateProvider({
          env: {
            SLACK_BOT_TOKEN: 'bad-token',
          },
        }),
        /SLACK_BOT_TOKEN is managed by Anima/,
      );
      await assert.rejects(
        agentService('anima').updateProvider({
          env: {
            FEISHU_APP_SECRET: 'bad-secret',
          },
        }),
        /FEISHU_APP_SECRET is managed by Anima/,
      );
    });
  } finally {
    await rm(configDir, { force: true, recursive: true });
  }
});

test('agent provider kind patch resets provider defaults, preserves env, and archives old session', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'anima-config-provider-kind-test-'));
  try {
    await writeConfig(configDir, [
      {
        id: 'anima',
        provider: {
          env: {
            CUSTOM_LAUNCH_FLAG: 'kept',
          },
          kind: 'codex-cli',
          model: 'gpt-5.5',
          providerChildIdleTimeoutMs: 12_345,
          reasoningEffort: 'high',
        },
        homePath: 'agents/anima',
      },
    ]);
    await withAnimaHome(configDir, async () => {
      await new SessionStore('anima').write({
        createdAt: '2026-05-26T00:00:00.000Z',
        current: {
          id: 'codex-thread-1',
          kind: 'codex-cli',
          updatedAt: '2026-05-26T00:01:00.000Z',
        },
        latestProviderStats: {
          activityId: 'act_stats',
          createdAt: '2026-05-26T00:01:00.000Z',
          runtimeKind: 'codex-cli',
          usedTokens: 42,
        },
        updatedAt: '2026-05-26T00:01:00.000Z',
      });

      const agent = await agentService('anima').updateProvider({
        kind: 'claude-code',
      });
      assert.equal(agent.provider.kind, 'claude-code');
      assert.equal(agent.provider.model, 'opus');
      assert.ok('reasoningEffort' in agent.provider);
      assert.equal(agent.provider.reasoningEffort, 'xhigh');
      assert.equal(agent.provider.providerChildIdleTimeoutMs, 12_345);
      assert.deepEqual(agent.provider.env, { CUSTOM_LAUNCH_FLAG: 'kept' });

      const session = await new SessionStore('anima').read();
      assert.ok(session);
      assert.equal(session.current, undefined);
      assert.equal(session.latestProviderStats, undefined);
      assert.equal(session.archived?.[0]?.kind, 'codex-cli');
      assert.equal(session.archived?.[0]?.id, 'codex-thread-1');
      assert.match(session.archived?.[0]?.note ?? '', /provider switched from codex-cli to claude-code/);
    });
  } finally {
    await rm(configDir, { force: true, recursive: true });
  }
});

test('agent provider model-only patch keeps current session', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'anima-config-provider-model-test-'));
  try {
    await writeConfig(configDir, [
      {
        id: 'anima',
        provider: {
          kind: 'codex-cli',
          model: 'gpt-5.6-luna',
          reasoningEffort: 'low',
        },
        homePath: 'agents/anima',
      },
    ]);
    await withAnimaHome(configDir, async () => {
      await new SessionStore('anima').write({
        createdAt: '2026-05-26T00:00:00.000Z',
        current: {
          id: 'codex-thread-1',
          kind: 'codex-cli',
          updatedAt: '2026-05-26T00:01:00.000Z',
        },
        updatedAt: '2026-05-26T00:01:00.000Z',
      });

      const agent = await agentService('anima').updateProvider({
        kind: 'codex-cli',
        model: 'gpt-5.5',
        reasoningEffort: 'high',
      });
      assert.equal(agent.provider.model, 'gpt-5.5');
      assert.equal('reasoningEffort' in agent.provider ? agent.provider.reasoningEffort : undefined, 'high');

      const session = await new SessionStore('anima').read();
      assert.ok(session);
      assert.equal(session.current?.id, 'codex-thread-1');
      assert.equal(session.archived, undefined);
    });
  } finally {
    await rm(configDir, { force: true, recursive: true });
  }
});

test('agent provider patch rejects invalid kind/model/effort combinations', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'anima-config-provider-invalid-test-'));
  try {
    await writeConfig(configDir, [
      {
        id: 'anima',
        provider: {
          kind: 'codex-cli',
          model: 'gpt-5.5',
          reasoningEffort: 'high',
        },
        homePath: 'agents/anima',
      },
    ]);
    await withAnimaHome(configDir, async () => {
      await assert.rejects(
        agentService('anima').updateProvider({
          kind: 'claude-code',
          model: 'opus',
          reasoningEffort: 'ultra',
        }),
        /unsupported reasoningEffort ultra/,
      );
      await assert.rejects(
        agentService('anima').updateProvider({
          kind: 'kimi-cli',
          reasoningEffort: 'high',
        }),
        /unsupported reasoningEffort high/,
      );
      await assert.rejects(
        agentService('anima').updateProvider({
          transport: 'stream-json',
        }),
        /unsupported transport for codex-cli: stream-json/,
      );
      const agent = await agentService('anima').getConfig();
      assert.equal(agent.provider.kind, 'codex-cli');
      assert.equal(agent.provider.model, 'gpt-5.5');
    });
  } finally {
    await rm(configDir, { force: true, recursive: true });
  }
});

test('config loader finds named agents and ignores home dirs without config', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'anima-config-test-'));
  try {
    await writeConfig(configDir, [
      { id: 'anima', homePath: 'agents/anima' },
      { id: 'support', profile: { displayName: 'Support Anima' } },
    ]);
    await mkdir(join(configDir, 'agents', 'scratch'), { recursive: true });

    await withAnimaHome(configDir, async () => {
      const support = await agentService('support').getConfig();
      assert.equal(support.profile?.displayName, 'Support Anima');
    });
  } finally {
    await rm(configDir, { force: true, recursive: true });
  }
});

test('agent config id must match its directory name', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'anima-config-test-'));
  try {
    await writeConfig(configDir, [{ id: 'anima' }]);
    await mkdir(join(configDir, 'agents', 'milo'), { recursive: true });
    await writeFile(
      join(configDir, 'agents', 'milo', 'config.json'),
      `${JSON.stringify({ id: 'nora' }, null, 2)}\n`,
      'utf8',
    );

    await withAnimaHome(configDir, async () => {
      await assert.rejects(defaultAgentRegistryService.listAgentConfigs(), /agent id must match directory name milo/);
    });
  } finally {
    await rm(configDir, { force: true, recursive: true });
  }
});

test('supervisor service commands ignore ambient runtime agent id', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'anima-supervisor-agents-test-'));
  const previousAgentId = process.env.ANIMA_AGENT_ID;
  try {
    await writeConfig(configDir, [{ id: 'anima' }, { id: 'milo' }, { id: 'nora' }]);
    process.env.ANIMA_AGENT_ID = 'nora';

    await withAnimaHome(configDir, async () => {
      assert.deepEqual(
        (await loadRuntimeAgents()).map((agent) => agent.id),
        ['anima', 'milo', 'nora'],
      );
      assert.deepEqual(
        (await loadRuntimeAgents({ agent: 'milo' })).map((agent) => agent.id),
        ['milo'],
      );
    });
  } finally {
    if (previousAgentId === undefined) delete process.env.ANIMA_AGENT_ID;
    else process.env.ANIMA_AGENT_ID = previousAgentId;
    await rm(configDir, { force: true, recursive: true });
  }
});

async function writeConfig(configDir: string, agents: object[]): Promise<void> {
  await mkdir(configDir, { recursive: true });
  await writeFile(join(configDir, 'config.json'), `${JSON.stringify({}, null, 2)}\n`, 'utf8');
  const seenDirs = new Set<string>();
  for (const [index, agent] of agents.entries()) {
    const id = typeof (agent as { id?: unknown }).id === 'string' ? (agent as { id: string }).id : `agent-${index}`;
    const dirName = seenDirs.has(id) ? `${id}-${index}` : id;
    seenDirs.add(dirName);
    const agentDir = join(configDir, 'agents', dirName);
    await mkdir(agentDir, { recursive: true });
    await writeFile(join(agentDir, 'config.json'), `${JSON.stringify(agent, null, 2)}\n`, 'utf8');
  }
}
