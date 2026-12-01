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

function mapper() {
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
  }, 'claude-code', { model: 'fable' });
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
