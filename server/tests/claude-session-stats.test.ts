import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { ProviderUsageInput } from '../../shared/agent-token-usage.js';
import { createClaudeJsonlActivityMapper } from '../providers/claude-events.js';
import { withAnimaHome } from './anima-home.js';

async function isolated(body: () => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'anima-claude-stats-'));
  try { await withAnimaHome(home, body); }
  finally { await rm(home, { recursive: true, force: true }); }
}

function mapper(model = 'fable', resumedSessionId?: string) {
  const stats: Record<string, unknown>[] = [];
  const usage: ProviderUsageInput[] = [];
  const m = createClaudeJsonlActivityMapper({
    async persistProviderSession() {},
    async recordAgentText() {},
    async recordEvent(event) { if (event['eventType'] === 'claude.session.stats') stats.push(event); },
    async recordOutput() {},
    async recordUsage(input) { usage.push(input); },
    async recordRuntime() {},
    async recordToolFailed() {},
    async recordToolStarted() {},
  }, 'claude-code', { model, ...(resumedSessionId ? { resumedSessionId } : {}) });
  const send = (...events: unknown[]) => m.accept(events.map((event) => JSON.stringify(event) + '\n').join(''));
  return { send, stats, usage };
}

const usage = { input_tokens: 10, output_tokens: 5 };
function assistant(model: string, parent: string | null = null) {
  return { type: 'assistant', session_id: 's', parent_tool_use_id: parent, message: { model, usage, content: [{ type: 'text', text: 'x' }] } };
}
function result(modelUsage: Record<string, unknown>) {
  return { type: 'result', subtype: 'success', session_id: 's', usage, modelUsage };
}
// What a resumed session on Fable reports: the model it ran on before comes first,
// and a subagent's model is listed too.
const sessionUsage = {
  'claude-opus-5-5': { contextWindow: 200_000, maxOutputTokens: 32_000, costUSD: 0.5 },
  'claude-fable-5-1[1m]': { contextWindow: 1_000_000, maxOutputTokens: 64_000, costUSD: 0.25 },
  'claude-fable-5-2[1m]': { contextWindow: 1_000_000, maxOutputTokens: 64_000, costUSD: 0.0625 },
  'claude-fable-5-2': { contextWindow: 400_000, maxOutputTokens: 64_000, costUSD: 0.125 },
};

test("a turn's stats are its own loop's model, not the session's first or a subagent's", async () => isolated(async () => {
  const { send, stats, usage: records } = mapper();
  await send(assistant('claude-fable-5-1'), assistant('claude-opus-5-5', 'toolu_agent'), result(sessionUsage));
  assert.deepEqual(
    { model: stats[0]?.['model'], contextWindow: stats[0]?.['contextWindow'], maxOutputTokens: stats[0]?.['maxOutputTokens'], cost: stats[0]?.['modelCostUsd'] },
    { model: 'claude-fable-5-1[1m]', contextWindow: 1_000_000, maxOutputTokens: 64_000, cost: 0.25 },
  );
  assert.equal(records[0]?.model, 'claude-fable-5-1[1m]');

  // The next turn on another model; an exact key wins over a variant one.
  await send(assistant('claude-fable-5-2'), result(sessionUsage));
  assert.equal(stats[1]?.['model'], 'claude-fable-5-2');
  assert.equal(stats[1]?.['contextWindow'], 400_000);
}));

test('a turn with no answer from its own loop takes no model from a session that used several', async () => isolated(async () => {
  const { send, stats, usage: records } = mapper();
  await send(assistant('claude-fable-5-2'), result(sessionUsage));
  // The last turn's model does not carry over, a subagent's or a made-up message's
  // does not count, and the CLI's usage list does not say which entry is this turn's.
  await send(assistant('claude-opus-5-5', 'toolu_agent'), assistant('<synthetic>'), result(sessionUsage));
  assert.equal(stats[1]?.['model'], undefined);
  assert.equal(stats[1]?.['contextWindow'], undefined);
  assert.equal(stats[1]?.['modelCostUsd'], undefined);
  assert.equal(records[1]?.model, 'fable');

  // One entry is the turn's.
  await send(result({ 'claude-fable-5-2': { contextWindow: 400_000 } }));
  assert.equal(stats[2]?.['model'], 'claude-fable-5-2');
  assert.equal(stats[2]?.['contextWindow'], 400_000);

  // The model the turn ran on, when the CLI's list lacks it.
  await send(assistant('claude-fable-5-3'), result(sessionUsage));
  assert.equal(stats[3]?.['model'], 'claude-fable-5-3');
  assert.equal(stats[3]?.['contextWindow'], undefined);
}));

// A session that ran on `claude-opus-4-6` and is resumed on `claude-opus-4-6[1m]`:
// answers name `claude-opus-4-6` either way, and `modelUsage` has both entries.
test("the variant the process's init names picks between a model's entries", async () => isolated(async () => {
  const resumed = {
    'claude-opus-4-6': { contextWindow: 200_000, costUSD: 0.5 },
    'claude-opus-4-6[1m]': { contextWindow: 1_000_000, costUSD: 0.25 },
  };
  const init = (model: string) => ({ type: 'system', subtype: 'init', session_id: 's', model });

  const longContext = mapper();
  // Only `init` names the process's model.
  const otherSystemLine = { type: 'system', subtype: 'status', session_id: 's', model: 'claude-opus-4-6' };
  await longContext.send(init('claude-opus-4-6[1m]'), otherSystemLine, assistant('claude-opus-4-6'), result(resumed));
  // A turn with no answer of its own takes the init model's entry.
  await longContext.send(result(resumed));
  assert.deepEqual(longContext.stats.map((stats) => [stats['model'], stats['contextWindow'], stats['modelCostUsd']]), [
    ['claude-opus-4-6[1m]', 1_000_000, 0.25],
    ['claude-opus-4-6[1m]', 1_000_000, 0.25],
  ]);
  assert.equal(longContext.usage[0]?.model, 'claude-opus-4-6[1m]');

  const plain = mapper();
  await plain.send(init('claude-opus-4-6'), assistant('claude-opus-4-6'), result(resumed));
  assert.deepEqual([plain.stats[0]?.['model'], plain.stats[0]?.['contextWindow']], ['claude-opus-4-6', 200_000]);

  // A later run on the same process sees no `init`: the model Anima runs it on decides.
  const laterRun = mapper('claude-opus-4-6[1m]');
  await laterRun.send(assistant('claude-opus-4-6'), result(resumed));
  await laterRun.send(result(resumed));
  assert.deepEqual(laterRun.stats.map((stats) => [stats['model'], stats['contextWindow']]), [
    ['claude-opus-4-6[1m]', 1_000_000],
    ['claude-opus-4-6[1m]', 1_000_000],
  ]);
  // With no entry for the process's variant, the plain id wins over another variant.
  const otherVariant = mapper('claude-opus-4-6[1m]');
  await otherVariant.send(assistant('claude-opus-4-6'), result({
    'claude-opus-4-6[2m]': { contextWindow: 2_000_000 },
    'claude-opus-4-6': { contextWindow: 200_000 },
  }));
  assert.equal(otherVariant.stats[0]?.['contextWindow'], 200_000);
  // The process's own `init` wins over what Anima asked for.
  const toldOtherwise = mapper('claude-opus-4-6[1m]');
  await toldOtherwise.send(init('claude-opus-4-6'), assistant('claude-opus-4-6'), result(resumed));
  assert.equal(toldOtherwise.stats[0]?.['contextWindow'], 200_000);

  // An alias names the variant too; a model the init does not name keeps its own entry.
  const alias = mapper();
  await alias.send(init('opus[1m]'), assistant('claude-opus-4-6'), result(resumed));
  await alias.send(assistant('claude-fable-5-2'), result({ ...resumed, 'claude-fable-5-2': { contextWindow: 400_000 } }));
  assert.deepEqual(alias.stats.map((stats) => [stats['model'], stats['contextWindow']]), [
    ['claude-opus-4-6[1m]', 1_000_000],
    ['claude-fable-5-2', 400_000],
  ]);
}));

test("a result hands on what the whole session used, next to the turn's own usage", async () => isolated(async () => {
  const totals = {
    'claude-haiku-5-5': { inputTokens: 8, cacheReadInputTokens: 37_042, cacheCreationInputTokens: 19_023, outputTokens: 198, costUSD: 0.01 },
    'claude-opus-5-6': { inputTokens: 4, cacheReadInputTokens: 12_864, cacheCreationInputTokens: 13_512, outputTokens: 91, costUSD: 0.07 },
  };
  const started = mapper('haiku');
  await started.send(assistant('claude-haiku-5-5'), result(totals));
  assert.equal(started.usage[0]?.inputTokens, 10);
  assert.deepEqual(started.usage[0]?.sessionTotals, {
    models: {
      'claude-haiku-5-5': { inputTokens: 8, cacheReadInputTokens: 37_042, cacheCreationInputTokens: 19_023, outputTokens: 198 },
      'claude-opus-5-6': { inputTokens: 4, cacheReadInputTokens: 12_864, cacheCreationInputTokens: 13_512, outputTokens: 91 },
    },
    resumed: false,
    sessionId: 's',
  });

  const resumed = mapper('haiku', 's');
  await resumed.send(result(totals));
  assert.equal(resumed.usage[0]?.sessionTotals?.resumed, true);
  // The session to resume was gone, and Claude Code started another.
  const replaced = mapper('haiku', 'gone');
  await replaced.send(result(totals));
  assert.equal(replaced.usage[0]?.sessionTotals?.resumed, false);

  // A list without token counts says nothing about the session.
  await started.send(result(sessionUsage));
  assert.equal(started.usage[1]?.sessionTotals, undefined);
}));
