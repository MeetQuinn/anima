import { nowIso } from '../ids.js';
import { CodexAppServerController } from './codex-app-server.js';
import { ControllerAgentRuntime } from './provider-runtime.js';
import { withProviderCliLaunchPermit } from '../provider-cli/launch-gate.js';
import {
  type AgentRuntimeFollowupInput,
  type AgentRuntimeFollowupResult,
  type AgentRuntimeInput,
  type AgentRuntimeResult,
  type CodexCliAgentProviderConfig,
} from './contract.js';
import { ProviderTurnFailedError } from './provider-failure.js';
import {
  ProviderSessionCorruptionError,
  type ProviderSessionCorruptionReason,
} from './session-corruption.js';

export const CODEX_AUTO_COMPACT_TOKEN_LIMIT_ENV = 'ANIMA_CODEX_AUTO_COMPACT_TOKEN_LIMIT';
export const CODEX_AUTO_COMPACT_TOKEN_LIMIT_SCOPE = 'total';
export const CODEX_FAST_MODE_CONFIG = ['service_tier="fast"', 'features.fast_mode=true'] as const;
const CODEX_TOOL_ENV_BASE_INCLUDE = [
  'ANIMA_AGENT_ID',
  'ANIMA_HOME',
  'COLORTERM',
  'HOME',
  'LANG',
  'LC_*',
  'LOGNAME',
  'NO_COLOR',
  'PATH',
  'PWD',
  'SHELL',
  'TEMP',
  'TERM',
  'TMP',
  'TMPDIR',
  'USER',
];

export class CodexCliAgentRuntime extends ControllerAgentRuntime<CodexAppServerController> {
  readonly command: string;
  readonly env: Record<string, string> | undefined;
  readonly kind = 'codex-cli';
  private readonly config: CodexCliAgentProviderConfig;
  private readonly providerArgs: readonly string[];
  private pendingSessionCorruption?: ProviderSessionCorruptionReason;
  private resumedProviderSessionId?: string;

  constructor(
    config: CodexCliAgentProviderConfig,
    command: string,
    providerArgs: readonly string[] = [],
  ) {
    super({ providerChildIdleTimeoutMs: config.providerChildIdleTimeoutMs });
    this.config = config;
    this.command = command;
    this.env = config.env;
    this.providerArgs = [...providerArgs];
  }

  async run(input: AgentRuntimeInput): Promise<AgentRuntimeResult> {
    this.resumedProviderSessionId = input.providerSession?.id;
    this.pendingSessionCorruption = undefined;
    try {
      return await this.runTurnLifecycle(input, {
        beforeFinishRun: () => this.slot.get()?.detachRun(input),
        label: 'Codex',
        startedPayload: {
          command: this.command,
          transport: 'app-server',
        },
        turn: async () => {
          try {
            if (!input.providerSession && this.slot.get()?.threadId) {
              await this.slot.reset();
            }
            const controller = await this.ensureController(input);
            controller.attachRun(input);
            const thread = await controller.ensureThread(input, this.threadParams(input));
            await input.effects.persistProviderSession({
              id: thread.id,
              ...(thread.instructionsHash ? { instructionsHash: thread.instructionsHash } : {}),
              updatedAt: nowIso(),
            });

            const result = await controller.startTurn({
              input: [codexTextInput(input.prompt)],
              threadId: thread.id,
            }, input, (text) => input.effects.recordAgentText(text));
            return { text: result.trim() };
          } catch (error) {
            throw this.sessionCorruptionError(error) ?? error;
          }
        },
      });
    } finally {
      this.pendingSessionCorruption = undefined;
      this.resumedProviderSessionId = undefined;
    }
  }

  async appendToActiveRun(input: AgentRuntimeFollowupInput): Promise<AgentRuntimeFollowupResult> {
    if (!this.activeRun.accepts(input)) return { accepted: false };
    const controller = this.slot.get();
    if (!controller) return { accepted: false, retryable: true };
    const activeTurnId = controller.activeTurnId();
    if (!activeTurnId) return { accepted: false, retryable: true };
    const turnId = await activeTurnId;
    try {
      await controller.request('turn/steer', {
        expectedTurnId: turnId,
        input: [codexTextInput(input.prompt)],
        threadId: controller.threadId,
      });
    } catch (error) {
      if (isCodexTurnSteerDesyncError(error)) {
        this.markSessionCorruption('turn_desync');
        await this.slot.reset();
      }
      throw error;
    }
    return { accepted: true, text: `appended to ${turnId}` };
  }

  private async ensureController(input: AgentRuntimeInput): Promise<CodexAppServerController> {
    const existing = this.slot.get();
    if (existing) return existing;
    return withProviderCliLaunchPermit(
      this.kind,
      input.signal,
      () => this.slot.get() ?? this.spawnController(
        {
          args: codexAppServerArgs(this.config, this.providerArgs),
          command: this.command,
          label: 'Codex app-server runtime',
        },
        input,
        (child) => new CodexAppServerController(
          child,
          this.kind,
          this.config.model,
          (reason) => this.markSessionCorruption(reason),
        ),
      ),
    );
  }

  private markSessionCorruption(reason: ProviderSessionCorruptionReason): void {
    if (!this.resumedProviderSessionId || this.pendingSessionCorruption) return;
    this.pendingSessionCorruption = reason;
  }

  private sessionCorruptionError(error: unknown): ProviderSessionCorruptionError | undefined {
    const providerSessionId = this.resumedProviderSessionId;
    if (!providerSessionId) return undefined;
    const reason = this.pendingSessionCorruption
      ?? (codexMissingToolOutputMessage(error) ? 'missing_tool_output' : undefined)
      ?? (codexRequestTooLargeMessage(error) && !this.turnMayHaveActed() ? 'request_too_large' : undefined);
    return reason ? new ProviderSessionCorruptionError(providerSessionId, reason, error) : undefined;
  }

  /**
   * A fresh session knows nothing of what the failed turn already did, so a turn
   * that ran tools before the refusal must not be delivered again on one.
   */
  private turnMayHaveActed(): boolean {
    return this.slot.get()?.turnMayHaveActed() ?? true;
  }

  private threadParams(input: AgentRuntimeInput): Record<string, unknown> {
    const autoCompactTokenLimit = codexAutoCompactTokenLimitFor(this.env);
    const config = {
      ...(autoCompactTokenLimit !== undefined
        ? {
            model_auto_compact_token_limit: autoCompactTokenLimit,
            model_auto_compact_token_limit_scope: CODEX_AUTO_COMPACT_TOKEN_LIMIT_SCOPE,
          }
        : {}),
      ...(this.config.reasoningEffort ? { model_reasoning_effort: this.config.reasoningEffort } : {}),
      model_reasoning_summary: this.config.reasoningSummary ?? 'auto',
    };
    return {
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      ...(input.cwd ? { cwd: input.cwd } : {}),
      ...(input.systemPrompt ? { developerInstructions: input.systemPrompt } : {}),
      ...(this.config.model ? { model: this.config.model } : {}),
      config,
    };
  }
}

/** Anima-managed Codex auto-compact limit. Absent env → undefined (Codex native behavior). */
export function codexAutoCompactTokenLimitFor(
  env: Record<string, string> | undefined,
): number | undefined {
  const configured = env?.[CODEX_AUTO_COMPACT_TOKEN_LIMIT_ENV];
  if (configured === undefined) return undefined;
  if (!/^\d+$/.test(configured)) {
    throw new Error(`${CODEX_AUTO_COMPACT_TOKEN_LIMIT_ENV} must be a positive integer`);
  }
  const value = Number(configured);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${CODEX_AUTO_COMPACT_TOKEN_LIMIT_ENV} must be a positive integer`);
  }
  return value;
}

export function codexAppServerArgs(
  config: CodexCliAgentProviderConfig,
  providerArgs: readonly string[] = [],
): string[] {
  return [
    // Raw Runtime Arguments remain the advanced override when they also set
    // these keys: Codex uses the last CLI config override for a duplicate key.
    ...codexFastModeArgs(config),
    ...providerArgs,
    'app-server',
    '-c',
    'shell_environment_policy.inherit=all',
    '-c',
    'shell_environment_policy.ignore_default_excludes=true',
    '-c',
    `shell_environment_policy.include_only=${JSON.stringify(codexToolEnvIncludeList(config.env))}`,
    '--listen',
    'stdio://',
  ];
}

export function codexFastModeArgs(config: CodexCliAgentProviderConfig): string[] {
  return config.fastMode ? CODEX_FAST_MODE_CONFIG.flatMap((value) => ['-c', value]) : [];
}

export function codexToolEnvIncludeList(env: Record<string, string> | undefined): string[] {
  return Array.from(new Set([
    ...CODEX_TOOL_ENV_BASE_INCLUDE,
    ...Object.keys(env ?? {}),
  ])).sort((a, b) => a.localeCompare(b));
}

function codexTextInput(text: string): Record<string, unknown> {
  return { text, text_elements: [], type: 'text' };
}

function isCodexTurnSteerDesyncError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /expected active turn id/i.test(message) || /no active turn to steer/i.test(message);
}

/**
 * The model endpoint refused the request body as too large. Codex compacts on
 * tokens, not bytes, so a history heavy with images can pass the endpoint's size
 * limit long before a compaction, and the same history is sent on every turn.
 */
function codexRequestTooLargeMessage(error: unknown): boolean {
  if (!(error instanceof ProviderTurnFailedError)) return false;
  return /^unexpected status 413\b/i.test(error.message);
}

function codexMissingToolOutputMessage(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /Custom tool call output is missing for call id:\s*call_[A-Za-z0-9_-]+/i.test(message);
}
