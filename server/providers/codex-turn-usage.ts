import { asRecord, numberField } from '../json.js';

/** Token counts as Codex reports them: `input` includes the cached and cache-write parts. */
interface CodexTokenCounts {
  cacheWriteInput: number;
  cachedInput: number;
  input: number;
  output: number;
  reasoningOutput: number;
  total: number;
}

const NO_TOKENS: CodexTokenCounts = { cacheWriteInput: 0, cachedInput: 0, input: 0, output: 0, reasoningOutput: 0, total: 0 };

/**
 * Tokens one Anima run used, from Codex's `thread/tokenUsage/updated`.
 *
 * A turn makes many model requests. Each update carries `last`, the one request
 * that just finished, and `total`, the thread's running total. A run's usage is
 * how far `total` moved, summed over every thread that reported: the agent's own
 * thread and those of its subagents. `last` alone is one request, not the run.
 *
 * When Codex resumes a thread it replays the thread's last update before the next
 * turn starts, under the earlier turn's id. That one is `restored`: its `last` was
 * an earlier run's request, so it only says where the total stands. An update that
 * arrives before the caller knows the run's turn id is `unknown`; it is held until
 * `settle` names the turn.
 */
export type CodexUsageOrigin = 'restored' | 'run' | 'unknown';

export class CodexTurnUsageMeter {
  private readonly counted = new Map<string, CodexTokenCounts>();
  private readonly held: Array<{ threadId: string; tokenUsage: Record<string, unknown> | undefined; turnId: string }> = [];
  private readonly latest = new Map<string, CodexTokenCounts>();

  /** False when the update has no running total to measure from. */
  accept(
    threadId: string,
    tokenUsage: Record<string, unknown> | undefined,
    origin: CodexUsageOrigin = 'run',
    turnId?: string,
  ): boolean {
    const total = tokenCounts(asRecord(tokenUsage?.['total']));
    if (!total) return false;
    if (origin === 'unknown' && turnId) {
      this.held.push({ threadId, tokenUsage, turnId });
      return true;
    }
    if (!this.counted.has(threadId)) {
      // First sight of a thread: its earlier requests belong to earlier runs.
      // Unless restored, the request this update reports is this run's.
      const last = origin === 'restored' ? NO_TOKENS : tokenCounts(asRecord(tokenUsage?.['last'])) ?? NO_TOKENS;
      this.counted.set(threadId, minus(total, last));
    } else if (origin === 'restored' && total.total < (this.latest.get(threadId) ?? this.counted.get(threadId) ?? total).total) {
      // A replayed old total must not replace a newer one.
      return true;
    }
    this.latest.set(threadId, total);
    return true;
  }

  /** Classifies the held updates: the ones naming `runTurnId` are this run's, the rest are restored. */
  settle(runTurnId: string): void {
    for (const update of this.held.splice(0)) {
      this.accept(update.threadId, update.tokenUsage, update.turnId === runTurnId ? 'run' : 'restored');
    }
  }

  /** Ledger stats for the tokens used since the last call; undefined when Codex reported none. */
  take(): Record<string, number> | undefined {
    if (this.latest.size === 0) return undefined;
    let used = NO_TOKENS;
    for (const [threadId, total] of this.latest) {
      used = plus(used, minus(total, this.counted.get(threadId) ?? total));
      this.counted.set(threadId, total);
    }
    this.latest.clear();
    return {
      cacheCreationInputTokens: used.cacheWriteInput,
      cacheReadInputTokens: used.cachedInput,
      // The ledger keeps cache reads, cache writes and plain input apart; Codex's input has all three.
      inputTokens: Math.max(0, used.input - used.cachedInput - used.cacheWriteInput),
      outputTokens: used.output,
      reasoningOutputTokens: used.reasoningOutput,
      totalTokens: used.total,
    };
  }
}

function tokenCounts(usage: Record<string, unknown> | undefined): CodexTokenCounts | undefined {
  if (!usage) return undefined;
  const input = count(usage, 'inputTokens', 'input_tokens');
  const output = count(usage, 'outputTokens', 'output_tokens');
  const total = count(usage, 'totalTokens', 'total_tokens');
  if (input === undefined && output === undefined && total === undefined) return undefined;
  return {
    cacheWriteInput: count(usage, 'cacheWriteInputTokens', 'cache_write_input_tokens') ?? 0,
    cachedInput: count(usage, 'cachedInputTokens', 'cached_input_tokens') ?? 0,
    input: input ?? 0,
    output: output ?? 0,
    reasoningOutput: count(usage, 'reasoningOutputTokens', 'reasoning_output_tokens') ?? 0,
    total: total ?? (input ?? 0) + (output ?? 0),
  };
}

function count(usage: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = numberField(usage, key);
    if (value !== undefined && Number.isFinite(value) && value >= 0) return value;
  }
  return undefined;
}

function plus(a: CodexTokenCounts, b: CodexTokenCounts): CodexTokenCounts {
  return {
    cacheWriteInput: a.cacheWriteInput + b.cacheWriteInput,
    cachedInput: a.cachedInput + b.cachedInput,
    input: a.input + b.input,
    output: a.output + b.output,
    reasoningOutput: a.reasoningOutput + b.reasoningOutput,
    total: a.total + b.total,
  };
}

/** A total that went down means Codex started counting again; nothing is owed for it. */
function minus(a: CodexTokenCounts, b: CodexTokenCounts): CodexTokenCounts {
  return {
    cacheWriteInput: Math.max(0, a.cacheWriteInput - b.cacheWriteInput),
    cachedInput: Math.max(0, a.cachedInput - b.cachedInput),
    input: Math.max(0, a.input - b.input),
    output: Math.max(0, a.output - b.output),
    reasoningOutput: Math.max(0, a.reasoningOutput - b.reasoningOutput),
    total: Math.max(0, a.total - b.total),
  };
}
