import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import { DateTime } from 'luxon';

import type { ProviderUsageInput } from '../../shared/agent-token-usage.js';
import { providerUsageFromStats } from '../providers/provider-usage.js';
import { agentTokenUsageReport, agentTokenUsageServiceForAgent } from '../usage/agent-token-usage.service.js';
import { localDateReader } from '../usage/local-date.js';
import { registerAgentTokenUsageRoutes } from '../web/agent-token-usage-routes.js';
import { registerErrorHandler } from '../web/http.js';
import { defaultAgentConfig, withTempAnimaHome, writeAgentConfigs } from './helpers/harness.js';

test('agent token usage is idempotent and grouped in the requested timezone', async () => {
  await withTempAnimaHome(async (stateDir) => {
    const agent = defaultAgentConfig('anima');
    await writeAgentConfigs(stateDir, [{
      ...agent,
      slack: { ...agent.slack, avatarUrl: 'https://avatars.example/anima.png' },
    }]);
    const usage = agentTokenUsageServiceForAgent('anima');
    await usage.initialize('2026-08-01T00:00:00.000Z');

    const first = await usage.record('item-1', 'claude-code', {
      cacheReadInputTokens: 20,
      inputTokens: 10,
      model: 'claude-opus-4-8',
      occurredAt: '2026-08-02T15:59:00.000Z',
      outputTokens: 5,
      reasoningOutputTokens: 3,
      sourceId: 'session-1:result:1',
    });
    const duplicate = await usage.record('item-1', 'claude-code', {
      cacheReadInputTokens: 20,
      inputTokens: 10,
      occurredAt: '2026-08-02T15:59:00.000Z',
      outputTokens: 5,
      reasoningOutputTokens: 3,
      sourceId: 'session-1:result:1',
    });
    await usage.record('item-2', 'codex-cli', {
      occurredAt: '2026-08-02T16:01:00.000Z',
      sourceId: 'thread-1:turn-2',
      totalTokens: 7,
    });
    await usage.record('item-3', 'kimi-cli', {
      occurredAt: '2026-08-02T16:02:00.000Z',
      sourceId: 'session-2:prompt:1',
    });

    assert.equal(first.inserted, true);
    assert.equal(duplicate.inserted, false);

    const report = await agentTokenUsageReport({
      agentId: 'anima',
      from: '2026-08-02',
      through: '2026-08-03',
      timezone: 'Asia/Shanghai',
    });
    assert.equal(report.agents.length, 1);
    assert.equal(report.totalTokens, 42);
    assert.equal(report.outputTokens, 5);
    assert.equal(report.reasoningOutputTokens, 3);
    assert.equal(report.reportedRuns, 2);
    assert.equal(report.unknownRuns, 1);
    assert.equal(report.agents[0]?.coverageStartedAt, '2026-08-01T00:00:00.000Z');
    assert.equal(report.agents[0]?.avatarUrl, 'https://avatars.example/anima.png');
    assert.deepEqual(
      report.agents[0]?.days.map((day) => ({
        date: day.date,
        reportedRuns: day.reportedRuns,
        totalTokens: day.totalTokens,
        unknownRuns: day.unknownRuns,
      })),
      [
        { date: '2026-08-02', reportedRuns: 1, totalTokens: 35, unknownRuns: 0 },
        { date: '2026-08-03', reportedRuns: 1, totalTokens: 7, unknownRuns: 1 },
      ],
    );
  });
});

test('reasoning tokens remain an output subset rather than inflating totals', async () => {
  await withTempAnimaHome(async (stateDir) => {
    await writeAgentConfigs(stateDir);
    const usage = agentTokenUsageServiceForAgent('anima');
    await usage.record('item-1', 'codex-cli', {
      inputTokens: 100,
      occurredAt: '2026-08-04T00:00:00.000Z',
      outputTokens: 20,
      reasoningOutputTokens: 15,
      sourceId: 'turn-1',
    });
    const report = await agentTokenUsageReport({
      from: '2026-08-04',
      through: '2026-08-04',
      timezone: 'UTC',
    });
    assert.equal(report.totalTokens, 120);
    assert.equal(report.reasoningOutputTokens, 15);
  });
});

test('a late provider usage payload upgrades the same unknown run', async () => {
  await withTempAnimaHome(async (stateDir) => {
    await writeAgentConfigs(stateDir);
    const usage = agentTokenUsageServiceForAgent('anima');
    await usage.record('item-1', 'codex-cli', {
      occurredAt: '2026-08-04T00:00:00.000Z',
      sourceId: 'thread-1:turn-1',
    });
    const upgraded = await usage.record('item-1', 'codex-cli', {
      occurredAt: '2026-08-04T00:00:01.000Z',
      sourceId: 'thread-1:turn-1',
      totalTokens: 42,
    });
    assert.equal(upgraded.inserted, true);
    const report = await agentTokenUsageReport({
      from: '2026-08-04',
      through: '2026-08-04',
      timezone: 'UTC',
    });
    assert.equal(report.totalTokens, 42);
    assert.equal(report.reportedRuns, 1);
    assert.equal(report.unknownRuns, 0);
  });
});

type Counts = [input: number, cacheRead: number, cacheCreation: number, output: number];

function counts([inputTokens, cacheReadInputTokens, cacheCreationInputTokens, outputTokens]: Counts) {
  return { inputTokens, cacheReadInputTokens, cacheCreationInputTokens, outputTokens };
}

const sum = (parts: Counts[]) => parts.flat().reduce((total, value) => total + value, 0);

/** Records the runs of one Claude Code session, one second apart, and reads back the usage. */
async function recordSession(
  runs: Array<{ own: Counts; session: Record<string, Counts>; resumed?: boolean }>,
) {
  await writeAgentConfigs(process.env['ANIMA_HOME']!);
  const usage = agentTokenUsageServiceForAgent('anima');
  const read = () => agentTokenUsageReport({ from: '2026-08-04', through: '2026-08-04', timezone: 'UTC' });
  const added: number[] = [];
  for (const [index, run] of runs.entries()) {
    const before = (await read()).totalTokens;
    const input: ProviderUsageInput = {
      ...counts(run.own),
      model: 'claude-haiku-5-5',
      occurredAt: `2026-08-04T00:00:0${index}.000Z`,
      sessionTotals: {
        models: Object.fromEntries(Object.entries(run.session).map(([model, total]) => [model, counts(total)])),
        resumed: run.resumed ?? true,
        sessionId: 'session-1',
      },
      sourceId: `result-${index}`,
    };
    await usage.record(`item-${index}`, 'claude-code', input);
    // The same result again adds nothing.
    await usage.record(`item-${index}`, 'claude-code', input);
    added.push((await read()).totalTokens - before);
  }
  return { added, report: await read() };
}

// The numbers are from a real session: `own` is a result's `usage`, `session` its `modelUsage`.
test('a run counts everything its session used, per model: subagents, compaction and a run cut short', async () => {
  await withTempAnimaHome(async () => {
    const { added, report } = await recordSession([
      { own: [2, 0, 18_488, 3], session: { haiku: [2, 0, 18_488, 3] }, resumed: false },
      // One subagent, on another model.
      { own: [6, 37_042, 535, 195], session: { haiku: [8, 37_042, 19_023, 198], opus: [4, 12_864, 13_512, 91] } },
      // The run before was cut short and left no result; its usage is in the totals.
      { own: [4, 20_321, 14, 3], session: { haiku: [18, 75_187, 19_758, 448], opus: [4, 12_864, 13_512, 91] } },
      // A compaction: nothing in the result's own usage.
      { own: [0, 0, 0, 0], session: { haiku: [1_913, 94_424, 19_872, 1_423], opus: [4, 12_864, 13_512, 91] } },
      // It failed before any model call.
      { own: [0, 0, 0, 0], session: { haiku: [1_913, 94_424, 19_872, 1_423], opus: [4, 12_864, 13_512, 91] } },
    ]);
    assert.deepEqual(added, [
      sum([[2, 0, 18_488, 3]]),
      sum([[6, 37_042, 535, 195], [4, 12_864, 13_512, 91]]),
      sum([[10, 38_145, 735, 250]]),
      sum([[1_895, 19_237, 114, 975]]),
      0,
    ]);
    assert.equal(report.totalTokens, sum([[1_913, 94_424, 19_872, 1_423], [4, 12_864, 13_512, 91]]));
    // Two models in one run are still one run, and so is a run without tokens.
    assert.equal(report.reportedRuns, 5);
  });
});

test("a run counts its own usage when the session's totals can't say what is new", async () => {
  await withTempAnimaHome(async () => {
    const { added } = await recordSession([
      // The ledger has not seen this session, and earlier runs are in its totals.
      { own: [6, 700, 50, 20], session: { haiku: [900, 90_000, 9_000, 4_000], opus: [40, 80_000, 7_000, 900] } },
      { own: [2, 100, 10, 5], session: { haiku: [902, 90_100, 9_010, 4_005], opus: [44, 80_500, 7_100, 950] } },
      // Claude Code was killed and came back with older totals: lower than before,
      { own: [2, 200, 10, 5], session: { haiku: [802, 80_200, 8_010, 3_005], opus: [40, 80_000, 7_000, 900] } },
      // or higher again by less than the run used.
      { own: [2, 20_000, 10, 5], session: { haiku: [812, 90_200, 8_110, 3_105], opus: [40, 80_000, 7_000, 900] } },
      // From there on the totals count again.
      { own: [1, 10, 1, 1], session: { haiku: [813, 90_210, 8_111, 3_106], opus: [41, 80_010, 7_001, 901] } },
    ]);
    assert.deepEqual(added, [
      776,
      sum([[2, 100, 10, 5], [4, 500, 100, 50]]),
      217,
      20_017,
      sum([[1, 10, 1, 1], [1, 10, 1, 1]]),
    ]);
  });
});

test('provider usage normalizes ACP aliases without treating context occupancy as usage', () => {
  assert.deepEqual(
    providerUsageFromStats('prompt-1', {
      cacheWriteInputTokens: 17,
      currentContextTokens: 99_999,
      inputTokens: 11,
      outputTokens: 5,
      reasoningTokens: 3,
    }),
    {
      cacheCreationInputTokens: 17,
      cacheReadInputTokens: undefined,
      inputTokens: 11,
      outputTokens: 5,
      reasoningOutputTokens: 3,
      sourceId: 'prompt-1',
      totalTokens: undefined,
    },
  );
});

test('token usage API validates the local-day range and returns an agent-scoped report', async () => {
  await withTempAnimaHome(async (stateDir) => {
    await writeAgentConfigs(stateDir);
    await agentTokenUsageServiceForAgent('anima').record('item-1', 'claude-code', {
      occurredAt: '2026-08-03T23:30:00.000Z',
      sourceId: 'result-1',
      totalTokens: 42,
    });
    const fastify = Fastify({ logger: false });
    registerErrorHandler(fastify);
    registerAgentTokenUsageRoutes(fastify);
    try {
      const response = await fastify.inject({
        method: 'GET',
        url: '/api/agent-token-usage?agentId=anima&from=2026-08-04&through=2026-08-04&timezone=Asia%2FShanghai',
      });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().totalTokens, 42);
      assert.equal(response.json().agents[0].days[0].date, '2026-08-04');

      const invalidZone = await fastify.inject({
        method: 'GET',
        url: '/api/agent-token-usage?timezone=not-a-zone',
      });
      assert.equal(invalidZone.statusCode, 400);

      const unknownAgent = await fastify.inject({
        method: 'GET',
        url: '/api/agent-token-usage?agentId=missing',
      });
      assert.equal(unknownAgent.statusCode, 404);
    } finally {
      await fastify.close();
    }
  });
});

test('local dates match Luxon in every zone, around each local midnight', () => {
  const luxonDate = (iso: string, timezone: string) =>
    DateTime.fromISO(iso, { setZone: true }).setZone(timezone).toISODate();
  const zones = [
    ...Intl.supportedValuesOf('timeZone'),
    'Asia/Calcutta',
    'UTC',
    'utc',
    'UTC+3',
    'UTC-9:30',
    'system',
    'not-a-zone',
  ];
  // Local midnights through both 2026 offset-change seasons, and in 1900, when
  // many zones kept local mean time (offsets with seconds). In a zone that skips
  // midnight, startOf('day') is the day's first instant.
  const days = [
    ...Array.from({ length: 3 }, (_, i) => DateTime.utc(1900, 1, 1).plus({ days: i })),
    ...Array.from({ length: 50 }, (_, i) => DateTime.utc(2026, 3, 1).plus({ days: i })),
    ...Array.from({ length: 50 }, (_, i) => DateTime.utc(2026, 9, 15).plus({ days: i })),
  ];
  const fixed = [
    // Fallback: not in toISOString form, or not a time.
    '2026-03-08T01:59:59-05:00',
    '2026-03-08T07:00:00Z',
    '2026-03-08T06:59:59.999+00:00',
    '2026-02-30T00:00:00.000Z',
    'not a time',
    '',
    // Fallback: within 2^29 ms of 1970.
    '1970-01-01T00:44:30.000Z',
    '1970-01-07T05:00:00.000Z',
    // Years the fast path cannot write in four digits. Intl shows year -1000
    // (1001 BC) as 1001, with no era.
    '-001000-06-15T12:00:00.000Z',
    '+010000-01-01T00:00:00.000Z',
    '0999-12-31T23:59:59.999Z',
    '1000-01-01T00:00:00.000Z',
    '0000-01-01T00:00:00.000Z',
    '9999-12-31T23:59:59.999Z',
    // Monrovia's local midnight in 1960, at -0:44:30.
    '1960-06-15T00:44:30.000Z',
  ];
  let compared = 0;
  for (const timezone of zones) {
    const localDate = localDateReader(timezone);
    const instants = [...fixed];
    for (const day of days) {
      const midnight = DateTime.fromObject(
        { year: day.year, month: day.month, day: day.day },
        { zone: timezone },
      ).startOf('day');
      if (!midnight.isValid) continue;
      for (const delta of [-1, 0, 1]) instants.push(new Date(midnight.toMillis() + delta).toISOString());
    }
    for (const iso of instants) {
      assert.equal(localDate(iso), luxonDate(iso, timezone), `${timezone} ${iso}`);
      compared += 1;
    }
  }
  assert.ok(compared > 100_000);
});
