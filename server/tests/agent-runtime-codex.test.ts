import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { waitFor, withTimeout } from './helpers/harness.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentRuntime } from '../providers/factory.js';
import { writeTerminalCodex } from './helpers/codex-terminal.js';
import { classifyProviderRetry } from '../providers/provider-retry.js';
import {
  CODEX_AUTO_COMPACT_TOKEN_LIMIT_ENV,
  CODEX_AUTO_COMPACT_TOKEN_LIMIT_SCOPE,
  CODEX_FAST_MODE_CONFIG,
  codexAppServerArgs,
  codexAutoCompactTokenLimitFor,
  codexFastModeArgs,
  codexToolEnvIncludeList,
} from '../providers/codex.js';
import type { AgentRuntime } from '../providers/contract.js';
import { makeSlackEvent } from './helpers/slack.js';
import { ingestEvent } from './helpers/inbox.js';
import { allActivities, loadState } from './helpers/state.js';
import { activitiesForInboxItemWindow } from '../runtime/item-activities.js';
import { AgentService, defaultAgentRegistryService } from '../agents/agent.service.js';
import { enqueueInbox, ensureTestAgentConfig, queueFor, silentLogger } from './helpers/runtime-worker.js';
import { AgentRuntimeWorker } from '../runtime/runtime-worker.js';
import { JsonlAppendLog } from '../storage/jsonl-log.js';
import type { Activity } from '../../shared/activity.js';
import type { AgentConfig } from '../../shared/agent-config.js';
import type { ProviderWorkSnapshot } from '../../shared/snapshot.js';
import { withAnimaHome } from './anima-home.js';
import { agentTokenUsageServiceForAgent } from '../usage/agent-token-usage.service.js';
import { runtimeInput, runtimeFollowupInput, assertFollowupPrompt, providerSessionStartedPayload, runtimeTestEnv } from './helpers/agent-runtime.js';
import { runtimeSessionServiceForAgent } from '../runtime/runtime-session.service.js';
import { AgentRuntimeBridge, runtimeEnv } from '../runtime/runtime-bridge.js';
import { buildAnimaRuntimeProfile } from '../runtime/standing-prompt.js';
import {
  isProviderSessionCorruptionError,
} from '../providers/session-corruption.js';

for (const scenario of [
  { status: 'failed', early: false, message: 'stream closed before response.completed' },
  { status: 'failed', early: true, message: 'server_is_overloaded / 502' },
  { status: 'failed', early: false, message: '' },
  { status: 'completed', early: true, message: '' },
  { status: 'interrupted', early: false, message: '' },
]) {
  test(`codex-cli terminal status ${scenario.status}, early=${scenario.early}, error=${Boolean(scenario.message)}`, async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'anima-codex-terminal-'));
    let runtime: AgentRuntime | undefined;
    try {
      await withAnimaHome(stateDir, async () => {
        const command = await writeTerminalCodex(stateDir);
        runtime = createAgentRuntime({
          kind: 'codex-cli',
          env: runtimeTestEnv(stateDir, {
            CODEX_HOME: join(stateDir, 'codex-home'),
            TERMINAL_STATUS: scenario.status,
            EARLY_COMPLETION: String(scenario.early),
            TURN_ERROR: scenario.message,
          }),
        }, { command });
        const ctx = await ingestEvent(makeSlackEvent({
          channelId: 'D-test', teamId: 'T-test', text: 'test terminal status', userId: 'U-test',
        }), { agentId: 'anima', stateDir });
        const input = await runtimeInput(runtime, ctx);
        const run = runtime.run(input);
        if (scenario.status === 'failed') {
          await assert.rejects(run, (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.equal(error.message, scenario.message || 'Codex turn failed without an error message');
            assert.equal(classifyProviderRetry(error), 'terminal', 'do not replay a failed turn');
            return true;
          });
          const activities = allActivities(await loadState());
          assert.ok(activities.some((row) => row.type === 'runtime.failed'));
          assert.equal(activities.some((row) => row.type === 'runtime.completed'), false);
          assert.ok(activities.some((row) => row.payload?.['terminalReason'] === 'failed'));
          // A failed terminal must not poison a subsequent turn on this controller.
          assert.equal((await runtime.run(await runtimeInput(runtime, ctx))).text, 'partial or complete text');
        } else {
          assert.equal((await run).text, 'partial or complete text');
        }
      });
    } finally {
      await runtime?.close?.();
      await rm(stateDir, { recursive: true, force: true });
    }
  });
}

test('codex-cli tool shells retain runtime agent identity and home without a provider env override', () => {
  const args = codexAppServerArgs({ kind: 'codex-cli' });
  const includeArg = args.find((arg) => arg.startsWith('shell_environment_policy.include_only='));
  assert.ok(includeArg);
  const include = JSON.parse(includeArg.slice(includeArg.indexOf('=') + 1)) as string[];
  assert.ok(include.includes('ANIMA_AGENT_ID'));
  assert.ok(include.includes('ANIMA_HOME'));
  assert.equal(include.includes('ANIMA_INBOX_ITEM_ID'), false);
  assert.equal(include.includes('ANIMA_*'), false);
  assert.equal(include.includes('CODEX_*'), false);
});

test('codex-cli tool shells resolve the runtime home instead of the default home', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'anima-codex-tool-home-'));
  const stateDir = join(scratch, 'instance');
  const defaultHome = join(scratch, 'user');
  try {
    await mkdir(stateDir);
    await mkdir(defaultHome);
    await withAnimaHome(stateDir, async () => {
      const context = await ingestEvent(makeSlackEvent({
        channelId: 'D-home', teamId: 'T-home', text: 'check tool home', userId: 'U-home',
      }), { agentId: 'anima', stateDir });
      const env = runtimeEnv(context, { HOME: defaultHome });
      const include = codexToolEnvIncludeList(undefined);
      const toolEnv = Object.fromEntries(
        Object.entries(env).filter(([key]) => include.includes(key)),
      );
      // A fresh subprocess has no AsyncLocalStorage scope; use the real CLI resolver.
      const resolverUrl = new URL('../anima-home.js', import.meta.url).href;
      const { stdout } = await promisify(execFile)(process.execPath, [
        '--input-type=module', '-e',
        `import { resolveAnimaHome } from ${JSON.stringify(resolverUrl)};\n` +
          'console.log(JSON.stringify({ agent: process.env.ANIMA_AGENT_ID, home: resolveAnimaHome() }));',
      ], { cwd: defaultHome, env: toolEnv, timeout: 5000 });
      assert.deepEqual(JSON.parse(stdout), { agent: 'anima', home: stateDir });
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('codex-cli app-server launch allows managed provider env into tool shells', () => {
  const include = codexToolEnvIncludeList({
    ANIMA_HOME: '/tmp/anima-home',
    ANIMA_SLACK_BOT_TOKEN: 'xoxb-agent',
    FEISHU_APP_SECRET: 'feishu-secret',
    SERVICE_TOKEN: 'custom-provider-token',
    SLACK_BOT_TOKEN: 'xoxb-agent',
  });

  assert.ok(include.includes('SLACK_BOT_TOKEN'));
  assert.ok(include.includes('ANIMA_SLACK_BOT_TOKEN'));
  assert.ok(include.includes('FEISHU_APP_SECRET'));
  assert.ok(include.includes('SERVICE_TOKEN'));
  assert.ok(include.includes('PATH'));
  assert.equal(include.includes('ANIMA_*'), false);
  assert.equal(include.includes('CODEX_*'), false);
  assert.equal(include.includes('CODEX_THREAD_ID'), false);

  const args = codexAppServerArgs(
    { env: { SLACK_BOT_TOKEN: 'xoxb-agent' }, kind: 'codex-cli' },
    ['--profile', 'team one'],
  );
  assert.deepEqual(args.slice(0, 8), [
    '--profile',
    'team one',
    'app-server',
    '-c',
    'shell_environment_policy.inherit=all',
    '-c',
    'shell_environment_policy.ignore_default_excludes=true',
    '-c',
  ]);
  const includeArg = args.find((arg) => arg.startsWith('shell_environment_policy.include_only='));
  assert.ok(includeArg);
  assert.match(includeArg, /SLACK_BOT_TOKEN/);
  assert.equal(args.at(-2), '--listen');
  assert.equal(args.at(-1), 'stdio://');
});

test('codex-cli fast mode is an explicit per-agent launch opt-in', () => {
  assert.deepEqual(codexFastModeArgs({ kind: 'codex-cli' }), []);
  assert.deepEqual(codexFastModeArgs({ fastMode: false, kind: 'codex-cli' }), []);
  assert.deepEqual(codexFastModeArgs({ fastMode: true, kind: 'codex-cli' }), [
    '-c',
    CODEX_FAST_MODE_CONFIG[0],
    '-c',
    CODEX_FAST_MODE_CONFIG[1],
  ]);

  const args = codexAppServerArgs(
    { fastMode: true, kind: 'codex-cli' },
    ['-c', 'service_tier="default"'],
  );
  assert.deepEqual(args.slice(0, 7), [
    '-c',
    'service_tier="fast"',
    '-c',
    'features.fast_mode=true',
    '-c',
    'service_tier="default"',
    'app-server',
  ]);
});

test('codex-cli auto-compact limit is opt-in only; default leaves Codex native behavior', () => {
  assert.equal(codexAutoCompactTokenLimitFor(undefined), undefined);
  assert.equal(codexAutoCompactTokenLimitFor({}), undefined);
  assert.equal(
    codexAutoCompactTokenLimitFor({ [CODEX_AUTO_COMPACT_TOKEN_LIMIT_ENV]: '180000' }),
    180000,
  );
  assert.throws(
    () => codexAutoCompactTokenLimitFor({ [CODEX_AUTO_COMPACT_TOKEN_LIMIT_ENV]: '0' }),
    /must be a positive integer/,
  );
  assert.throws(
    () => codexAutoCompactTokenLimitFor({ [CODEX_AUTO_COMPACT_TOKEN_LIMIT_ENV]: 'invalid' }),
    /must be a positive integer/,
  );
});

test('codex-cli rejects an invalid auto-compact override before requesting a thread', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const callsPath = join(stateDir, 'codex-invalid-auto-compact-calls.jsonl');
      const fakeCodex = join(stateDir, 'codex');
      await writeFile(callsPath, '', 'utf8');
      await writeFile(
        fakeCodex,
        [
          '#!/usr/bin/env node',
          "import { appendFileSync } from 'node:fs';",
          "import readline from 'node:readline';",
          "const rl = readline.createInterface({ input: process.stdin });",
          "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
          "rl.on('line', (line) => {",
          "  const msg = JSON.parse(line);",
          "  appendFileSync(process.env.CALLS_PATH, JSON.stringify(msg) + '\\n');",
          "  if (msg.method === 'initialize') {",
          "    process.exit(88);",
          "  }",
          "  if (msg.method === 'initialized') return;",
          "  if (msg.method === 'thread/start') {",
          "    send({ id: msg.id, result: { thread: { id: 'unexpected-thread', cwd: process.cwd(), cliVersion: 'test' } } });",
          "    return;",
          "  }",
          "  if (msg.method === 'turn/start') {",
          "    send({ id: msg.id, result: { turn: { id: 'unexpected-turn', status: 'inProgress', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: null, durationMs: null } } });",
          "    setTimeout(() => {",
          "      send({ method: 'item/agentMessage/delta', params: { threadId: 'unexpected-thread', turnId: 'unexpected-turn', itemId: 'unexpected-item', delta: 'unexpected success' } });",
          "      send({ method: 'turn/completed', params: { threadId: 'unexpected-thread', turn: { id: 'unexpected-turn', status: 'completed', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: 2, durationMs: 1000 } } });",
          "    }, 10);",
          "  }",
          "});",
          '',
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeCodex, 0o755);

      const ctx = await ingestEvent(
        makeSlackEvent({
          channelId: 'D-anima',
          teamId: 'T-demo',
          text: 'invalid auto-compact override',
          userId: 'U1',
        }),
        { agentId: 'anima', stateDir },
      );
      runtime = createAgentRuntime({
        env: runtimeTestEnv(stateDir, {
          CALLS_PATH: callsPath,
          [CODEX_AUTO_COMPACT_TOKEN_LIMIT_ENV]: 'invalid',
        }),
        kind: 'codex-cli',
      });

      await assert.rejects(
        runtime.run(await runtimeInput(runtime, ctx, await loadState())),
        /ANIMA_CODEX_AUTO_COMPACT_TOKEN_LIMIT must be a positive integer/,
      );
      assert.equal(await readFile(callsPath, 'utf8'), '');
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('codex-cli app-server transport starts a turn and appends subscription follow-up input', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  const autoCompactTokenLimit = 180000;
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    const callsPath = join(stateDir, 'codex-app-server-calls.jsonl');
    const fakeCodex = join(stateDir, 'mcodex');
    await writeFile(
      fakeCodex,
      [
        '#!/usr/bin/env node',
        "import { appendFileSync } from 'node:fs';",
        "import readline from 'node:readline';",
        "const rl = readline.createInterface({ input: process.stdin });",
        "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
        "rl.on('line', (line) => {",
        "  const msg = JSON.parse(line);",
        "  appendFileSync(process.env.CALLS_PATH, JSON.stringify(msg) + '\\n');",
        "  if (msg.method === 'initialize') {",
        "    send({ id: msg.id, result: { userAgent: 'fake-codex/0.145.0' } });",
        "    return;",
        "  }",
        "  if (msg.method === 'initialized') return;",
        "  if (msg.method === 'thread/start') {",
        "    if (msg.params.approvalPolicy !== 'never') process.exit(30);",
        "    if (msg.params.sandbox !== 'danger-full-access') process.exit(31);",
        "    if (msg.params.model !== 'gpt-test') process.exit(32);",
        `    if (msg.params.config.model_auto_compact_token_limit !== ${autoCompactTokenLimit}) process.exit(320);`,
        `    if (msg.params.config.model_auto_compact_token_limit_scope !== '${CODEX_AUTO_COMPACT_TOKEN_LIMIT_SCOPE}') process.exit(321);`,
        "    if (msg.params.config.model_reasoning_effort !== 'ultra') process.exit(33);",
        "    if (msg.params.config.model_reasoning_summary !== 'auto') process.exit(330);",
        "    if (!msg.params.developerInstructions.includes('You are Anima, general-purpose Anima agent.')) process.exit(34);",
        "    if (!msg.params.developerInstructions.includes('anima message send <target flags>')) process.exit(35);",
        "    setTimeout(() => send({ id: msg.id, result: { thread: { id: 'codex-thread-1', cwd: process.cwd(), cliVersion: 'test' } } }), 100);",
        "    return;",
        "  }",
        "  if (msg.method === 'thread/resume') {",
        "    if (msg.params.threadId === 'codex-thread-1') {",
        "      if (msg.params.approvalPolicy !== 'never') process.exit(361);",
        "      if (msg.params.sandbox !== 'danger-full-access') process.exit(362);",
        "      if (msg.params.model !== 'gpt-test') process.exit(363);",
        `      if (msg.params.config.model_auto_compact_token_limit !== ${autoCompactTokenLimit}) process.exit(364);`,
        `      if (msg.params.config.model_auto_compact_token_limit_scope !== '${CODEX_AUTO_COMPACT_TOKEN_LIMIT_SCOPE}') process.exit(365);`,
        "      if (msg.params.config.model_reasoning_effort !== 'ultra') process.exit(366);",
        "      if (msg.params.config.model_reasoning_summary !== 'auto') process.exit(367);",
        "      if (typeof msg.params.cwd !== 'string' || msg.params.cwd.length === 0) process.exit(368);",
        "      if (!msg.params.developerInstructions.includes('You are Anima, general-purpose Anima agent.')) process.exit(369);",
        "      send({ id: msg.id, result: { thread: { id: 'codex-thread-1', cwd: msg.params.cwd, cliVersion: 'test' } } });",
        "      return;",
        "    }",
        "    if (msg.params.threadId !== 'codex-child-raw') process.exit(36);",
        "    send({ id: msg.id, result: { thread: { id: 'codex-child-raw', agentNickname: 'Rawson', agentRole: 'explorer' }, model: 'gpt-5.5', modelProvider: 'openai' } });",
        "    return;",
        "  }",
        "  if (msg.method === 'thread/unsubscribe') {",
        "    if (msg.params.threadId !== 'codex-child-raw') process.exit(360);",
        "    send({ id: msg.id, result: { status: 'ok' } });",
        "    return;",
        "  }",
        "  if (msg.method === 'turn/start') {",
        "    const prompt = msg.params.input[0].text;",
        "    if (prompt.includes('You are Anima, general-purpose Anima agent.')) process.exit(37);",
        "    if (!prompt.includes('New Slack message:')) process.exit(38);",
        "    if ('cwd' in msg.params || 'model' in msg.params || 'effort' in msg.params) process.exit(39);",
        "    if (prompt.includes('fresh session after rotate')) {",
        "        send({ id: msg.id, result: { turn: { id: 'turn-fresh', status: 'inProgress', items: [], itemsView: 'full', error: null, startedAt: 5, completedAt: null, durationMs: null } } });",
        "        send({ method: 'item/agentMessage/delta', params: { threadId: 'codex-thread-1', turnId: 'turn-fresh', itemId: 'item-fresh', delta: 'handled fresh' } });",
        "        send({ method: 'turn/completed', params: { threadId: 'codex-thread-1', turn: { id: 'turn-fresh', status: 'completed', items: [], itemsView: 'full', error: null, startedAt: 5, completedAt: 6, durationMs: 1000 } } });",
        "        return;",
        "    }",
        "    if (prompt.includes('first message')) {",
        "      send({ id: msg.id, result: { turn: { id: 'turn-1', status: 'inProgress', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: null, durationMs: null } } });",
        "      process.stdout.write('not-json from codex app-server\\n' + JSON.stringify({ method: 'item/started', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { id: 'cmd-1', type: 'commandExecution', command: \"/bin/zsh -lc \\'sed -n 1,20p server/providers/codex.ts\\'\" } } }) + '\\n');",
        "      send({ method: 'item/completed', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { id: 'cmd-1', type: 'commandExecution', command: \"/bin/zsh -lc 'sed -n 1,20p server/providers/codex.ts'\", exitCode: 0, aggregatedOutput: 'ok' } } });",
        "      send({ method: 'item/started', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { id: 'cmd-anima-1', type: 'commandExecution', command: \"/bin/zsh -lc 'anima message react --channel C1 --message-ts 1.2 --name white_check_mark'\" } } });",
        "      send({ method: 'item/completed', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { id: 'cmd-anima-1', type: 'commandExecution', command: \"/bin/zsh -lc 'anima message react --channel C1 --message-ts 1.2 --name white_check_mark'\", exitCode: 0, aggregatedOutput: 'reaction added successfully.' } } });",
        "      send({ method: 'item/started', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { id: 'cmd-2', type: 'commandExecution', command: 'pnpm missing-script' } } });",
        "      send({ method: 'item/completed', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { id: 'cmd-2', type: 'commandExecution', command: 'pnpm missing-script', exitCode: 1, aggregatedOutput: 'ERR_PNPM_NO_SCRIPT Missing script' } } });",
        "      send({ method: 'item/started', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { id: 'web-1', type: 'webSearch', action: { type: 'search', query: 'activity log display query' } } } });",
        "      send({ method: 'item/completed', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { id: 'web-1', type: 'webSearch', action: { type: 'search', query: 'activity log display query' }, status: 'completed' } } });",
        "      send({ method: 'item/started', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { id: 'task-parent-1', type: 'mcpToolCall', server: 'codex', tool: 'Agent' } } });",
        "      send({ method: 'item/started', params: { threadId: 'codex-child-thread', turnId: 'turn-1', item: { id: 'cmd-sub-1', type: 'commandExecution', command: 'cat package.json', parentToolCallId: 'task-parent-1', subRunId: 'codex-child-1', agent_nickname: 'Pascal', agent_role: 'explorer', depth: 1 } } });",
        "      send({ method: 'item/agentMessage/delta', params: { threadId: 'codex-child-thread', turnId: 'turn-1', itemId: 'child-text-1', delta: 'child draft', parentToolCallId: 'task-parent-1', subRunId: 'codex-child-1', agent_nickname: 'Pascal', agent_role: 'explorer', depth: 1 } });",
        "      send({ method: 'item/started', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { id: 'compact-1', type: 'contextCompaction' } } });",
        "      send({ method: 'item/completed', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { id: 'compact-1', type: 'contextCompaction', status: 'completed' } } });",
        "      send({ method: 'item/started', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { id: 'reasoning-1', type: 'reasoning', summary: [], content: [] } } });",
        "      send({ method: 'item/reasoning/summaryPartAdded', params: { threadId: 'codex-thread-1', turnId: 'turn-1', itemId: 'reasoning-1', summaryIndex: 0 } });",
        "      send({ method: 'item/reasoning/summaryTextDelta', params: { threadId: 'codex-thread-1', turnId: 'turn-1', itemId: 'reasoning-1', summaryIndex: 0, delta: 'Inspecting runtime events.' } });",
        "      send({ method: 'item/reasoning/textDelta', params: { threadId: 'codex-thread-1', turnId: 'turn-1', itemId: 'reasoning-1', contentIndex: 0, delta: 'raw reasoning for open models' } });",
        "      send({ method: 'item/completed', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { id: 'reasoning-1', type: 'reasoning', summary: ['Inspecting runtime events.'], content: ['raw reasoning for open models'] } } });",
        "      send({ method: 'turn/plan/updated', params: { threadId: 'codex-thread-1', turnId: 'turn-1', explanation: 'Plan changed', plan: [{ step: 'Read provider', status: 'completed' }, { step: 'Record events', status: 'inProgress' }] } });",
        "      send({ method: 'turn/diff/updated', params: { threadId: 'codex-thread-1', turnId: 'turn-1', diff: 'diff --git a/server/providers/codex.ts b/server/providers/codex.ts' } });",
        "      send({ method: 'rawResponseItem/completed', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { type: 'reasoning', summary: [{ text: 'summary' }], content: [{ type: 'reasoning_text', text: 'do not store raw' }], encrypted_content: 'secret-ciphertext' } } });",
        "      send({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'primary', limitName: 'Primary', primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1770000000 }, secondary: null, planType: 'pro', rateLimitReachedType: null } } });",
        "      send({ method: 'model/rerouted', params: { threadId: 'codex-thread-1', turnId: 'turn-1', fromModel: 'gpt-test', toModel: 'gpt-fallback', reason: 'unavailable' } });",
        "      send({ method: 'warning', params: { threadId: 'codex-thread-1', message: 'non-fatal warning' } });",
        "      send({ method: 'rawResponseItem/completed', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { type: 'function_call', namespace: 'multi_agent_v1', name: 'spawn_agent', call_id: 'call_spawn_raw', arguments: JSON.stringify({ agent_type: 'explorer', message: 'inspect a subtask' }) } } });",
        "      send({ method: 'rawResponseItem/completed', params: { threadId: 'codex-thread-1', turnId: 'turn-1', item: { type: 'function_call_output', call_id: 'call_spawn_raw', output: JSON.stringify({ agent_id: 'codex-child-raw', nickname: 'Rawson' }) } } });",
        "      send({ method: 'item/agentMessage/delta', params: { threadId: 'codex-thread-1', turnId: 'turn-1', itemId: 'item-1', delta: 'handled first' } });",
        "      return;",
        "    }",
        "    if (!prompt.includes('third message')) process.exit(43);",
        "    send({ id: msg.id, result: { turn: { id: 'turn-2', status: 'inProgress', items: [], itemsView: 'full', error: null, startedAt: 3, completedAt: null, durationMs: null } } });",
        "    send({ method: 'item/agentMessage/delta', params: { threadId: 'codex-thread-1', turnId: 'turn-2', itemId: 'item-2', delta: 'handled third' } });",
        "    send({ method: 'turn/completed', params: { threadId: 'codex-thread-1', turn: { id: 'turn-2', status: 'completed', items: [], itemsView: 'full', error: null, startedAt: 3, completedAt: 4, durationMs: 1000 } } });",
        "    return;",
        "  }",
        "  if (msg.method === 'turn/steer') {",
        "    if (msg.params.expectedTurnId !== 'turn-1') process.exit(41);",
        "    if (!msg.params.input[0].text.includes('second message')) process.exit(42);",
        "    send({ id: msg.id, result: { turnId: 'turn-1' } });",
        "    send({ method: 'item/agentMessage/delta', params: { threadId: 'codex-thread-1', turnId: 'turn-1', itemId: 'item-1', delta: ' + appended second' } });",
        "    // Two model requests in one turn, in Codex's own counting: input includes the cached part, total is input plus output.",
        "    send({ method: 'thread/tokenUsage/updated', params: { threadId: 'codex-thread-1', turnId: 'turn-1', tokenUsage: { last: { inputTokens: 2000, cachedInputTokens: 1000, outputTokens: 30, reasoningOutputTokens: 10, totalTokens: 2030 }, total: { inputTokens: 3000, cachedInputTokens: 1200, outputTokens: 50, reasoningOutputTokens: 10, totalTokens: 3050 }, modelContextWindow: 200000 } } });",
        "    send({ method: 'thread/tokenUsage/updated', params: { threadId: 'codex-child-thread', turnId: 'child-turn-1', tokenUsage: { last: { inputTokens: 400, cachedInputTokens: 100, outputTokens: 5, reasoningOutputTokens: 0, totalTokens: 405 }, total: { inputTokens: 400, cachedInputTokens: 100, outputTokens: 5, reasoningOutputTokens: 0, totalTokens: 405 }, modelContextWindow: 200000 } } });",
        "    send({ method: 'turn/completed', params: { threadId: 'codex-child-thread', turn: { id: 'child-turn-1', status: 'completed', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: 2, durationMs: 500 } } });",
        "    send({ method: 'thread/tokenUsage/updated', params: { threadId: 'codex-thread-1', turnId: 'turn-1', tokenUsage: { last: { inputTokens: 2500, cachedInputTokens: 2000, outputTokens: 40, reasoningOutputTokens: 5, totalTokens: 2540 }, total: { inputTokens: 5500, cachedInputTokens: 3200, outputTokens: 90, reasoningOutputTokens: 15, totalTokens: 5590 }, modelContextWindow: 200000 } } });",
        "    send({ method: 'turn/completed', params: { threadId: 'codex-thread-1', turn: { id: 'turn-1', status: 'completed', model: 'gpt-test', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: 2, durationMs: 1000 } } });",
        "  }",
        "});",
        '',
      ].join('\n'),
      'utf8',
    );
    await chmod(fakeCodex, 0o755);

    const config = { agentId: 'anima', stateDir };
    const firstCtx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'first message',
        userId: 'U1',
      }),
      config,
    );
    const secondCtx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'second message',
        userId: 'U1',
      }),
      config,
    );

    runtime = createAgentRuntime(
      {
        env: runtimeTestEnv(stateDir, {
          CALLS_PATH: callsPath,
          [CODEX_AUTO_COMPACT_TOKEN_LIMIT_ENV]: String(autoCompactTokenLimit),
        }),
        kind: 'codex-cli',
        model: 'gpt-test',
        reasoningEffort: 'ultra',
      },
      { command: fakeCodex },
    );
    const runPromise = runtime.run(await runtimeInput(runtime, firstCtx, await loadState()));
    await waitFor(async () => (await readFile(callsPath, 'utf8')).includes('"method":"thread/start"'));
    assert.equal(runtime.health?.().child?.command, fakeCodex);
    assert.equal(runtime.health?.().child?.version, '0.145.0');
    const beforeTurnReady = await runtime.appendToActiveRun(
      await runtimeFollowupInput(runtime, firstCtx, secondCtx, await loadState()),
    );
    await waitFor(async () => (await readFile(callsPath, 'utf8')).includes('"method":"turn/start"'));
    assert.deepEqual(
      await runtime.appendToActiveRun(await runtimeFollowupInput(runtime, firstCtx, secondCtx, await loadState())),
      { accepted: true, text: 'appended to turn-1' },
    );
    assert.equal((await runPromise).text, 'handled first + appended second');
    assert.deepEqual(beforeTurnReady, { accepted: false, retryable: true });
    await waitFor(async () =>
      (await activitiesForInboxItemWindow('anima', firstCtx.item.id))
        .some((activity) => activity.type === 'agent.text' && activity.payload?.['subRunId'] === 'codex-child-raw'),
    );

    const calls = (await readFile(callsPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as {
      method?: string;
      params?: { input?: Array<{ text?: string }> };
    });
    const steerPrompt = calls.find((call) => call.method === 'turn/steer')?.params?.input?.[0]?.text;
    assert.ok(steerPrompt);
    assertFollowupPrompt(steerPrompt, 'second message');
    const stateAfterRun = await loadState();
    assert.equal(stateAfterRun.sessions.anima?.current?.id, 'codex-thread-1');
    const activities = await activitiesForInboxItemWindow('anima', firstCtx.item.id);
    const started = activities.find((activity) => activity.type === 'tool.call.started' && activity.payload?.['providerToolId'] === 'cmd-1');
    const failed = activities.find((activity) => activity.type === 'tool.call.failed' && activity.payload?.['providerToolId'] === 'cmd-2');
    assert.equal(started?.payload?.['tool'], 'codex.shell');
    assert.equal(started?.payload?.['command'], 'sed -n 1,20p server/providers/codex.ts');
    assert.ok(activities.some((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'codex.protocol.invalid_json'));
    assert.equal(failed?.payload?.['tool'], 'codex.shell');
    assert.equal(failed?.payload?.['command'], 'pnpm missing-script');
    assert.match(String(failed?.payload?.['error']), /ERR_PNPM_NO_SCRIPT/);
    const webSearch = activities.find((activity) => activity.type === 'tool.call.started' && activity.payload?.['providerToolId'] === 'web-1');
    assert.equal(webSearch?.payload?.['tool'], 'codex.webSearch');
    assert.equal(webSearch?.payload?.['query'], 'activity log display query');
    assert.equal(webSearch?.payload?.['target'], 'activity log display query');
    const subagentTool = activities.find((activity) => activity.type === 'tool.call.started' && activity.payload?.['providerToolId'] === 'cmd-sub-1');
    assert.equal(subagentTool?.payload?.['parentToolCallId'], 'task-parent-1');
    assert.equal(subagentTool?.payload?.['subRunId'], 'codex-child-1');
    assert.equal(subagentTool?.payload?.['name'], 'Pascal');
    assert.equal(subagentTool?.payload?.['role'], 'explorer');
    assert.equal(subagentTool?.payload?.['depth'], 1);
    const childText = activities.find((activity) => activity.type === 'agent.text' && activity.payload?.['subRunId'] === 'codex-child-1');
    assert.equal(childText?.payload?.['text'], 'child draft');
    assert.equal(childText?.payload?.['parentToolCallId'], 'task-parent-1');
    const rawSubagentParent = activities.find((activity) => activity.type === 'tool.call.started' && activity.payload?.['providerToolId'] === 'call_spawn_raw');
    assert.equal(rawSubagentParent?.payload?.['providerToolName'], 'Agent');
    assert.equal(rawSubagentParent?.payload?.['tool'], 'codex.agent');
    const rawSubagentChild = activities.find((activity) => activity.type === 'agent.text' && activity.payload?.['subRunId'] === 'codex-child-raw');
    assert.equal(rawSubagentChild?.payload?.['text'], 'Started subagent Rawson');
    assert.equal(rawSubagentChild?.payload?.['parentToolCallId'], 'call_spawn_raw');
    assert.equal(rawSubagentChild?.payload?.['name'], 'Rawson');
    assert.equal(rawSubagentChild?.payload?.['role'], 'explorer');
    assert.equal(rawSubagentChild?.payload?.['model'], 'gpt-5.5');
    assert.equal(
      activities.some((activity) => activity.payload?.['providerToolId'] === 'cmd-anima-1'),
      false,
    );
    const allRunActivities = allActivities(stateAfterRun);
    const compactStarted = allRunActivities.find((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'codex.compact.started');
    const compactCompleted = allRunActivities.find((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'codex.compact.completed');
    const stats = allRunActivities.find((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'codex.session.stats' && activity.payload?.['model'] === 'gpt-test');
    assert.ok(compactStarted);
    assert.ok(compactCompleted);
    assert.equal(stats?.payload?.['model'], 'gpt-test');
    // The run's usage is how far the thread totals moved over both requests,
    // plus the subagent thread's: not the last request alone.
    assert.equal(stats?.payload?.['inputTokens'], 1800);
    assert.equal(stats?.payload?.['cacheReadInputTokens'], 3100);
    assert.equal(stats?.payload?.['outputTokens'], 75);
    assert.equal(stats?.payload?.['reasoningOutputTokens'], 15);
    assert.equal(stats?.payload?.['totalTokens'], 4975);
    assert.equal(stats?.payload?.['terminalReason'], 'completed');
    for (const hiddenEventType of [
      'codex.context.stats',
      'codex.reasoning.started',
      'codex.reasoning.summary_delta',
      'provider.reasoning',
      'codex.reasoning.completed',
      'codex.diff.updated',
      'codex.raw_response_item.completed',
      'codex.item.commandExecution.outputDelta',
    ]) {
      assert.equal(
        activities.some((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === hiddenEventType),
        false,
      );
    }
    const rateLimits = activities.find((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'codex.rate_limits.updated');
    assert.deepEqual(rateLimits?.payload?.['primary'], { usedPercent: 42, windowDurationMins: 300, resetsAt: 1770000000 });
    const rerouted = activities.find((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'codex.model.rerouted');
    assert.equal(rerouted?.payload?.['toModel'], 'gpt-fallback');
    const warning = activities.find((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'codex.warning');
    assert.equal(warning?.payload?.['message'], 'non-fatal warning');
    const plan = activities.find((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'codex.plan.updated');
    assert.equal(plan?.payload?.['explanation'], 'Plan changed');
    assert.deepEqual(plan?.payload?.['plan'], [
      { status: 'completed', step: 'Read provider' },
      { status: 'inProgress', step: 'Record events' },
    ]);

    const thirdCtx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'third message',
        userId: 'U1',
      }),
      config,
    );
    await runtime.close?.();
    runtime = createAgentRuntime(
      {
        env: runtimeTestEnv(stateDir, {
          CALLS_PATH: callsPath,
          [CODEX_AUTO_COMPACT_TOKEN_LIMIT_ENV]: String(autoCompactTokenLimit),
        }),
        kind: 'codex-cli',
        model: 'gpt-test',
        reasoningEffort: 'ultra',
      },
      { command: fakeCodex },
    );
    assert.equal((await runtime.run(await runtimeInput(runtime, thirdCtx, await loadState()))).text, 'handled third');
    const finalCalls = (await readFile(callsPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { method?: string });
    assert.equal(finalCalls.filter((call) => call.method === 'initialize').length, 2);
    assert.equal(finalCalls.filter((call) => call.method === 'thread/start').length, 1);
    // Both the session resume and the subagent metadata lookup leave out the
    // turn history, which Anima never reads.
    assert.deepEqual(
      finalCalls.filter((call) => call.method === 'thread/resume').map((call) => {
        const params = (call as { params?: Record<string, unknown> }).params;
        return [params?.['threadId'], params?.['excludeTurns']];
      }),
      [['codex-child-raw', true], ['codex-thread-1', true]],
    );
    assert.deepEqual(
      finalCalls.filter((call) => call.method === 'thread/unsubscribe').map((call) => (call as { params?: Record<string, unknown> }).params?.['threadId']),
      ['codex-child-raw'],
    );

    const fourthCtx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'fresh session after rotate',
        userId: 'U1',
      }),
      config,
    );
    await defaultAgentRegistryService.serviceFor('anima').rotateSession();
    assert.equal((await runtime.run(await runtimeInput(runtime, fourthCtx, await loadState()))).text, 'handled fresh');
    const postRotateState = await loadState();
    assert.deepEqual(await providerSessionStartedPayload(fourthCtx.item.id), { kind: 'codex-cli', resumed: false });
    assert.ok(postRotateState.sessions.anima?.archived?.some((session) => session.kind === 'codex-cli' && session.id === 'codex-thread-1'));
    const postRotateCalls = (await readFile(callsPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { method?: string });
    assert.equal(postRotateCalls.filter((call) => call.method === 'initialize').length, 3);
    assert.equal(postRotateCalls.filter((call) => call.method === 'thread/start').length, 2);
    assert.deepEqual(
      postRotateCalls.filter((call) => call.method === 'thread/resume').map((call) => (call as { params?: Record<string, unknown> }).params?.['threadId']),
      ['codex-child-raw', 'codex-thread-1'],
    );
    const usage = await agentTokenUsageServiceForAgent('anima').summary({
      agentName: 'Anima',
      from: '2000-01-01',
      through: '2100-01-01',
      timezone: 'UTC',
    });
    assert.equal(usage.totalTokens, 4975);
    assert.equal(usage.inputTokens, 1800);
    assert.equal(usage.cacheReadInputTokens, 3100);
    assert.equal(usage.outputTokens, 75);
    assert.equal(usage.reportedRuns, 1);
    assert.equal(usage.unknownRuns, 2);
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('codex-cli gives a resumed thread the instructions it was not started with, once', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-codex-instructions-'));
  try {
    await withAnimaHome(stateDir, async () => {
      const callsPath = join(stateDir, 'calls.jsonl');
      const fakeCodex = join(stateDir, 'codex');
      await writeFile(fakeCodex, [
        `#!${process.execPath}`,
        "const { appendFileSync } = require('node:fs');",
        "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
        "require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {",
        '  const msg = JSON.parse(line);',
        "  appendFileSync(process.env.CALLS_PATH, line + '\\n');",
        "  if (msg.method === 'initialize') send({ id: msg.id, result: { userAgent: 'fake-codex/0.180.0' } });",
        "  if (msg.method === 'thread/start' || msg.method === 'thread/resume') send({ id: msg.id, result: { thread: { id: 'role-thread' } } });",
        "  if (msg.method === 'thread/inject_items') {",
        "    send(process.env.REFUSE ? { id: msg.id, error: { code: -32600, message: 'unknown method' } } : { id: msg.id, result: {} });",
        '  }',
        "  if (msg.method !== 'turn/start') return;",
        "  send({ id: msg.id, result: { turn: { id: 'turn-1', status: 'inProgress' } } });",
        "  send({ method: 'item/agentMessage/delta', params: { threadId: 'role-thread', turnId: 'turn-1', itemId: 'm1', delta: 'done' } });",
        "  send({ method: 'turn/completed', params: { threadId: 'role-thread', turn: { id: 'turn-1', status: 'completed', error: null } } });",
        '});',
        '',
      ].join('\n'), 'utf8');
      await chmod(fakeCodex, 0o755);
      const ctx = await ingestEvent(makeSlackEvent({
        channelId: 'D-role', teamId: 'T-role', text: 'who are you?', userId: 'U-role',
      }), { agentId: 'anima', stateDir });

      /** Runs turns in a new Codex process; returns the calls it made before and between them. */
      const turns = async (role: string, options: { count?: number; refuse?: boolean } = {}) => {
        const runtime = createAgentRuntime({
          env: runtimeTestEnv(stateDir, { CALLS_PATH: callsPath, ...(options.refuse ? { REFUSE: '1' } : {}) }),
          kind: 'codex-cli',
        }, { command: fakeCodex });
        await writeFile(callsPath, '', 'utf8');
        try {
          for (let turn = 0; turn < (options.count ?? 1); turn += 1) {
            const input = await new AgentRuntimeBridge(runtime).runInput({
              context: ctx,
              profile: { displayName: 'Anima', role, transports: { feishu: false, slack: true } },
              session: (await loadState()).sessions.anima,
            });
            assert.equal((await withTimeout(runtime.run(input), 5_000)).text, 'done');
          }
        } finally {
          await runtime.close?.();
        }
        return (await readFile(callsPath, 'utf8')).trim().split('\n')
          .map((line) => JSON.parse(line) as { method: string; params?: { items?: unknown; threadId?: string } })
          .filter((call) => call.method.startsWith('thread/') && !call.method.startsWith('thread/background') || call.method === 'turn/start');
      };
      const methods = (calls: Array<{ method: string }>) => calls.map((call) => call.method);
      const instructions = (role: string) => buildAnimaRuntimeProfile({ displayName: 'Anima', role, transports: { feishu: false, slack: true } });

      assert.deepEqual(methods(await turns('Reviews releases.')), ['thread/start', 'turn/start']);
      assert.deepEqual(methods(await turns('Reviews releases.')), ['thread/resume', 'turn/start']);

      // A Codex that can't take them still does the work, and is asked again next time.
      assert.deepEqual(
        methods(await turns('Plans the launch.', { refuse: true })),
        ['thread/resume', 'thread/inject_items', 'turn/start'],
      );
      const changed = await turns('Plans the launch.', { count: 2 });
      assert.deepEqual(methods(changed), ['thread/resume', 'thread/inject_items', 'turn/start', 'turn/start']);
      assert.ok(instructions('Plans the launch.').includes('Plans the launch.'));
      assert.deepEqual(changed[1]?.params, {
        items: [{
          content: [{
            text: `These are your current instructions. They replace the ones given earlier in this conversation.\n\n${instructions('Plans the launch.')}`,
            type: 'input_text',
          }],
          role: 'developer',
          type: 'message',
        }],
        threadId: 'role-thread',
      });
      assert.deepEqual(methods(await turns('Plans the launch.')), ['thread/resume', 'turn/start']);

      // A session saved before Anima kept the hash gets them once.
      await runtimeSessionServiceForAgent('anima').persistProviderSession('codex-cli', {
        id: 'role-thread',
        updatedAt: '2026-07-11T19:22:00.000Z',
      });
      assert.deepEqual(methods(await turns('Plans the launch.')), ['thread/resume', 'thread/inject_items', 'turn/start']);
      assert.deepEqual(methods(await turns('Plans the launch.')), ['thread/resume', 'turn/start']);
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('codex-cli exposes running thread terminals as background work until they exit', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const backgroundReleasePath = join(stateDir, 'release-codex-background');
      const turnReleasePath = join(stateDir, 'release-codex-turn');
      const callsPath = join(stateDir, 'codex-background-calls.jsonl');
      const fakeCodex = join(stateDir, 'codex');
      await writeFile(
        fakeCodex,
        [
          '#!/usr/bin/env node',
          "import { appendFileSync, existsSync } from 'node:fs';",
          "import readline from 'node:readline';",
          "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
          'let turnCompleted = false;',
          "const turnRelease = setInterval(() => {",
          '  if (turnCompleted || !existsSync(process.env.TURN_RELEASE_PATH)) return;',
          '  turnCompleted = true;',
          "  send({ method: 'item/agentMessage/delta', params: { threadId: 'codex-background-thread', turnId: 'codex-background-turn', itemId: 'message-1', delta: 'background launched' } });",
          "  send({ method: 'turn/completed', params: { threadId: 'codex-background-thread', turn: { id: 'codex-background-turn', status: 'completed', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: 2, durationMs: 1000 } } });",
          '  clearInterval(turnRelease);',
          '}, 5);',
          "readline.createInterface({ input: process.stdin }).on('line', (line) => {",
          '  const msg = JSON.parse(line);',
          // Check the release before recording the call. The test releases only
          // after it sees enough calls, so none of those calls may see the release.
          '  const released = existsSync(process.env.BACKGROUND_RELEASE_PATH);',
          "  appendFileSync(process.env.CALLS_PATH, JSON.stringify(msg) + '\\n');",
          "  if (msg.method === 'initialize') {",
          "    send({ id: msg.id, result: { userAgent: 'fake-codex/0.153.0' } });",
          '    return;',
          '  }',
          "  if (msg.method === 'initialized') return;",
          "  if (msg.method === 'thread/start') {",
          "    send({ id: msg.id, result: { thread: { id: 'codex-background-thread', cwd: process.cwd(), cliVersion: 'test' } } });",
          '    return;',
          '  }',
          "  if (msg.method === 'turn/start') {",
          "    send({ id: msg.id, result: { turn: { id: 'codex-background-turn', status: 'inProgress', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: null, durationMs: null } } });",
          "    send({ method: 'item/started', params: { threadId: 'codex-background-thread', turnId: 'codex-background-turn', item: { id: 'command-1', type: 'commandExecution', command: 'long-running-test' } } });",
          "    send({ method: 'item/completed', params: { threadId: 'codex-background-thread', turnId: 'codex-background-turn', item: { id: 'command-1', type: 'commandExecution', command: 'long-running-test', exitCode: null, aggregatedOutput: 'Script running with process ID 42' } } });",
          '    return;',
          '  }',
          "  if (msg.method === 'thread/backgroundTerminals/list') {",
          "    const processId = msg.params.cursor === 'page-2' ? '43' : '42';",
          '    const data = released',
          '      ? []',
          "      : [{ itemId: 'command-1', processId, command: 'long-running-test', cwd: process.cwd(), osPid: null, cpuPercent: null, rssKb: null }];",
          "    const nextCursor = !released && !msg.params.cursor ? 'page-2' : null;",
          '    setTimeout(() => send({ id: msg.id, result: { data, nextCursor } }), 100);',
          '  }',
          '});',
          '',
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeCodex, 0o755);

      const ctx = await ingestEvent(
        makeSlackEvent({
          channelId: 'D-codex-background',
          teamId: 'T-demo',
          text: 'Launch a long-running background command.',
          userId: 'U1',
        }),
        { agentId: 'anima', stateDir },
      );
      runtime = createAgentRuntime(
        {
          env: runtimeTestEnv(stateDir, {
            BACKGROUND_RELEASE_PATH: backgroundReleasePath,
            CALLS_PATH: callsPath,
            TURN_RELEASE_PATH: turnReleasePath,
          }),
          kind: 'codex-cli',
          providerChildIdleTimeoutMs: 50,
        },
        { command: fakeCodex },
      );
      const backgroundTerminalCallCount = async () => (
        (await readFile(callsPath, 'utf8')).trim().split('\n')
          .map((line) => JSON.parse(line) as { method?: string })
          .filter((call) => call.method === 'thread/backgroundTerminals/list')
          .length
      );

      const input = await runtimeInput(runtime, ctx, await loadState());
      let activitySignals = 0;
      input.onActivity = () => {
        activitySignals += 1;
      };
      const runPromise = runtime.run(input);
      await waitFor(
        async () => (await readFile(callsPath, 'utf8')).includes('thread/backgroundTerminals/list'),
        { description: 'Codex background-terminal query' },
      );
      assert.equal(runtime.health?.().providerWork, undefined);
      assert.equal(runtime.isProviderQuiescent?.(), false);
      await waitFor(
        () => runtime?.health?.().providerWork?.backgroundTaskCount === 2,
        { description: 'Codex foreground background-terminal count' },
      );
      const terminals = (work: ProviderWorkSnapshot | undefined) => ({
        ...work,
        backgroundTasks: work?.backgroundTasks?.map(({ startedAt, ...task }) => {
          assert.match(startedAt ?? '', /^\d{4}-\d{2}-\d{2}T/);
          return task;
        }),
      });
      const listedTerminals = ['42', '43'].map((id) => ({
        description: 'long-running-test',
        id,
        kind: 'shell',
        status: 'running',
        itemId: input.itemId,
        toolCallId: 'command-1',
      }));
      const foregroundStartedAt = runtime.health?.().providerWork?.backgroundTasks?.[0]?.startedAt;
      assert.deepEqual(terminals(runtime.health?.().providerWork), {
        backgroundTaskCount: 2,
        backgroundTasks: listedTerminals,
        state: 'working',
      });
      assert.equal(runtime.isProviderQuiescent?.(), false);
      const activitySignalsBeforePoll = activitySignals;
      await waitFor(
        async () => (await backgroundTerminalCallCount()) >= 4,
        { description: 'Codex background-terminal status poll', timeoutMs: 4_000 },
      );
      assert.equal(activitySignals, activitySignalsBeforePoll);

      await waitFor(
        async () => (await backgroundTerminalCallCount()) >= 5,
        { description: 'overlapping Codex background-terminal status poll', timeoutMs: 4_000 },
      );
      await writeFile(turnReleasePath, '1', 'utf8');
      assert.equal((await withTimeout(runPromise, 5_000)).text, 'background launched');
      await waitFor(
        async () => (await backgroundTerminalCallCount()) >= 7,
        { description: 'coalesced Codex background-terminal refresh' },
      );
      assert.deepEqual(terminals(runtime.health?.().providerWork), {
        backgroundTaskCount: 2,
        backgroundTasks: listedTerminals,
        state: 'background',
      });
      assert.equal(
        runtime.health?.().providerWork?.backgroundTasks?.[0]?.startedAt,
        foregroundStartedAt,
        'a terminal keeps the time Anima first saw it',
      );
      assert.equal(runtime.isProviderQuiescent?.(), false);
      assert.ok(runtime.health?.().child?.alive);

      await writeFile(backgroundReleasePath, '1', 'utf8');
      await waitFor(
        () => runtime?.health?.().providerWork === undefined,
        { description: 'Codex background-terminal status clear', timeoutMs: 4_000 },
      );
      assert.equal(runtime.isProviderQuiescent?.(), true);
      await waitFor(
        () => runtime?.health?.().child === undefined,
        { description: 'Codex provider child idle reset after background completion', timeoutMs: 1_000 },
      );
      assert.ok((await backgroundTerminalCallCount()) >= 8);
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('codex-cli resets app-server when follow-up steer sees a different active turn', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const callsPath = join(stateDir, 'codex-steer-mismatch-calls.jsonl');
      const fakeCodex = join(stateDir, 'codex');
      await writeFile(
        fakeCodex,
        [
          '#!/usr/bin/env node',
          "import { appendFileSync } from 'node:fs';",
          "import readline from 'node:readline';",
          "const rl = readline.createInterface({ input: process.stdin });",
          "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
          "rl.on('line', (line) => {",
          "  const msg = JSON.parse(line);",
          "  appendFileSync(process.env.CALLS_PATH, JSON.stringify(msg) + '\\n');",
          "  if (msg.method === 'initialize') {",
          "    send({ id: msg.id, result: { userAgent: 'fake-codex' } });",
          "    return;",
          "  }",
          "  if (msg.method === 'initialized') return;",
          "  if (msg.method === 'thread/inject_items') return send({ id: msg.id, result: {} });",
          "  if (msg.method === 'thread/resume') {",
          "    if (msg.params.threadId !== 'codex-thread-mismatch') process.exit(45);",
          "    send({ id: msg.id, result: { thread: { id: 'codex-thread-mismatch', cwd: process.cwd(), cliVersion: 'test' } } });",
          "    return;",
          "  }",
          "  if (msg.method === 'turn/start') {",
          "    send({ id: msg.id, result: { turn: { id: 'turn-old', status: 'inProgress', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: null, durationMs: null } } });",
          "    return;",
          "  }",
          "  if (msg.method === 'turn/steer') {",
          "    send({ id: msg.id, error: { code: -32600, message: 'expected active turn id `turn-old` but found `turn-new`' } });",
          "  }",
          "});",
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeCodex, 0o755);

      const firstCtx = await ingestEvent(
        makeSlackEvent({
          channelId: 'D-codex-mismatch',
          teamId: 'T-demo',
          text: 'first message',
          userId: 'U1',
        }),
        { agentId: 'anima', stateDir },
      );
      const secondCtx = await ingestEvent(
        makeSlackEvent({
          channelId: 'D-codex-mismatch',
          teamId: 'T-demo',
          text: 'second message',
          userId: 'U1',
        }),
        { agentId: 'anima', stateDir },
      );
      await runtimeSessionServiceForAgent('anima').persistProviderSession('codex-cli', {
        id: 'codex-thread-mismatch',
        updatedAt: '2026-07-11T19:22:00.000Z',
      });

      runtime = createAgentRuntime({
        env: runtimeTestEnv(stateDir, { CALLS_PATH: callsPath }),
        kind: 'codex-cli',
      });
      const runPromise = runtime.run(await runtimeInput(runtime, firstCtx, await loadState()));
      await waitFor(async () => (await readFile(callsPath, 'utf8')).includes('"method":"turn/start"'));
      await assert.rejects(
        runtime.appendToActiveRun(await runtimeFollowupInput(runtime, firstCtx, secondCtx, await loadState())),
        /expected active turn id `turn-old` but found `turn-new`/,
      );
      await assert.rejects(withTimeout(runPromise, 5_000), (error: unknown) => {
        assert.ok(isProviderSessionCorruptionError(error));
        assert.equal(error.providerSessionId, 'codex-thread-mismatch');
        assert.equal(error.reason, 'turn_desync');
        return true;
      });
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('codex-cli detects a missing tool output from resumed-session stderr across chunks', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const fakeCodex = join(stateDir, 'codex');
      await writeFile(
        fakeCodex,
        [
          '#!/usr/bin/env node',
          "import readline from 'node:readline';",
          "const rl = readline.createInterface({ input: process.stdin });",
          "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
          "rl.on('line', (line) => {",
          "  const msg = JSON.parse(line);",
          "  if (msg.method === 'initialize') {",
          "    send({ id: msg.id, result: { userAgent: 'fake-codex' } });",
          "    return;",
          "  }",
          "  if (msg.method === 'initialized') return;",
          "  if (msg.method === 'thread/inject_items') return send({ id: msg.id, result: {} });",
          "  if (msg.method === 'thread/resume') {",
          "    if (msg.params.threadId !== 'codex-thread-corrupt') process.exit(45);",
          "    send({ id: msg.id, result: { thread: { id: 'codex-thread-corrupt', cwd: process.cwd(), cliVersion: 'test' } } });",
          "    return;",
          "  }",
          "  if (msg.method === 'turn/start') {",
          "    send({ id: msg.id, result: { turn: { id: 'turn-corrupt', status: 'inProgress', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: null, durationMs: null } } });",
          "    process.stderr.write('Custom tool call output is miss');",
          "    setTimeout(() => process.stderr.write('ing for call id: call_Q5BzZiqgNTO59QB9xAVmX0Gc\\n'), 10);",
          "  }",
          "});",
          '',
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeCodex, 0o755);

      const ctx = await ingestEvent(
        makeSlackEvent({
          channelId: 'D-codex-corrupt',
          teamId: 'T-demo',
          text: 'resume corrupt session',
          userId: 'U1',
        }),
        { agentId: 'anima', stateDir },
      );
      await runtimeSessionServiceForAgent('anima').persistProviderSession('codex-cli', {
        id: 'codex-thread-corrupt',
        updatedAt: '2026-07-11T19:22:00.000Z',
      });
      runtime = createAgentRuntime({
        env: runtimeTestEnv(stateDir),
        kind: 'codex-cli',
      });

      await assert.rejects(
        withTimeout(runtime.run(await runtimeInput(runtime, ctx, await loadState())), 5_000),
        (error: unknown) => {
          assert.ok(isProviderSessionCorruptionError(error));
          assert.equal(error.providerSessionId, 'codex-thread-corrupt');
          assert.equal(error.reason, 'missing_tool_output');
          return true;
        },
      );
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

type CodexUsageOrder =
  | 'after-resume'
  | 'after-turn-start'
  | 'child-between-runs'
  | 'fresh-usage-before-response'
  | 'none'
  | 'replay-after-usage'
  | 'replay-before-response'
  | 'replay-then-usage-before-response'
  | 'turn-ends-before-response'
  | 'usage-before-response';

/** Runs one Codex item against a fake CLI that writes its frames in the given order; the thread stood at 110 tokens. */
async function ledgerAfterCodexRun(order: CodexUsageOrder): Promise<{
  ledgerTotal: number;
  statsTotal: unknown;
}> {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  let runtime: AgentRuntime | undefined;
  try {
    return await withAnimaHome(stateDir, async () => {
      const fakeCodex = join(stateDir, 'codex');
      await writeFile(
        fakeCodex,
        [
          '#!/usr/bin/env node',
          "import readline from 'node:readline';",
          "const rl = readline.createInterface({ input: process.stdin });",
          "const line = (message) => JSON.stringify(message) + '\\n';",
          "const usage = (turnId, last, total) => ({ method: 'thread/tokenUsage/updated', params: { threadId: 'codex-thread-resumed', turnId, tokenUsage: { last, total, modelContextWindow: 200000 } } });",
          "const earlier = { inputTokens: 100, cachedInputTokens: 0, outputTokens: 10, reasoningOutputTokens: 0, totalTokens: 110 };",
          "const order = process.env.REPLAY;",
          "const thread = { id: 'codex-thread-resumed', cwd: process.cwd(), cliVersion: 'test' };",
          "const replay = line(usage('turn-earlier', earlier, earlier));",
          "rl.on('line', (raw) => {",
          "  const msg = JSON.parse(raw);",
          "  if (msg.method === 'initialize') {",
          "    process.stdout.write(line({ id: msg.id, result: { userAgent: 'fake-codex' } }));",
          "    return;",
          "  }",
          "  if (msg.method === 'initialized') return;",
          "  if (msg.method === 'thread/inject_items') return process.stdout.write(line({ id: msg.id, result: {} }));",
          "  if (msg.method === 'thread/start') {",
          "    process.stdout.write(line({ id: msg.id, result: { thread } }));",
          "    return;",
          "  }",
          "  if (msg.method === 'thread/resume') {",
          "    // Codex replays the earlier turn's usage right after the resume response: here in the same write.",
          "    const response = line({ id: msg.id, result: { thread } });",
          "    const child = { method: 'thread/tokenUsage/updated', params: { threadId: 'codex-thread-child', turnId: 'turn-child', tokenUsage: { last: earlier, total: earlier } } };",
          "    process.stdout.write(response",
          "      + (order === 'after-resume' || order === 'replay-then-usage-before-response' ? replay : '')",
          "      // A subagent left running by the earlier item reports before this item's turn starts.",
          "      + (order === 'child-between-runs' ? line(child) : ''));",
          "    return;",
          "  }",
          "  if (msg.method === 'turn/start') {",
          "    const response = line({ id: msg.id, result: { turn: { id: 'turn-new', status: 'inProgress', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: null, durationMs: null } } });",
          "    const request = { inputTokens: 200, cachedInputTokens: 100, outputTokens: 20, reasoningOutputTokens: 0, totalTokens: 220 };",
          "    const after = { inputTokens: 300, cachedInputTokens: 100, outputTokens: 30, reasoningOutputTokens: 0, totalTokens: 330 };",
          "    // With no replay, also leave the turn id off: an update that names no turn is taken as the running turn's.",
          "    const first = line(usage(order === 'none' ? undefined : 'turn-new', request, after));",
          "    const second = line(usage('turn-new', earlier, { inputTokens: 400, cachedInputTokens: 100, outputTokens: 40, reasoningOutputTokens: 0, totalTokens: 440 }));",
          "    // Codex starts the turn before it answers turn/start, so the turn's first update can come first.",
          "    const frames = {",
          "      'after-turn-start': response + replay + first,",
          "      'fresh-usage-before-response': line(usage('turn-new', earlier, earlier)) + response,",
          "      'replay-after-usage': response + first + replay,",
          "      'replay-before-response': replay + response + first,",
          "      'replay-then-usage-before-response': first + response,",
          "      'usage-before-response': first + response + second,",
          "    }[order] ?? response + first;",
          "    const end = line({ method: 'item/agentMessage/delta', params: { threadId: 'codex-thread-resumed', turnId: 'turn-new', itemId: 'item-1', delta: 'done' } })",
          "      + line({ method: 'turn/completed', params: { threadId: 'codex-thread-resumed', turn: { id: 'turn-new', status: 'completed', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: 2, durationMs: 1000 } } });",
          "    process.stdout.write(order === 'turn-ends-before-response' ? first + end + response : frames + end);",
          "  }",
          "});",
          '',
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeCodex, 0o755);

      const ctx = await ingestEvent(
        makeSlackEvent({
          channelId: 'D-codex-resumed',
          teamId: 'T-demo',
          text: 'continue after a restart',
          userId: 'U1',
        }),
        { agentId: 'anima', stateDir },
      );
      if (order !== 'fresh-usage-before-response') {
        await runtimeSessionServiceForAgent('anima').persistProviderSession('codex-cli', {
          id: 'codex-thread-resumed',
          updatedAt: '2026-07-11T19:22:00.000Z',
        });
      }
      runtime = createAgentRuntime({
        env: runtimeTestEnv(stateDir, { REPLAY: order }),
        kind: 'codex-cli',
      });
      await withTimeout(runtime.run(await runtimeInput(runtime, ctx, await loadState())), 5_000);

      const stats = allActivities(await loadState()).find((activity) =>
        activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'codex.session.stats');
      const usage = await agentTokenUsageServiceForAgent('anima').summary({
        agentName: 'Anima',
        from: '2000-01-01',
        through: '2100-01-01',
        timezone: 'UTC',
      });
      return { ledgerTotal: usage.totalTokens, statsTotal: stats?.payload?.['totalTokens'] };
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
}

test('codex-cli does not charge a resumed run for the usage Codex replays on resume', async () => {
  // The thread stood at 110 tokens; this run's one request used 220.
  assert.deepEqual(await ledgerAfterCodexRun('after-resume'), { ledgerTotal: 220, statsTotal: 220 });
  // The replay names the earlier turn, so it is still told apart if it lands after the new turn has started,
  assert.deepEqual(await ledgerAfterCodexRun('after-turn-start'), { ledgerTotal: 220, statsTotal: 220 });
  // before turn/start has answered,
  assert.deepEqual(await ledgerAfterCodexRun('replay-before-response'), { ledgerTotal: 220, statsTotal: 220 });
  // or after the new turn's first request, whose newer total it must not replace.
  assert.deepEqual(await ledgerAfterCodexRun('replay-after-usage'), { ledgerTotal: 220, statsTotal: 220 });
  // A Codex that replays nothing: the first update is this run's own request.
  assert.deepEqual(await ledgerAfterCodexRun('none'), { ledgerTotal: 220, statsTotal: 220 });
});

test('codex-cli charges a request whose usage arrives before turn/start answers', async () => {
  // A fresh thread's only request.
  assert.deepEqual(await ledgerAfterCodexRun('fresh-usage-before-response'), { ledgerTotal: 110, statsTotal: 110 });
  // A resumed thread with no replay: the early 220 and a later 110.
  assert.deepEqual(await ledgerAfterCodexRun('usage-before-response'), { ledgerTotal: 330, statsTotal: 330 });
  // After a replay, the early update is still the run's and the replay still is not.
  assert.deepEqual(await ledgerAfterCodexRun('replay-then-usage-before-response'), { ledgerTotal: 220, statsTotal: 220 });
  // The whole turn, its end included, ahead of the answer.
  assert.deepEqual(await ledgerAfterCodexRun('turn-ends-before-response'), { ledgerTotal: 220, statsTotal: 220 });
});

test('codex-cli charges subagent usage that arrives before the next turn starts', async () => {
  // Only the resumed thread is replayed: a subagent's 110 is real use, added to this run's 220.
  assert.deepEqual(await ledgerAfterCodexRun('child-between-runs'), { ledgerTotal: 330, statsTotal: 330 });
});

async function runCodexTurnThatFails(input: {
  errorMessage: string;
  /** Notifications the turn sends before it fails, as `[method, item]`. */
  before?: Array<[string, Record<string, unknown>]>;
  resumed: boolean;
}): Promise<unknown> {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  let runtime: AgentRuntime | undefined;
  try {
    return await withAnimaHome(stateDir, async () => {
      const fakeCodex = join(stateDir, 'codex');
      await writeFile(
        fakeCodex,
        [
          '#!/usr/bin/env node',
          "import readline from 'node:readline';",
          "const rl = readline.createInterface({ input: process.stdin });",
          "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
          "rl.on('line', (line) => {",
          "  const msg = JSON.parse(line);",
          "  if (msg.method === 'initialize') {",
          "    send({ id: msg.id, result: { userAgent: 'fake-codex' } });",
          "    return;",
          "  }",
          "  if (msg.method === 'initialized') return;",
          "  if (msg.method === 'thread/inject_items') return send({ id: msg.id, result: {} });",
          "  if (msg.method === 'thread/resume' || msg.method === 'thread/start') {",
          "    send({ id: msg.id, result: { thread: { id: 'codex-thread-large', cwd: process.cwd(), cliVersion: 'test' } } });",
          "    return;",
          "  }",
          "  if (msg.method === 'turn/start') {",
          "    send({ id: msg.id, result: { turn: { id: 'turn-large', status: 'inProgress', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: null, durationMs: null } } });",
          "    for (const [method, item] of JSON.parse(process.env.TURN_BEFORE)) send({ method, params: { threadId: 'codex-thread-large', turnId: 'turn-large', item } });",
          "    send({ method: 'turn/completed', params: { threadId: 'codex-thread-large', turn: { id: 'turn-large', status: 'failed', items: [], itemsView: 'full', error: { message: process.env.TURN_ERROR }, startedAt: 1, completedAt: 2, durationMs: 1000 } } });",
          "  }",
          "});",
          '',
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeCodex, 0o755);

      const ctx = await ingestEvent(
        makeSlackEvent({
          channelId: 'D-codex-large',
          teamId: 'T-demo',
          text: 'continue the long session',
          userId: 'U1',
        }),
        { agentId: 'anima', stateDir },
      );
      if (input.resumed) {
        await runtimeSessionServiceForAgent('anima').persistProviderSession('codex-cli', {
          id: 'codex-thread-large',
          updatedAt: '2026-07-11T19:22:00.000Z',
        });
      }
      runtime = createAgentRuntime({
        env: runtimeTestEnv(stateDir, { TURN_BEFORE: JSON.stringify(input.before ?? []), TURN_ERROR: input.errorMessage }),
        kind: 'codex-cli',
      });
      return await withTimeout(runtime.run(await runtimeInput(runtime, ctx, await loadState())), 5_000)
        .then(() => undefined, (error: unknown) => error);
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
}

const REQUEST_TOO_LARGE =
  'unexpected status 413 Payload Too Large: Request body too large, limit is 32MB, url: https://proxy.example/v1/responses, request id: req-1';

test('codex-cli reports a resumed session whose request the endpoint refuses as too large', async () => {
  const error = await runCodexTurnThatFails({
    // What a turn shows before its first request is answered: the delivered message, nothing run.
    before: [
      ['item/started', { id: 'user-1', type: 'userMessage' }],
      ['item/completed', { id: 'user-1', type: 'userMessage' }],
      ['rawResponseItem/completed', { role: 'user', type: 'message' }],
    ],
    errorMessage: REQUEST_TOO_LARGE,
    resumed: true,
  });
  assert.ok(isProviderSessionCorruptionError(error));
  assert.equal(error.providerSessionId, 'codex-thread-large');
  assert.equal(error.reason, 'request_too_large');
});

test('codex-cli does not offer a fresh session once the refused turn has run a tool', async () => {
  // A fresh session would not know the tool already ran and would run it again.
  for (const before of [
    [['item/started', { command: 'touch marker', id: 'cmd-1', type: 'commandExecution' }]],
    [['item/completed', { command: 'touch marker', exitCode: 0, id: 'cmd-1', type: 'commandExecution' }]],
    [['rawResponseItem/completed', { arguments: '{}', call_id: 'call-1', name: 'exec_command', type: 'function_call' }]],
    // An item this adapter does not know is not assumed harmless.
    [['item/started', { id: 'new-1', type: 'somethingNew' }]],
  ] satisfies Array<Array<[string, Record<string, unknown>]>>) {
    const error = await runCodexTurnThatFails({ before, errorMessage: REQUEST_TOO_LARGE, resumed: true });
    assert.ok(error instanceof Error, JSON.stringify(before));
    assert.equal(isProviderSessionCorruptionError(error), false, JSON.stringify(before));
    assert.match(error.message, /413 Payload Too Large/);
  }
});

test('codex-cli leaves other failed turns, and a fresh session that is too large, to the ordinary failure path', async () => {
  // A fresh session has no stored history to archive.
  const fresh = await runCodexTurnThatFails({ errorMessage: REQUEST_TOO_LARGE, resumed: false });
  assert.ok(fresh instanceof Error);
  assert.equal(isProviderSessionCorruptionError(fresh), false);
  assert.match(fresh.message, /413 Payload Too Large/);

  // Only the endpoint's own 413 counts: not another status, and not a 413 quoted inside one.
  for (const errorMessage of [
    'unexpected status 400 Bad Request: tool output said unexpected status 413 Payload Too Large',
    'unexpected status 500 Internal Server Error: upstream failed',
    'unexpected status 4130 Unknown: not the size limit',
  ]) {
    const other = await runCodexTurnThatFails({ errorMessage, resumed: true });
    assert.ok(other instanceof Error, errorMessage);
    assert.equal(isProviderSessionCorruptionError(other), false, errorMessage);
  }
});

/**
 * Delivers items to a real worker and Codex adapter over a fake CLI whose endpoint
 * refuses requests as too large. The fake's "tool" appends a line to a file, so
 * the line count is how many times the work was really done.
 */
async function deliverToOversizeCodexSession(
  scenario: 'accepted-then-refused' | 'refused' | 'refused-once' | 'tool-then-hang' | 'tool-then-refused',
  items = 1,
  /** With `tool-then-hang`: how the run that hangs after its tool ends, before another worker takes the item. */
  cutShort?: 'worker-died' | 'worker-died-as-log-rotates' | 'worker-restarted',
): Promise<{
  archived: Array<string | undefined>;
  current: string | undefined;
  failed: number;
  resumes: number;
  rotations: unknown[];
  toolRuns: number;
}> {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-codex-oversize-'));
  let worker: AgentRuntimeWorker | undefined;
  let logRotation: ReturnType<typeof rotateActivityLogInsideNextNewestFirstRead> | undefined;
  try {
    return await withAnimaHome(stateDir, async () => {
      const fakeCodex = join(stateDir, 'codex');
      await writeFile(
        fakeCodex,
        [
          '#!/usr/bin/env node',
          "import { appendFileSync, existsSync, readFileSync } from 'node:fs';",
          "import readline from 'node:readline';",
          "const rl = readline.createInterface({ input: process.stdin });",
          "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
          "const lines = (name) => existsSync(process.env.FAKE_DIR + '/' + name) ? readFileSync(process.env.FAKE_DIR + '/' + name, 'utf8').trim().split('\\n').length : 0;",
          "const note = (name) => appendFileSync(process.env.FAKE_DIR + '/' + name, 'x\\n');",
          "let thread = '';",
          "let turns = 0;",
          "rl.on('line', (line) => {",
          "  const msg = JSON.parse(line);",
          "  if (msg.method === 'initialize') {",
          "    send({ id: msg.id, result: { userAgent: 'fake-codex' } });",
          "    return;",
          "  }",
          "  if (msg.method === 'initialized') return;",
          "  if (msg.method === 'thread/inject_items') return send({ id: msg.id, result: {} });",
          "  if (msg.method === 'thread/resume' || msg.method === 'thread/start') {",
          "    if (msg.method === 'thread/resume') note('resumes');",
          "    thread = msg.method === 'thread/resume' ? msg.params.threadId : 'codex-thread-fresh';",
          "    send({ id: msg.id, result: { thread: { id: thread, cwd: process.cwd(), cliVersion: 'test' } } });",
          "    return;",
          "  }",
          "  if (msg.method !== 'turn/start') return;",
          "  const turnId = 'turn-' + process.pid + '-' + (turns += 1);",
          "  const turn = (status, error) => ({ id: turnId, status, items: [], itemsView: 'full', error, startedAt: 1, completedAt: status === 'inProgress' ? null : 2, durationMs: null });",
          "  const item = (method, item) => send({ method, params: { threadId: thread, turnId, item } });",
          "  const runTool = () => {",
          "    note('tool-runs');",
          "    item('item/started', { id: 'cmd-' + turnId, type: 'commandExecution', command: 'append a line' });",
          "    item('item/completed', { id: 'cmd-' + turnId, type: 'commandExecution', command: 'append a line', exitCode: 0, aggregatedOutput: 'ok' });",
          "  };",
          "  send({ id: msg.id, result: { turn: turn('inProgress', null) } });",
          "  item('item/started', { id: 'user-' + turnId, type: 'userMessage' });",
          "  item('item/completed', { id: 'user-' + turnId, type: 'userMessage' });",
          "  // Only the stored session's history is too large; a fresh one is small.",
          "  const large = thread === 'codex-thread-large';",
          "  const scenario = process.env.SCENARIO;",
          "  const earlier = lines('large-turns');",
          "  if (large) note('large-turns');",
          "  // The turn whose tool output takes the history past the limit; every later request is refused outright.",
          "  const growing = large && earlier === 0 && scenario !== 'refused' && scenario !== 'refused-once';",
          "  const refusedFirst = large && !growing && (scenario !== 'refused-once' || earlier === 0);",
          "  // What a fresh session is told is all it knows of the item.",
          "  if (!large) appendFileSync(process.env.FAKE_DIR + '/fresh-prompts', JSON.stringify(msg.params.input) + '\\n');",
          "  if (!refusedFirst) runTool();",
          "  if (growing && scenario === 'tool-then-hang') return;",
          "  if (refusedFirst || (growing && scenario === 'tool-then-refused')) {",
          "    send({ method: 'turn/completed', params: { threadId: thread, turn: turn('failed', { message: process.env.TURN_ERROR }) } });",
          "    return;",
          "  }",
          "  send({ method: 'item/agentMessage/delta', params: { threadId: thread, turnId, itemId: 'msg-' + turnId, delta: 'done' } });",
          "  send({ method: 'turn/completed', params: { threadId: thread, turn: turn('completed', null) } });",
          "});",
          '',
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeCodex, 0o755);

      const count = async (name: string) =>
        (await readFile(join(stateDir, name), 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
      const startWorker = (workerId: string) => new AgentRuntimeWorker({
        agentId: 'anima',
        agentRuntime: createAgentRuntime({
          env: runtimeTestEnv(stateDir, { FAKE_DIR: stateDir, SCENARIO: scenario, TURN_ERROR: REQUEST_TOO_LARGE }),
          kind: 'codex-cli',
        }),
        homePath: stateDir,
        pollIntervalMs: 10_000,
        providerRetry: { transientBackoffMs: [1, 1, 1] },
        queue: queueFor('anima'),
        stateDir,
        workerId,
        workerIsAlive: (other) => other === workerId,
      }, silentLogger);
      worker = startWorker('codex-oversize-worker');
      for (let index = 1; index <= items; index += 1) {
        const decision = await enqueueInbox(
          makeSlackEvent({
            channelId: 'D-codex-oversize',
            eventId: `evt-oversize-${index}`,
            teamId: 'T-demo',
            text: `append the line, item ${index}`,
            ts: `1770000020.00000${index}`,
            userId: 'U1',
          }),
          { agentId: 'anima', homePath: stateDir, stateDir },
        );
        if (index === 1) {
          await runtimeSessionServiceForAgent('anima').persistProviderSession('codex-cli', {
            id: 'codex-thread-large',
            updatedAt: '2026-07-11T19:22:00.000Z',
          });
        }
        if (cutShort) {
          // The run hangs after its tool. Take the queue as a dying worker would leave it: the item still running.
          const interrupted = worker.drainOnce();
          await waitFor(async () => (await count('tool-runs')) === 1);
          const queueFile = join(stateDir, 'agents', 'anima', 'wake-queue.json');
          const running = await readFile(queueFile);
          await worker.close({ abortReason: 'restart_drain', forceAfterMs: 1_000 });
          await withTimeout(interrupted, 10_000);
          assert.equal((await queueFor('anima').find(decision.ctx.item.id))?.handling.resumeReason, 'runtime_restart');
          if (cutShort !== 'worker-restarted') {
            await writeFile(queueFile, running);
            const left = await queueFor('anima').find(decision.ctx.item.id);
            assert.equal(left?.handling.status, 'running');
            assert.equal(left?.handling.resumeReason, undefined);
          }
          if (cutShort === 'worker-died-as-log-rotates') logRotation = rotateActivityLogInsideNextNewestFirstRead();
          worker = startWorker('codex-oversize-worker-next');
        }
        assert.equal(await withTimeout(worker.drainOnce(), 10_000), 1);
        assert.equal(await queueFor('anima').find(decision.ctx.item.id), undefined);
        if (logRotation) {
          // The log rotated once the takeover run had started and was looking for the earlier one:
          // both starts went into an archive that read had not listed.
          assert.equal((await readdir(join(stateDir, 'agents', 'anima', 'activity.archive'))).length, 1);
          assert.equal(logRotation.rotatedStarts(), 2);
        }
      }

      // A fresh session must be given the item itself, not only a note about what happened.
      for (const prompt of (await readFile(join(stateDir, 'fresh-prompts'), 'utf8').catch(() => '')).split('\n').filter(Boolean)) {
        assert.match(prompt, /append the line, item \d/);
      }
      const session = await runtimeSessionServiceForAgent('anima').upsertPrimarySession();
      const activities = allActivities(await loadState());
      return {
        archived: (session.archived ?? []).map((entry) => entry.id),
        current: session.current?.id,
        failed: activities.filter((activity) => activity.type === 'runtime.failed').length,
        resumes: await count('resumes'),
        rotations: activities.filter((activity) => activity.type === 'anima.session.rotate').map((activity) => activity.payload?.['reason']),
        toolRuns: await count('tool-runs'),
      };
    });
  } finally {
    logRotation?.restore();
    await worker?.close();
    await rm(stateDir, { force: true, recursive: true });
  }
}

/**
 * Rotates an activity log inside the next newest-first read of it that finds two starts: after the
 * read has listed the archives and before it reads the live file, so every row written so far is in
 * an archive that listing does not have.
 */
function rotateActivityLogInsideNextNewestFirstRead(): { restore: () => void; rotatedStarts: () => number } {
  type Log = JsonlAppendLog<Activity>;
  const hooked = JsonlAppendLog.prototype as unknown as {
    archiveDir(this: Log): string;
    archivePaths(this: Log): Promise<string[]>;
    readNewestUntil(this: Log, shouldStop: (record: Activity) => boolean): Promise<Activity[]>;
  };
  const { archivePaths, readNewestUntil } = hooked;
  const reads = new WeakSet<Log>();
  let rotatedStarts: number | undefined;
  hooked.readNewestUntil = function (shouldStop) {
    if (this.path.endsWith('activity.jsonl')) reads.add(this);
    return readNewestUntil.call(this, shouldStop);
  };
  hooked.archivePaths = async function () {
    const listed = await archivePaths.call(this);
    if (rotatedStarts === undefined && reads.has(this)) {
      const starts = (await readFile(this.path, 'utf8')).split('\n').filter((row) => row.includes('"runtime.started"')).length;
      // The takeover's prompt reads the log too, before that run has started.
      if (starts < 2) return listed;
      rotatedStarts = starts;
      const rotator = new JsonlAppendLog<Activity>(this.path, { archiveDir: hooked.archiveDir.call(this), maxBytes: 1 });
      await (rotator as unknown as { rotateIfNeeded(): Promise<void> }).rotateIfNeeded();
    }
    return listed;
  };
  return {
    restore: () => Object.assign(hooked, { archivePaths, readNewestUntil }),
    rotatedStarts: () => rotatedStarts ?? 0,
  };
}

test('codex-cli worker moves a session whose request is refused twice as too large to a fresh one', async () => {
  assert.deepEqual(await deliverToOversizeCodexSession('refused'), {
    archived: ['codex-thread-large'],
    current: 'codex-thread-fresh',
    failed: 0,
    // Asked twice on the stored session before giving it up.
    resumes: 2,
    rotations: ['request_too_large'],
    toolRuns: 1,
  });
});

test('codex-cli worker keeps a session that the endpoint refuses once and then accepts', async () => {
  assert.deepEqual(await deliverToOversizeCodexSession('refused-once', 2), {
    archived: [],
    // The second item still runs on the same session.
    current: 'codex-thread-large',
    failed: 0,
    resumes: 2,
    rotations: [],
    toolRuns: 2,
  });
});

test('codex-cli worker does not run a tool again when the refusal comes after the tool ran', async () => {
  assert.deepEqual(await deliverToOversizeCodexSession('tool-then-refused'), {
    archived: [],
    current: 'codex-thread-large',
    failed: 1,
    resumes: 1,
    rotations: [],
    toolRuns: 1,
  });
  // The next item is refused before it runs anything, so it can move to a fresh session.
  const next = await deliverToOversizeCodexSession('tool-then-refused', 2);
  assert.deepEqual(
    { archived: next.archived, current: next.current, failed: next.failed, rotations: next.rotations, toolRuns: next.toolRuns },
    { archived: ['codex-thread-large'], current: 'codex-thread-fresh', failed: 1, rotations: ['request_too_large'], toolRuns: 2 },
  );
});

test('codex-cli worker does not run a tool again when another worker takes over the item it was cut short on', async () => {
  // The first worker ran the tool and stopped mid-turn. The next one is refused before it runs anything,
  // but the item already acted, so it does not go to a fresh session. That holds when the activity log
  // rotates while the next worker is looking for the earlier run.
  for (const cutShort of ['worker-restarted', 'worker-died', 'worker-died-as-log-rotates'] as const) {
    const result = await deliverToOversizeCodexSession('tool-then-hang', 1, cutShort);
    assert.deepEqual(
      { archived: result.archived, current: result.current, failed: result.failed, rotations: result.rotations, toolRuns: result.toolRuns },
      { archived: [], current: 'codex-thread-large', failed: 1, rotations: [], toolRuns: 1 },
      cutShort,
    );
  }
});

test('codex-cli worker judges each turn on its own: a tool run by an earlier item does not hold back recovery', async () => {
  // The first item ran a tool and finished; the same live process then has the second refused outright.
  assert.deepEqual(await deliverToOversizeCodexSession('accepted-then-refused', 2), {
    archived: ['codex-thread-large'],
    current: 'codex-thread-fresh',
    failed: 0,
    resumes: 2,
    rotations: ['request_too_large'],
    toolRuns: 2,
  });
});

test('codex-cli does not classify missing-output text from a fresh session as stored transcript corruption', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const fakeCodex = join(stateDir, 'codex');
      await writeFile(
        fakeCodex,
        [
          '#!/usr/bin/env node',
          "import readline from 'node:readline';",
          "const rl = readline.createInterface({ input: process.stdin });",
          "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
          "rl.on('line', (line) => {",
          "  const msg = JSON.parse(line);",
          "  if (msg.method === 'initialize') {",
          "    send({ id: msg.id, result: { userAgent: 'fake-codex' } });",
          "    return;",
          "  }",
          "  if (msg.method === 'initialized') return;",
          "  if (msg.method === 'thread/start') {",
          "    send({ id: msg.id, result: { thread: { id: 'codex-thread-fresh', cwd: process.cwd(), cliVersion: 'test' } } });",
          "    return;",
          "  }",
          "  if (msg.method === 'turn/start') {",
          "    send({ id: msg.id, result: { turn: { id: 'turn-fresh', status: 'inProgress', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: null, durationMs: null } } });",
          "    process.stderr.write('Custom tool call output is missing for call id: call_log_only\\n');",
          "    setTimeout(() => {",
          "      send({ method: 'item/agentMessage/delta', params: { threadId: 'codex-thread-fresh', turnId: 'turn-fresh', itemId: 'item-fresh', delta: 'fresh handled' } });",
          "      send({ method: 'turn/completed', params: { threadId: 'codex-thread-fresh', turn: { id: 'turn-fresh', status: 'completed', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: 2, durationMs: 1000 } } });",
          "    }, 50);",
          "  }",
          "});",
          '',
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeCodex, 0o755);

      const ctx = await ingestEvent(
        makeSlackEvent({
          channelId: 'D-codex-fresh',
          teamId: 'T-demo',
          text: 'start fresh',
          userId: 'U1',
        }),
        { agentId: 'anima', stateDir },
      );
      runtime = createAgentRuntime({
        env: runtimeTestEnv(stateDir),
        kind: 'codex-cli',
      });

      assert.equal(
        (await withTimeout(runtime.run(await runtimeInput(runtime, ctx, await loadState())), 5_000)).text,
        'fresh handled',
      );
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('codex-cli records subagent delegation from session response items when app-server omits them', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const codexHome = join(stateDir, 'codex-home');
      const sessionDir = join(codexHome, 'sessions', '2026', '06', '03');
      const releaseTurnFile = join(stateDir, 'release-turn');
      await mkdir(sessionDir, { recursive: true });
      await writeFile(
        join(sessionDir, 'rollout-2026-06-03T07-13-00-codex-parent-session.jsonl'),
        [
          JSON.stringify({
            timestamp: '2026-06-03T07:12:59.815Z',
            type: 'turn_context',
            payload: { model: 'gpt-5.5', turn_id: 'turn-session-file' },
          }),
          JSON.stringify({
            timestamp: '2026-06-03T07:13:05.000Z',
            type: 'event_msg',
            payload: {
              action: { type: 'open_page', url: 'https://docs.slack.dev/reference/methods/search.query/' },
              call_id: 'ws_from_session',
              query: 'https://docs.slack.dev/reference/methods/search.query/',
              type: 'web_search_end',
            },
          }),
          JSON.stringify({
            timestamp: '2026-06-03T07:13:19.582Z',
            type: 'response_item',
            payload: {
              arguments: JSON.stringify({ agent_type: 'explorer', message: 'inspect a delegated task' }),
              call_id: 'call_from_session',
              name: 'spawn_agent',
              namespace: 'multi_agent_v1',
              type: 'function_call',
            },
          }),
          JSON.stringify({
            timestamp: '2026-06-03T07:13:19.695Z',
            type: 'response_item',
            payload: {
              call_id: 'call_from_session',
              output: JSON.stringify({ agent_id: 'codex-child-from-session', nickname: 'Gauss' }),
              type: 'function_call_output',
            },
          }),
          JSON.stringify({
            timestamp: '2026-06-03T07:13:48.070Z',
            type: 'event_msg',
            payload: { completed_at: 1780470828, turn_id: 'turn-session-file', type: 'task_complete' },
          }),
          '',
        ].join('\n'),
        'utf8',
      );

      const fakeCodex = join(stateDir, 'codex');
      await writeFile(
        fakeCodex,
        [
          '#!/usr/bin/env node',
          "import { existsSync } from 'node:fs';",
          "import readline from 'node:readline';",
          "const rl = readline.createInterface({ input: process.stdin });",
          "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
          "rl.on('line', (line) => {",
          "  const msg = JSON.parse(line);",
          "  if (msg.method === 'initialize') {",
          "    send({ id: msg.id, result: { userAgent: 'fake-codex' } });",
          "    return;",
          "  }",
          "  if (msg.method === 'initialized') return;",
          "  if (msg.method === 'thread/start') {",
          "    send({ id: msg.id, result: { thread: { id: 'codex-parent-session', cwd: process.cwd(), cliVersion: 'test' } } });",
          "    return;",
          "  }",
          "  if (msg.method === 'thread/resume') {",
          "    if (msg.params.threadId !== 'codex-child-from-session') process.exit(44);",
          "    send({ id: msg.id, result: { thread: { id: 'codex-child-from-session', agentNickname: 'Gauss', agentRole: 'explorer' }, model: 'gpt-5.5' } });",
          "    return;",
          "  }",
          "  if (msg.method === 'thread/unsubscribe') {",
          "    send({ id: msg.id, result: { status: 'ok' } });",
          "    return;",
          "  }",
          "  if (msg.method === 'turn/start') {",
          "    send({ id: msg.id, result: { turn: { id: 'turn-session-file', status: 'inProgress', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: null, durationMs: null } } });",
          "    send({ method: 'item/started', params: { threadId: 'codex-parent-session', turnId: 'turn-session-file', item: { id: 'ws_from_session', type: 'webSearch' } } });",
          "    send({ method: 'item/completed', params: { threadId: 'codex-parent-session', turnId: 'turn-session-file', item: { id: 'ws_from_session', type: 'webSearch', status: 'completed' } } });",
          "    const finish = () => {",
          "      send({ method: 'item/agentMessage/delta', params: { threadId: 'codex-parent-session', turnId: 'turn-session-file', itemId: 'item-parent', delta: 'parent handled' } });",
          "      send({ method: 'turn/completed', params: { threadId: 'codex-parent-session', turn: { id: 'turn-session-file', status: 'completed', model: 'gpt-5.5', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: 2, durationMs: 1000 } } });",
          "    };",
          "    const wait = () => {",
          "      if (!process.env.RELEASE_TURN_FILE || existsSync(process.env.RELEASE_TURN_FILE)) { finish(); return; }",
          "      setTimeout(wait, 10);",
          "    };",
          "    wait();",
          "  }",
          "});",
          '',
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeCodex, 0o755);

      const ctx = await ingestEvent(
        makeSlackEvent({
          channelId: 'D-anima',
          teamId: 'T-demo',
          text: 'spawn session-file subagent',
          userId: 'U1',
        }),
        { agentId: 'anima', stateDir },
      );
      runtime = createAgentRuntime({
        env: runtimeTestEnv(stateDir, { CODEX_HOME: codexHome, RELEASE_TURN_FILE: releaseTurnFile }),
        kind: 'codex-cli',
        model: 'gpt-test',
        reasoningEffort: 'xhigh',
      });

      const runPromise = runtime.run(await runtimeInput(runtime, ctx, await loadState()));
      await waitFor(async () => {
        const activities = await activitiesForInboxItemWindow('anima', ctx.item.id);
        return activities.some((activity) => activity.type === 'tool.call.started' && activity.payload?.['providerToolId'] === 'ws_from_session' && activity.payload?.['target'] === 'https://docs.slack.dev/reference/methods/search.query/');
      });
      await writeFile(releaseTurnFile, 'done', 'utf8');
      assert.equal((await runPromise).text, 'parent handled');
      await waitFor(async () =>
        {
          const activities = await activitiesForInboxItemWindow('anima', ctx.item.id);
          return activities.some((activity) => activity.type === 'agent.text' && activity.payload?.['subRunId'] === 'codex-child-from-session') &&
            activities.some((activity) => activity.type === 'tool.call.started' && activity.payload?.['providerToolId'] === 'ws_from_session' && activity.payload?.['target'] === 'https://docs.slack.dev/reference/methods/search.query/');
        },
      );
      const activities = await activitiesForInboxItemWindow('anima', ctx.item.id);
      const webSearches = activities.filter((activity) => activity.type === 'tool.call.started' && activity.payload?.['providerToolId'] === 'ws_from_session');
      assert.equal(webSearches.length, 2);
      assert.ok(webSearches.some((activity) => activity.payload?.['target'] === 'https://docs.slack.dev/reference/methods/search.query/'));
      assert.ok(webSearches.some((activity) => activity.payload?.['query'] === 'https://docs.slack.dev/reference/methods/search.query/'));
      const parent = activities.find((activity) => activity.type === 'tool.call.started' && activity.payload?.['providerToolId'] === 'call_from_session');
      assert.equal(parent?.payload?.['providerToolName'], 'Agent');
      assert.equal(parent?.payload?.['tool'], 'codex.agent');
      const child = activities.find((activity) => activity.type === 'agent.text' && activity.payload?.['subRunId'] === 'codex-child-from-session');
      assert.equal(child?.payload?.['text'], 'Started subagent Gauss');
      assert.equal(child?.payload?.['parentToolCallId'], 'call_from_session');
      assert.equal(child?.payload?.['name'], 'Gauss');
      assert.equal(child?.payload?.['role'], 'explorer');
      assert.equal(child?.payload?.['model'], 'gpt-5.5');
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('codex-cli scans the rollout for a later turn from where the previous turn started', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const codexHome = join(stateDir, 'codex-home');
      const sessionDir = join(codexHome, 'sessions', '2026', '06', '03');
      await mkdir(sessionDir, { recursive: true });
      const turnContext = (turnId: string) => JSON.stringify({ type: 'turn_context', payload: { turn_id: turnId } });
      const webSearchEnd = (callId: string) => JSON.stringify({ type: 'event_msg', payload: { call_id: callId, query: `query ${callId}`, type: 'web_search_end' } });
      const taskComplete = (turnId: string) => JSON.stringify({ type: 'event_msg', payload: { turn_id: turnId, type: 'task_complete' } });
      // The leading turn-b lines sit before turn-a starts. The turn-b scan
      // starts at turn-a's offset, so it must not record ws-stale.
      await writeFile(
        join(sessionDir, 'rollout-2026-06-03T07-13-00-codex-two-turn-session.jsonl'),
        [
          turnContext('turn-b'),
          webSearchEnd('ws-stale'),
          turnContext('turn-a'),
          webSearchEnd('ws-a'),
          taskComplete('turn-a'),
          turnContext('turn-b'),
          webSearchEnd('ws-b'),
          taskComplete('turn-b'),
          '',
        ].join('\n'),
        'utf8',
      );

      const fakeCodex = join(stateDir, 'codex');
      await writeFile(
        fakeCodex,
        [
          '#!/usr/bin/env node',
          "import readline from 'node:readline';",
          "const rl = readline.createInterface({ input: process.stdin });",
          "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
          "let turns = 0;",
          "rl.on('line', (line) => {",
          "  const msg = JSON.parse(line);",
          "  if (msg.method === 'initialize') {",
          "    send({ id: msg.id, result: { userAgent: 'fake-codex' } });",
          "    return;",
          "  }",
          "  if (msg.method === 'initialized') return;",
          "  if (msg.method === 'thread/start') {",
          "    send({ id: msg.id, result: { thread: { id: 'codex-two-turn-session', cwd: process.cwd(), cliVersion: 'test' } } });",
          "    return;",
          "  }",
          "  if (msg.method === 'turn/start') {",
          "    turns += 1;",
          "    const id = turns === 1 ? 'turn-a' : 'turn-b';",
          "    send({ id: msg.id, result: { turn: { id, status: 'inProgress', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: null, durationMs: null } } });",
          "    send({ method: 'item/agentMessage/delta', params: { threadId: 'codex-two-turn-session', turnId: id, itemId: 'item-' + id, delta: 'handled ' + id } });",
          "    send({ method: 'turn/completed', params: { threadId: 'codex-two-turn-session', turn: { id, status: 'completed', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: 2, durationMs: 1000 } } });",
          "  }",
          "});",
          '',
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeCodex, 0o755);

      const config = { agentId: 'anima', stateDir };
      const firstCtx = await ingestEvent(
        makeSlackEvent({ channelId: 'D-anima', teamId: 'T-demo', text: 'first rollout turn', userId: 'U1' }),
        config,
      );
      const secondCtx = await ingestEvent(
        makeSlackEvent({ channelId: 'D-anima', teamId: 'T-demo', text: 'second rollout turn', userId: 'U1' }),
        config,
      );
      runtime = createAgentRuntime({
        env: runtimeTestEnv(stateDir, { CODEX_HOME: codexHome }),
        kind: 'codex-cli',
        model: 'gpt-test',
        reasoningEffort: 'xhigh',
      });
      const recordedSearch = async (itemId: string, callId: string) =>
        (await activitiesForInboxItemWindow('anima', itemId)).some((activity) =>
          activity.type === 'tool.call.started' && activity.payload?.['providerToolId'] === callId);

      assert.equal((await runtime.run(await runtimeInput(runtime, firstCtx, await loadState()))).text, 'handled turn-a');
      // The scan runs after the turn returns; wait so the next turn sees its offset.
      await waitFor(() => recordedSearch(firstCtx.item.id, 'ws-a'));
      assert.equal((await runtime.run(await runtimeInput(runtime, secondCtx, await loadState()))).text, 'handled turn-b');
      await waitFor(() => recordedSearch(secondCtx.item.id, 'ws-b'));
      assert.equal(await recordedSearch(firstCtx.item.id, 'ws-stale'), false);
      assert.equal(await recordedSearch(secondCtx.item.id, 'ws-stale'), false);
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('codex-cli app-server transport fails when process exits before turn completion', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
    const fakeCodex = join(stateDir, 'codex');
    await writeFile(
      fakeCodex,
      [
        '#!/usr/bin/env node',
        "import readline from 'node:readline';",
        "const rl = readline.createInterface({ input: process.stdin });",
        "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
        "rl.on('line', (line) => {",
        "  const msg = JSON.parse(line);",
        "  if (msg.method === 'initialize') {",
        "    send({ id: msg.id, result: { userAgent: 'fake-codex' } });",
        "    return;",
        "  }",
        "  if (msg.method === 'initialized') return;",
        "  if (msg.method === 'thread/start') {",
        "    send({ id: msg.id, result: { thread: { id: 'codex-thread-1', cwd: process.cwd(), cliVersion: 'test' } } });",
        "    return;",
        "  }",
        "  if (msg.method === 'turn/start') {",
        "    send({ id: msg.id, result: { turn: { id: 'turn-1', status: 'inProgress', items: [], itemsView: 'full', error: null, startedAt: 1, completedAt: null, durationMs: null } } });",
        "    setTimeout(() => process.exit(0), 10);",
        "  }",
        "});",
        '',
      ].join('\n'),
      'utf8',
    );
    await chmod(fakeCodex, 0o755);

    const ctx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'first message',
        userId: 'U1',
      }),
      { agentId: 'anima', stateDir },
    );

    const runtime = createAgentRuntime({
      env: runtimeTestEnv(stateDir),
      kind: 'codex-cli',
    });
    await assert.rejects(
      withTimeout(runtime.run(await runtimeInput(runtime, ctx, await loadState())), 5_000),
      /exited before completing active requests/,
    );

    const activities = await activitiesForInboxItemWindow('anima', ctx.item.id);
    assert.ok(activities.some((activity) => activity.type === 'runtime.failed'));
    const usage = await agentTokenUsageServiceForAgent('anima').summary({
      agentName: 'Anima',
      from: '2000-01-01',
      through: '2100-01-01',
      timezone: 'UTC',
    });
    assert.equal(usage.reportedRuns, 0);
    assert.equal(usage.unknownRuns, 1);
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

// What the dashboard's Runtime modal sends reaches disk and the next turn's thread
// params as is: thread/start for the first turn, thread/resume (same params) after.
// The fake app-server refuses a level outside each model's live menu, as Codex
// does, and the test can change those menus between turns.
test('codex-cli: the Runtime modal payloads reach disk and the next thread params; other saves keep the level', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-codex-effort-save-'));
  try {
    await withAnimaHome(stateDir, async () => {
      const callsPath = join(stateDir, 'thread-start.jsonl');
      const menusPath = join(stateDir, 'menus.json');
      const fakeCodex = join(stateDir, 'codex');
      const setLiveMenus = (sol: string[]) => writeFile(menusPath, JSON.stringify({
        'gpt-6.1-terra': [], 'gpt-6.2-astra': ['high'], 'gpt-6.2-sol': sol,
      }), 'utf8');
      await setLiveMenus(['high', 'xhigh']);
      await writeFile(fakeCodex, [
        `#!${process.execPath}`,
        "const { appendFileSync, readFileSync } = require('node:fs');",
        `const menus = () => JSON.parse(readFileSync(${JSON.stringify(menusPath)}, 'utf8'));`,
        "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
        "require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {",
        '  const msg = JSON.parse(line);',
        "  if (msg.method === 'initialize') send({ id: msg.id, result: { userAgent: 'fake-codex/0.170.0' } });",
        "  if (msg.method === 'thread/start' || msg.method === 'thread/resume') {",
        "    appendFileSync(process.env.CALLS_PATH, JSON.stringify({ method: msg.method, ...msg.params }) + '\\n');",
        '    const effort = msg.params.config.model_reasoning_effort;',
        '    if (effort !== undefined && !(menus()[msg.params.model] || []).includes(effort)) {',
        "      send({ id: msg.id, error: { code: -32600, message: 'unsupported reasoning effort ' + effort } });",
        '      return;',
        '    }',
        "    send({ id: msg.id, result: { thread: { id: 'effort-thread' } } });",
        '  }',
        "  if (msg.method !== 'turn/start') return;",
        "  send({ id: msg.id, result: { turn: { id: 'turn-1', status: 'inProgress' } } });",
        "  send({ method: 'item/agentMessage/delta', params: { threadId: 'effort-thread', turnId: 'turn-1', itemId: 'm1', delta: 'done' } });",
        "  send({ method: 'turn/completed', params: { threadId: 'effort-thread', turn: { id: 'turn-1', status: 'completed', error: null } } });",
        '});',
        '',
      ].join('\n'), 'utf8');
      await chmod(fakeCodex, 0o755);

      await ensureTestAgentConfig({ agentId: 'anima', stateDir });
      const configPath = join(stateDir, 'agents', 'anima', 'config.json');
      await writeFile(configPath, JSON.stringify({
        enabled: true,
        homePath: stateDir,
        id: 'anima',
        profile: { displayName: 'Anima', role: 'test' },
        provider: { kind: 'codex-cli', model: 'gpt-6.2-sol', reasoningEffort: 'xhigh' },
      }), 'utf8');
      const saved = async () => (JSON.parse(await readFile(configPath, 'utf8')) as AgentConfig).provider;
      const service = new AgentService('anima');
      const ctx = await ingestEvent(makeSlackEvent({
        channelId: 'D-effort', teamId: 'T-effort', text: 'which effort?', userId: 'U-effort',
      }), { agentId: 'anima', stateDir });
      // One turn on the saved config; returns the thread call it made and the reply.
      const startOnce = async () => {
        const runtime = createAgentRuntime(
          { ...(await saved()), env: runtimeTestEnv(stateDir, { CALLS_PATH: callsPath, CODEX_HOME: join(stateDir, 'codex-home') }) },
          { command: fakeCodex },
        );
        await writeFile(callsPath, '', 'utf8');
        try {
          const text = await runtime.run(await runtimeInput(runtime, ctx)).then(
            (result) => result.text ?? '',
            (error: Error) => `failed: ${error.message}`,
          );
          const calls = (await readFile(callsPath, 'utf8')).trim().split('\n')
            .map((line) => JSON.parse(line) as { config: Record<string, unknown>; method: string; model: string });
          assert.equal(calls.length, 1);
          return { config: calls[0]!.config, method: calls[0]!.method, model: calls[0]!.model, text };
        } finally {
          await runtime.close?.();
        }
      };

      // Saves that leave the effort out keep it: a model re-save, an unrelated setting.
      await service.updateProvider({ model: 'gpt-6.2-sol' });
      await service.updateProvider({ fastMode: true });
      assert.equal((await saved()).reasoningEffort, 'xhigh');
      assert.deepEqual(
        await startOnce(),
        { config: { model_reasoning_effort: 'xhigh', model_reasoning_summary: 'auto' }, method: 'thread/start', model: 'gpt-6.2-sol', text: 'done' },
      );

      // Sol's live menu turns out empty after a level was picked by hand on it: the modal
      // sends null for the saved model, and the stale xhigh no longer reaches Codex.
      await setLiveMenus([]);
      await service.updateProvider({ kind: 'codex-cli', model: 'gpt-6.2-sol', reasoningEffort: null });
      assert.equal('reasoningEffort' in (await saved()), false);
      assert.deepEqual(
        await startOnce(),
        { config: { model_reasoning_summary: 'auto' }, method: 'thread/resume', model: 'gpt-6.2-sol', text: 'done' },
      );

      // Astra's live menu is High only: the modal sends high (the stale xhigh is what Codex refuses).
      await service.updateProvider({ kind: 'codex-cli', model: 'gpt-6.2-astra', reasoningEffort: 'high' });
      assert.equal((await saved()).reasoningEffort, 'high');
      assert.deepEqual(
        await startOnce(),
        { config: { model_reasoning_effort: 'high', model_reasoning_summary: 'auto' }, method: 'thread/resume', model: 'gpt-6.2-astra', text: 'done' },
      );

      // Terra has no menu: the modal sends null, the level is cleared, and thread/start omits it.
      await service.updateProvider({ kind: 'codex-cli', model: 'gpt-6.1-terra', reasoningEffort: null });
      assert.equal('reasoningEffort' in (await saved()), false);
      assert.deepEqual(
        await startOnce(),
        { config: { model_reasoning_summary: 'auto' }, method: 'thread/resume', model: 'gpt-6.1-terra', text: 'done' },
      );

      // Controls: the fake refuses a level outside the model's live menu, so the stale
      // levels the modal no longer sends would have failed to start.
      await service.updateProvider({ kind: 'codex-cli', model: 'gpt-6.2-astra', reasoningEffort: 'xhigh' });
      assert.match((await startOnce()).text, /^failed: [\s\S]*unsupported reasoning effort xhigh/);
      await service.updateProvider({ kind: 'codex-cli', model: 'gpt-6.2-sol', reasoningEffort: 'xhigh' });
      assert.match((await startOnce()).text, /^failed: [\s\S]*unsupported reasoning effort xhigh/);
    });
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
