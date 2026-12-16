import assert from 'node:assert/strict';
import test from 'node:test';
import { CodexTurnUsageMeter } from '../providers/codex-turn-usage.js';

/** One update in Codex's own counting: `input` includes `cached`, total is input plus output. */
function update(total: [number, number, number], last?: [number, number, number]): Record<string, unknown> {
  const counts = ([input, cached, output]: [number, number, number]) => ({
    cachedInputTokens: cached,
    inputTokens: input,
    outputTokens: output,
    reasoningOutputTokens: 0,
    totalTokens: input + output,
  });
  return { total: counts(total), ...(last ? { last: counts(last) } : {}) };
}

test('a run that makes several requests is charged for all of them', () => {
  const meter = new CodexTurnUsageMeter();
  // The thread had used 1000 input and 20 output before this process saw it.
  meter.accept('thread', update([3000, 1200, 50], [2000, 1000, 30]));
  meter.accept('thread', update([5500, 3200, 90], [2500, 2000, 40]));
  assert.deepEqual(meter.take(), {
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 3000,
    inputTokens: 1500,
    outputTokens: 70,
    reasoningOutputTokens: 0,
    totalTokens: 4570,
  });
});

test('the next run starts from where the last one was counted', () => {
  const meter = new CodexTurnUsageMeter();
  meter.accept('thread', update([3000, 1200, 50], [2000, 1000, 30]));
  meter.take();
  assert.equal(meter.take(), undefined);
  // A request between runs, such as a compaction, lands in the next run's record.
  meter.accept('thread', update([3400, 1500, 60], [400, 300, 10]));
  meter.accept('thread', update([4000, 2000, 70], [600, 500, 10]));
  assert.deepEqual(meter.take(), {
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 800,
    inputTokens: 200,
    outputTokens: 20,
    reasoningOutputTokens: 0,
    totalTokens: 1020,
  });
});

test('subagent threads add to the run that spawned them', () => {
  const meter = new CodexTurnUsageMeter();
  meter.accept('parent', update([1000, 0, 10], [1000, 0, 10]));
  meter.accept('child', update([400, 100, 5], [400, 100, 5]));
  meter.accept('parent', update([2100, 1000, 30], [1100, 1000, 20]));
  assert.deepEqual(meter.take(), {
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 1100,
    inputTokens: 1400,
    outputTokens: 35,
    reasoningOutputTokens: 0,
    totalTokens: 2535,
  });
});

test('a running total that restarts lower owes nothing for the drop', () => {
  const meter = new CodexTurnUsageMeter();
  meter.accept('thread', update([9000, 8000, 100], [1000, 900, 10]));
  meter.take();
  meter.accept('thread', update([500, 0, 5], [500, 0, 5]));
  assert.equal(meter.take()?.['totalTokens'], 0);
  meter.accept('thread', update([1200, 500, 15], [700, 500, 10]));
  assert.equal(meter.take()?.['totalTokens'], 710);
});

test('an update without a running total is not metered', () => {
  const meter = new CodexTurnUsageMeter();
  assert.equal(meter.accept('thread', { last: { inputTokens: 10, outputTokens: 1 } }), false);
  assert.equal(meter.accept('thread', undefined), false);
  assert.equal(meter.take(), undefined);
  // With no `last`, the first update only sets the starting point.
  assert.equal(meter.accept('thread', update([700, 0, 7])), true);
  assert.equal(meter.take()?.['totalTokens'], 0);
});

test('the update Codex replays on resume only says where the total stands', () => {
  const meter = new CodexTurnUsageMeter();
  // Resume: the earlier run's last request, replayed before the new turn starts.
  meter.accept('thread', update([100, 0, 10], [100, 0, 10]), 'restored');
  meter.accept('thread', update([300, 100, 30], [200, 100, 20]));
  assert.deepEqual(meter.take(), {
    cacheCreationInputTokens: 0,
    cacheReadInputTokens: 100,
    inputTokens: 100,
    outputTokens: 20,
    reasoningOutputTokens: 0,
    totalTokens: 220,
  });
});

test('a resumed thread with no replay still charges its first request', () => {
  const meter = new CodexTurnUsageMeter();
  meter.accept('thread', update([300, 100, 30], [200, 100, 20]));
  assert.equal(meter.take()?.['totalTokens'], 220);
});

test('a restored update for a thread already counted does not move the starting point', () => {
  const meter = new CodexTurnUsageMeter();
  meter.accept('thread', update([100, 0, 10], [100, 0, 10]));
  meter.take();
  // Between runs, such as a compaction: still owed to the next run.
  meter.accept('thread', update([150, 0, 15], [50, 0, 5]), 'restored');
  assert.equal(meter.take()?.['totalTokens'], 55);
});

test('a replayed old total that lands after a newer one does not replace it', () => {
  const meter = new CodexTurnUsageMeter();
  meter.accept('thread', update([300, 100, 30], [200, 100, 20]));
  meter.accept('thread', update([100, 0, 10], [100, 0, 10]), 'restored');
  assert.equal(meter.take()?.['totalTokens'], 220);
});

test('an update that arrives before the run knows its turn is held until the turn is named', () => {
  const meter = new CodexTurnUsageMeter();
  // The replay of the earlier turn and this turn's first request, both before turn/start answers.
  assert.equal(meter.accept('thread', update([100, 0, 10], [100, 0, 10]), 'unknown', 'turn-earlier'), true);
  assert.equal(meter.accept('thread', update([300, 100, 30], [200, 100, 20]), 'unknown', 'turn-new'), true);
  assert.equal(meter.take(), undefined);
  meter.settle('turn-new');
  assert.equal(meter.take()?.['totalTokens'], 220);
  // Settled once: nothing is left to count again.
  meter.settle('turn-new');
  assert.equal(meter.take(), undefined);
});

test('a held update that names another turn is only a starting point', () => {
  const meter = new CodexTurnUsageMeter();
  meter.accept('thread', update([100, 0, 10], [100, 0, 10]), 'unknown', 'turn-earlier');
  meter.settle('turn-new');
  assert.equal(meter.take()?.['totalTokens'], 0);
  meter.accept('thread', update([300, 100, 30], [200, 100, 20]));
  assert.equal(meter.take()?.['totalTokens'], 220);
});

test('an unknown update without a running total is not held', () => {
  const meter = new CodexTurnUsageMeter();
  assert.equal(meter.accept('thread', { last: { inputTokens: 5, outputTokens: 1 } }, 'unknown', 'turn-new'), false);
  meter.settle('turn-new');
  assert.equal(meter.take(), undefined);
});

test('cache writes are kept apart from plain input', () => {
  const meter = new CodexTurnUsageMeter();
  const counts = { cacheWriteInputTokens: 25, cachedInputTokens: 40, inputTokens: 100, outputTokens: 10, totalTokens: 110 };
  meter.accept('thread', { last: counts, total: counts });
  assert.deepEqual(meter.take(), {
    cacheCreationInputTokens: 25,
    cacheReadInputTokens: 40,
    inputTokens: 35,
    outputTokens: 10,
    reasoningOutputTokens: 0,
    totalTokens: 110,
  });
});
