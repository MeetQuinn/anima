import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { sleep, waitFor } from './helpers/harness.js';
import type { ProviderChildHealthSnapshot } from '../../shared/snapshot.js';
import {
  CLAUDE_COMPACT_INSTRUCTIONS,
  CLAUDE_DEFAULT_AUTO_COMPACT_WINDOW,
  CLAUDE_DISABLE_AUTO_MEMORY,
  CLAUDE_DISALLOWED_TOOLS,
  claudeAutoCompactWindowFor,
  claudeCommonArgs,
  claudeProviderEnv,
  claudeSettingsArgs,
} from '../providers/claude-launch.js';
import {
  ANTIGRAVITY_FALLBACK_CONTEXT_LIMIT_TOKENS,
  antigravityContextLimitFor,
  antigravityProviderEnv,
} from '../providers/antigravity-launch.js';
import { ControllerAgentRuntime } from '../providers/provider-runtime.js';
import { withAnimaHome } from './anima-home.js';
import { ingestEvent } from './helpers/inbox.js';
import { makeSlackEvent } from './helpers/slack.js';
import { runtimeInput } from './helpers/agent-runtime.js';
import { createAgentRuntime } from '../providers/factory.js';
import type {
  AgentRuntime,
  AgentRuntimeEffects,
  AgentRuntimeFollowupResult,
  AgentRuntimeInput,
  AgentRuntimeResult,
  ClaudeCodeAgentProviderConfig,
} from '../providers/contract.js';

for (const kind of ['codex-cli', 'claude-code', 'kimi-cli', 'grok-cli', 'opencode-cli', 'pi'] as const) {
  test(`${kind} launches with the runtime agent identity`, async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'anima-provider-env-'));
    let runtime: AgentRuntime | undefined;
    try {
      await withAnimaHome(stateDir, async () => {
        const capturePath = join(stateDir, 'env.json');
        const command = join(stateDir, 'capture-env.mjs');
        await writeFile(command, [
          "import { writeFileSync } from 'node:fs';",
          'writeFileSync(process.env.ENV_CAPTURE_PATH, JSON.stringify({',
          '  agent: process.env.ANIMA_AGENT_ID,',
          '  home: process.env.ANIMA_HOME,',
          '  item: process.env.ANIMA_INBOX_ITEM_ID,',
          '}));',
          'process.exit(23);',
        ].join('\n'));
        runtime = createAgentRuntime({
          kind,
          env: { ANIMA_AGENT_ID: 'wrong-agent', ENV_CAPTURE_PATH: capturePath },
        }, { command: process.execPath, args: [command] });
        const context = await ingestEvent(makeSlackEvent({
          channelId: 'D-env', teamId: 'T-env', text: 'capture env', userId: 'U-env',
        }), { agentId: 'anima', stateDir });
        // The probe exits before speaking the provider protocol or calling a model.
        await assert.rejects(runtime.run(await runtimeInput(runtime, context)));
        assert.deepEqual(JSON.parse(await readFile(capturePath, 'utf8')), {
          agent: 'anima', home: stateDir, item: context.item.id,
        });
      });
    } finally {
      await runtime?.close?.();
      await rm(stateDir, { recursive: true, force: true });
    }
  });
}

test('provider runtimes use catalog commands by default and accept one executable override', () => {
  const cases = [
    [{ kind: 'claude-code' as const }, 'claude'],
    [{ kind: 'codex-cli' as const }, 'codex'],
    [{ kind: 'kimi-cli' as const }, 'kimi'],
    [{ kind: 'grok-cli' as const }, 'grok'],
    [{ kind: 'opencode-cli' as const }, 'opencode'],
    [{ kind: 'pi' as const }, 'pi'],
    [{ kind: 'antigravity-cli' as const }, 'agy'],
  ] as const;

  for (const [config, expected] of cases) {
    assert.equal(
      (createAgentRuntime(config) as AgentRuntime & { command: string }).command,
      expected,
    );
    assert.equal(
      (
        createAgentRuntime(config, { command: '/opt/provider-wrapper' }) as
          AgentRuntime & { command: string }
      ).command,
      '/opt/provider-wrapper',
    );
  }
});

test('claude provider env keeps configured values but hard-disables native auto-memory', () => {
  assert.deepEqual(claudeProviderEnv({ kind: 'claude-code' }), {
    CLAUDE_AUTO_BACKGROUND_TASKS: '1',
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(CLAUDE_DEFAULT_AUTO_COMPACT_WINDOW),
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: CLAUDE_DISABLE_AUTO_MEMORY,
    CLAUDE_CODE_TRANSCRIPT_LOCAL_GC: '1',
    MCP_TOOL_TIMEOUT: '600000',
  });
  assert.deepEqual(
    claudeProviderEnv({
      env: {
        CLAUDE_AUTO_BACKGROUND_TASKS: '0',
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: '120000',
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0',
        CLAUDE_CODE_TRANSCRIPT_LOCAL_GC: '0',
        EXTRA: 'kept',
        MCP_TOOL_TIMEOUT: '120000',
      },
      kind: 'claude-code',
    }),
    {
      CLAUDE_AUTO_BACKGROUND_TASKS: '0',
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: '120000',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: CLAUDE_DISABLE_AUTO_MEMORY,
      CLAUDE_CODE_TRANSCRIPT_LOCAL_GC: '0',
      EXTRA: 'kept',
      MCP_TOOL_TIMEOUT: '120000',
    },
  );
});

test('claude common args leave Chrome disabled by default and carry optional config flags', () => {
  assert.deepEqual(claudeCommonArgs({ kind: 'claude-code' }, undefined), [
    '--permission-mode', 'bypassPermissions',
    '--disallowedTools', CLAUDE_DISALLOWED_TOOLS.join(','),
  ]);
  assert.deepEqual(
    claudeCommonArgs(
      { kind: 'claude-code', model: 'claude-opus-4-8', reasoningEffort: 'max' },
      '/tmp/system-prompt.md',
    ),
    [
      '--permission-mode', 'bypassPermissions',
      '--disallowedTools', CLAUDE_DISALLOWED_TOOLS.join(','),
      '--model', 'claude-opus-4-8',
      '--effort', 'max',
      '--system-prompt-file', '/tmp/system-prompt.md',
    ],
  );
});

test('claude fast mode is an explicit per-agent launch opt-in', () => {
  assert.equal('fastMode' in claudeSettings({ kind: 'claude-code' }), false);
  assert.equal('fastMode' in claudeSettings({ fastMode: false, kind: 'claude-code' }), false);
  assert.equal(claudeSettings({ fastMode: true, kind: 'claude-code' })['fastMode'], true);
});

test('every claude agent asks for a short summary that replaces the one before, with or without fast mode', async () => {
  for (const config of [{ kind: 'claude-code' }, { fastMode: true, kind: 'claude-code' }] as const) {
    // No matcher: `/compact` and automatic compaction both get it.
    assert.deepEqual(Object.keys(claudeSettings(config).hooks), ['PreCompact']);
    const [group] = claudeSettings(config).hooks.PreCompact;
    assert.deepEqual(Object.keys(group), ['hooks']);
    // Claude Code runs the command in a shell and adds what it prints to its own instructions.
    const { stdout } = await promisify(execFile)('/bin/sh', ['-c', group.hooks[0].command]);
    assert.equal(stdout, `${CLAUDE_COMPACT_INSTRUCTIONS}\n`);
  }

  assert.match(CLAUDE_COMPACT_INSTRUCTIONS, /under 8,000 tokens; shorter is better/);
  assert.match(CLAUDE_COMPACT_INSTRUCTIONS, /It replaces every earlier summary/);
  assert.match(CLAUDE_COMPACT_INSTRUCTIONS, /what you and others promised and by when/);
  assert.match(CLAUDE_COMPACT_INSTRUCTIONS, /Standing instructions and limits, word for word/);
  assert.match(CLAUDE_COMPACT_INSTRUCTIONS, /what is in no file is lost if you leave it out/);
});

// The JSON of the one `--settings` source the launch passes.
function claudeSettings(config: ClaudeCodeAgentProviderConfig) {
  const [flag, json, ...rest] = claudeSettingsArgs(config);
  assert.equal(flag, '--settings');
  assert.deepEqual(rest, []);
  return JSON.parse(json!);
}

test('antigravity provider env passes a context limit only when the agent sets one', () => {
  assert.deepEqual(antigravityProviderEnv({ kind: 'antigravity-cli' }), {});
  assert.deepEqual(
    antigravityProviderEnv({ env: { AGY_CLI_AUTO_COMPACT_OVERRIDE: '240K' }, kind: 'antigravity-cli' }),
    { AGY_CLI_AUTO_COMPACT_OVERRIDE: '240K' },
  );
  assert.deepEqual(
    antigravityProviderEnv({ env: { AGY_CLI_AUTO_COMPACT_OVERRIDE: '', EXTRA: 'kept' }, kind: 'antigravity-cli' }),
    { AGY_CLI_AUTO_COMPACT_OVERRIDE: '', EXTRA: 'kept' },
  );
});

test('antigravity context limit reads the counts, shorthands and percentages agy takes', () => {
  const at = (value: string | undefined) =>
    antigravityContextLimitFor('antigravity-cli', value === undefined ? {} : { AGY_CLI_AUTO_COMPACT_OVERRIDE: value });
  assert.equal(ANTIGRAVITY_FALLBACK_CONTEXT_LIMIT_TOKENS, 700_000);
  assert.equal(at(undefined), 700_000);
  assert.equal(antigravityContextLimitFor('antigravity-cli', undefined), 700_000);
  assert.equal(at('150000'), 150_000);
  assert.equal(at(' 240K '), 240_000);
  assert.equal(at('240k'), 240_000);
  assert.equal(at('0.25M'), 250_000);
  assert.equal(at('1m'), 1_000_000);
  for (const value of ['', 'abc', '0', '1.5', '-5', '12KB', '0%', '101%', '%']) assert.equal(at(value), undefined, value);
  const ofWindow = (value: string, contextWindow?: number) =>
    antigravityContextLimitFor('antigravity-cli', { AGY_CLI_AUTO_COMPACT_OVERRIDE: value }, contextWindow);
  assert.equal(ofWindow('25%', 1_048_576), 262_144);
  assert.equal(ofWindow(' 12.5% ', 1_000_000), 125_000);
  assert.equal(ofWindow('100%', 131_072), 131_072);
  assert.equal(ofWindow('25%'), undefined, 'a percentage needs the model window');
  assert.equal(ofWindow('25%', 0), undefined);
  assert.equal(ofWindow('240K', 131_072), 240_000, 'a count does not depend on the window');
  assert.equal(antigravityContextLimitFor('claude-code', {}), undefined);
});

test('claude auto-compact window resolution keeps env override semantics', () => {
  assert.equal(claudeAutoCompactWindowFor('claude-code', undefined), CLAUDE_DEFAULT_AUTO_COMPACT_WINDOW);
  assert.equal(claudeAutoCompactWindowFor('claude-code', {}), CLAUDE_DEFAULT_AUTO_COMPACT_WINDOW);
  assert.equal(claudeAutoCompactWindowFor('claude-code', { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '150000' }), 150000);
  assert.equal(claudeAutoCompactWindowFor('claude-code', { CLAUDE_CODE_AUTO_COMPACT_WINDOW: 'invalid' }), undefined);
  assert.equal(claudeAutoCompactWindowFor('claude-code', { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '0' }), undefined);
  assert.equal(claudeAutoCompactWindowFor('codex-cli', undefined), undefined);
});

class FakeController {
  readonly completion: Promise<{ stdout: string; stderr: string }>;
  readonly killedWith: Array<NodeJS.Signals | undefined> = [];
  drainWaits = 0;
  private settleCompletion!: () => void;

  constructor() {
    this.completion = new Promise((resolve) => {
      this.settleCompletion = () => resolve({ stderr: '', stdout: '' });
    });
  }

  async acceptStderrChunk(_chunk: string): Promise<void> {}
  async acceptStdoutChunk(_chunk: string): Promise<void> {}

  kill(signal?: NodeJS.Signals): void {
    this.killedWith.push(signal);
    this.settleCompletion();
  }

  snapshot(): ProviderChildHealthSnapshot {
    return {
      alive: true,
      command: 'fake',
      exited: false,
      label: 'fake controller',
      startedAt: '2026-01-01T00:00:00.000Z',
      stdinWritable: true,
    };
  }

  async waitForQuiescent(_signal?: AbortSignal): Promise<void> {
    this.drainWaits += 1;
  }
}

class LifecycleProbeRuntime extends ControllerAgentRuntime<FakeController> {
  readonly env = undefined;
  readonly kind = 'fake-provider';
  turn: () => Promise<AgentRuntimeResult> = async () => ({});
  beforeFinishRun?: () => void;
  failurePayload?: (error: unknown) => Promise<Record<string, unknown>>;

  constructor(options: { providerChildIdleTimeoutMs?: number } = {}) {
    super(options);
  }

  async run(input: AgentRuntimeInput): Promise<AgentRuntimeResult> {
    return this.runTurnLifecycle(input, {
      ...(this.beforeFinishRun ? { beforeFinishRun: this.beforeFinishRun } : {}),
      ...(this.failurePayload ? { failurePayload: this.failurePayload } : {}),
      label: 'Fake provider',
      startedPayload: { command: 'fake', transport: 'test' },
      turn: () => this.turn(),
    });
  }

  async appendToActiveRun(): Promise<AgentRuntimeFollowupResult> {
    return { accepted: false };
  }

  installController(controller: FakeController): FakeController {
    return this.slot.install(controller);
  }
}

function recordingEffects(): {
  effects: AgentRuntimeEffects;
  runtimeRecords: Array<{ payload?: Record<string, unknown>; type: string }>;
} {
  const runtimeRecords: Array<{ payload?: Record<string, unknown>; type: string }> = [];
  const effects: AgentRuntimeEffects = {
    persistProviderSession: async () => {},
    recordAgentText: async () => {},
    recordEvent: async () => {},
    recordOutput: async () => {},
    recordUsage: async () => {},
    recordRuntime: async (type, payload) => {
      runtimeRecords.push({ type, ...(payload ? { payload } : {}) });
    },
    recordToolFailed: async () => {},
    recordToolStarted: async () => {},
  };
  return { effects, runtimeRecords };
}

function probeInput(effects: AgentRuntimeEffects, overrides: Partial<AgentRuntimeInput> = {}): AgentRuntimeInput {
  return {
    cwd: '/tmp',
    effects,
    env: {},
    itemId: 'item-1',
    prompt: 'prompt',
    ...overrides,
  };
}

function deferred<T>(): { promise: Promise<T>; reject(error: unknown): void; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, reject, resolve };
}

test('controller runtime lifecycle records started and completed around the turn', async () => {
  const runtime = new LifecycleProbeRuntime();
  runtime.turn = async () => ({ text: 'done' });
  const { effects, runtimeRecords } = recordingEffects();

  const fresh = await runtime.run(probeInput(effects));
  assert.deepEqual(fresh, { text: 'done' });
  assert.deepEqual(runtimeRecords, [
    {
      payload: {
        command: 'fake',
        providerSession: { kind: 'fake-provider', resumed: false },
        transport: 'test',
      },
      type: 'runtime.started',
    },
    { type: 'runtime.completed' },
  ]);

  runtimeRecords.length = 0;
  await runtime.run(probeInput(effects, {
    providerSession: { id: 'session-9', updatedAt: '2026-01-01T00:00:00.000Z' },
  }));
  assert.deepEqual(runtimeRecords[0]?.payload?.['providerSession'], {
    id: 'session-9',
    kind: 'fake-provider',
    resumed: true,
  });
});

test('controller runtime lifecycle records the failure payload, runs hooks, and rethrows', async () => {
  const runtime = new LifecycleProbeRuntime();
  runtime.turn = async () => {
    throw new Error('turn exploded');
  };
  runtime.failurePayload = async () => ({ providerReason: 'test_reason' });
  let finishedBeforeRelease = false;
  runtime.beforeFinishRun = () => {
    finishedBeforeRelease = true;
  };
  const { effects, runtimeRecords } = recordingEffects();

  await assert.rejects(runtime.run(probeInput(effects)), /turn exploded/);
  assert.equal(finishedBeforeRelease, true);
  assert.deepEqual(runtimeRecords.map((record) => record.type), ['runtime.started', 'runtime.failed']);
  assert.deepEqual(runtimeRecords[1]?.payload, {
    error: 'turn exploded',
    providerReason: 'test_reason',
  });
  assert.equal(runtime.health().childExpected, false);
});

test('controller runtime lifecycle honors suppressFailureRecord but still runs the failure hook', async () => {
  const runtime = new LifecycleProbeRuntime();
  runtime.turn = async () => {
    throw new Error('suppressed failure');
  };
  let failureHookRan = false;
  runtime.failurePayload = async () => {
    failureHookRan = true;
    return {};
  };
  const { effects, runtimeRecords } = recordingEffects();

  await assert.rejects(runtime.run(probeInput(effects, { suppressFailureRecord: true })), /suppressed failure/);
  assert.equal(failureHookRan, true);
  assert.deepEqual(runtimeRecords.map((record) => record.type), ['runtime.started']);
});

test('controller runtime resets an idle provider child after the provider-child timeout', async () => {
  const runtime = new LifecycleProbeRuntime({ providerChildIdleTimeoutMs: 10 });
  const controller = runtime.installController(new FakeController());
  runtime.turn = async () => ({ text: 'done' });
  const { effects } = recordingEffects();

  await runtime.run(probeInput(effects));

  assert.deepEqual(controller.killedWith, []);
  assert.deepEqual(runtime.health(), { child: controller.snapshot(), childExpected: false });

  await waitFor(
    () => controller.killedWith.length === 1 && runtime.health().child === undefined,
    { description: 'provider child was not reset after becoming idle', intervalMs: 5, timeoutMs: 500 },
  );
  assert.deepEqual(controller.killedWith, ['SIGTERM']);
  assert.deepEqual(runtime.health(), { childExpected: false });
});

test('controller runtime cancels pending idle reset while another turn is active', async () => {
  const runtime = new LifecycleProbeRuntime({ providerChildIdleTimeoutMs: 20 });
  const controller = runtime.installController(new FakeController());
  runtime.turn = async () => ({ text: 'first' });
  const { effects } = recordingEffects();

  await runtime.run(probeInput(effects, { itemId: 'item-first' }));

  const gate = deferred<AgentRuntimeResult>();
  runtime.turn = () => gate.promise;
  const run = runtime.run(probeInput(effects, { itemId: 'item-second' }));
  // settle window: asserting absence of idle provider-child reset while another turn is active.
  await sleep(40);

  assert.deepEqual(controller.killedWith, []);
  assert.equal(runtime.health().childExpected, true);

  gate.resolve({ text: 'second' });
  await run;

  await waitFor(
    () => controller.killedWith.length === 1 && runtime.health().child === undefined,
    { description: 'provider child was not reset after the second turn became idle', intervalMs: 5, timeoutMs: 500 },
  );
  assert.deepEqual(controller.killedWith, ['SIGTERM']);
});

test('controller runtime rejects overlapping runs for different items', async () => {
  const runtime = new LifecycleProbeRuntime();
  const gate = deferred<AgentRuntimeResult>();
  runtime.turn = () => gate.promise;
  const { effects } = recordingEffects();

  const first = runtime.run(probeInput(effects, { itemId: 'item-active' }));
  await assert.rejects(
    runtime.run(probeInput(effects, { itemId: 'item-other' })),
    /Fake provider runtime is already running item-active/,
  );
  gate.resolve({});
  await first;
  assert.equal(runtime.health().childExpected, false);
});

test('controller runtime health, drain, and close reflect the installed controller', async () => {
  const runtime = new LifecycleProbeRuntime();
  const controller = runtime.installController(new FakeController());
  assert.deepEqual(runtime.health(), { child: controller.snapshot(), childExpected: false });

  const gate = deferred<AgentRuntimeResult>();
  runtime.turn = () => gate.promise;
  const { effects } = recordingEffects();
  const run = runtime.run(probeInput(effects, { itemId: 'item-drain' }));

  await runtime.requestDrain({ activeItemId: 'item-other' });
  assert.equal(controller.drainWaits, 0);
  await runtime.requestDrain({ activeItemId: 'item-drain' });
  assert.equal(controller.drainWaits, 1);
  assert.equal(runtime.health().childExpected, true);

  gate.resolve({});
  await run;

  await runtime.close();
  assert.deepEqual(controller.killedWith, ['SIGTERM']);
  assert.deepEqual(runtime.health(), { childExpected: false });
});

test('controller runtime abort signal tears down the installed controller', async () => {
  const runtime = new LifecycleProbeRuntime();
  const controller = runtime.installController(new FakeController());
  const abort = new AbortController();
  const gate = deferred<AgentRuntimeResult>();
  runtime.turn = () => gate.promise;
  const { effects } = recordingEffects();

  const run = runtime.run(probeInput(effects, { signal: abort.signal, suppressFailureRecord: true }));
  abort.abort();
  gate.reject(new Error('aborted turn'));
  await assert.rejects(run, /aborted turn/);
  assert.deepEqual(controller.killedWith, ['SIGTERM']);
});
