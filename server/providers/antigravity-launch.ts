import type { AntigravityCliAgentProviderConfig } from './contract.js';

/**
 * The context limit an agent can set for its `agy` conversation. `agy`'s own TUI
 * compacts at this point, but `agy acp` (1.5.18) ignores it, so under Anima the
 * runtime worker starts a new session once a conversation has reached it (see
 * `archiveProviderSessionAtContextLimit`). Anima still passes it to `agy`, so a
 * later `agy` that honors it in ACP compacts before Anima would start over.
 */
export const ANTIGRAVITY_CONTEXT_LIMIT_ENV = 'AGY_CLI_AUTO_COMPACT_OVERRIDE';

/**
 * Where Anima starts a new session when the agent sets no limit, in tokens. `agy acp`
 * compacts a conversation on its own at about half the model's window (518K → 20K
 * on Gemini's 1M), keeping a summary, so this only catches a conversation that has
 * grown well past that point without compacting. A model whose window is smaller
 * never reaches it.
 */
export const ANTIGRAVITY_FALLBACK_CONTEXT_LIMIT_TOKENS = 700_000;

/** The agent's Launch env; with no limit set, `agy` compacts at its own point. */
export function antigravityProviderEnv(config: AntigravityCliAgentProviderConfig): Record<string, string> {
  return { ...(config.env ?? {}) };
}

/**
 * The context limit under this Launch env, in tokens: where Anima starts a new
 * session, and with a limit set, what the context gauge measures against. The value
 * is what `agy` takes: a count (`240000`), a K/M shorthand (`240K`, `0.25M`, either
 * case) or a percentage of the model's window (`25%`), which needs `contextWindow`.
 * `0`, an empty or an unreadable value sets no limit, so those give undefined. With
 * none set, it is the fallback past `agy`'s own compaction point.
 */
export function antigravityContextLimitFor(
  runtimeKind: string,
  runtimeEnv: Record<string, string> | undefined,
  contextWindow?: number,
): number | undefined {
  if (runtimeKind !== 'antigravity-cli') return undefined;
  const configured = runtimeEnv?.[ANTIGRAVITY_CONTEXT_LIMIT_ENV];
  if (configured === undefined) return ANTIGRAVITY_FALLBACK_CONTEXT_LIMIT_TOKENS;
  const match = /^(?:(\d+)|(\d+(?:\.\d+)?)([km%]))$/i.exec(configured.trim());
  if (!match) return undefined;
  const unit = match[3]?.toLowerCase();
  if (unit === '%') {
    const percent = Number(match[2]);
    if (!(percent > 0 && percent <= 100) || !contextWindow || contextWindow <= 0) return undefined;
    return Math.round((percent / 100) * contextWindow);
  }
  const value = match[1] !== undefined
    ? Number(match[1])
    : Math.round(Number(match[2]) * (unit === 'k' ? 1_000 : 1_000_000));
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * Where the context gauge's limit is for `agy`: the limit the agent set, which Anima
 * starts a new session at. With none set, `agy` compacts at its own point, which it
 * does not report, so the gauge measures against the model's window.
 */
export function antigravityGaugeLimitFor(
  runtimeKind: string,
  runtimeEnv: Record<string, string> | undefined,
  contextWindow?: number,
): number | undefined {
  if (runtimeEnv?.[ANTIGRAVITY_CONTEXT_LIMIT_ENV] === undefined) return undefined;
  return antigravityContextLimitFor(runtimeKind, runtimeEnv, contextWindow);
}
