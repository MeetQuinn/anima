import { createHash } from 'node:crypto';

import { DateTime } from 'luxon';

import {
  EMPTY_TOKEN_USAGE_TOTALS,
  type AgentTokenUsageDay,
  type AgentTokenUsageReport,
  type AgentTokenUsageSummary,
  type ProviderModelTotals,
  type ProviderSessionTotals,
  type ProviderUsageInput,
  type TokenUsageTotals,
} from '../../shared/agent-token-usage.js';
import { nowIso } from '../ids.js';
import { defaultAgentRegistryService } from '../agents/agent.service.js';
import {
  AgentTokenUsageStore,
  type StoredProviderUsage,
  type StoredUsageCounts,
} from '../storage/schema/agent-token-usage.store.js';
import { localDateReader } from './local-date.js';

export class AgentTokenUsageService {
  constructor(
    private readonly agentId: string,
    private readonly store = new AgentTokenUsageStore(agentId),
  ) {}

  initialize(startedAt = nowIso()): Promise<{ coverageStartedAt?: string }> {
    return this.store.initialize(startedAt);
  }

  async record(itemId: string, runtimeKind: string, usage: ProviderUsageInput): Promise<{ inserted: boolean }> {
    const occurredAt = validIso(usage.occurredAt) ?? nowIso();
    await this.store.initialize(occurredAt);
    const toRecord = (part: ProviderUsageInput): StoredProviderUsage => {
      const normalized = normalizedUsage(part);
      const eventId = createHash('sha256')
        .update(`${this.agentId}\0${itemId}\0${runtimeKind}\0${part.sourceId}`)
        .digest('hex');
      return {
        ...normalized,
        ...(usage.accountId ? { accountId: usage.accountId } : {}),
        eventId,
        itemId,
        ...(part.model ? { model: part.model } : {}),
        occurredAt,
        runtimeKind,
        status: hasReportedUsage(normalized) ? 'reported' : 'unavailable',
      };
    };
    const totals = usage.sessionTotals;
    if (!totals) return this.store.insert(toRecord(usage));
    return this.store.insertSince(totals, (previous) => usageSinceLastTotals(usage, totals, previous).map(toRecord));
  }

  async summary(input: {
    agentName: string;
    from: string;
    through: string;
    timezone: string;
  }): Promise<AgentTokenUsageSummary> {
    const range = utcRange(input.from, input.through, input.timezone);
    const { coverageStartedAt, records } = await this.store.listBetween(range.fromUtc, range.throughUtc);
    return summarizeAgent(this.agentId, input.agentName, coverageStartedAt, records, input.timezone);
  }
}

export function agentTokenUsageServiceForAgent(agentId: string): AgentTokenUsageService {
  return new AgentTokenUsageService(agentId);
}

export async function agentTokenUsageReport(input: {
  agentId?: string;
  from: string;
  through: string;
  timezone: string;
}): Promise<AgentTokenUsageReport> {
  const agents = await defaultAgentRegistryService.listAgentConfigs();
  const selected = input.agentId ? agents.filter((agent) => agent.id === input.agentId) : agents;
  if (input.agentId && selected.length === 0) throw new Error(`Agent not found: ${input.agentId}`);
  const summaries = await Promise.all(selected.map(async (agent) => {
    const summary = await agentTokenUsageServiceForAgent(agent.id).summary({
      agentName: agent.profile.displayName,
      from: input.from,
      through: input.through,
      timezone: input.timezone,
    });
    const avatarUrl = configuredAgentAvatarUrl(agent);
    return avatarUrl ? { ...summary, avatarUrl } : summary;
  }));
  const totals = summaries.reduce<TokenUsageTotals>(addSummary, { ...EMPTY_TOKEN_USAGE_TOTALS });
  return {
    ...totals,
    agents: summaries,
    from: input.from,
    reportedRuns: summaries.reduce((sum, summary) => sum + summary.reportedRuns, 0),
    through: input.through,
    timezone: input.timezone,
    unknownRuns: summaries.reduce((sum, summary) => sum + summary.unknownRuns, 0),
  };
}

function configuredAgentAvatarUrl(agent: {
  feishu?: { avatarUrl?: string; connected?: boolean };
  slack?: { avatarUrl?: string; connected?: boolean };
}): string | undefined {
  if (agent.feishu?.connected && agent.feishu.avatarUrl) return agent.feishu.avatarUrl;
  if (agent.slack?.connected && agent.slack.avatarUrl) return agent.slack.avatarUrl;
  return agent.slack?.avatarUrl || agent.feishu?.avatarUrl;
}

function normalizedUsage(usage: ProviderUsageInput): Omit<StoredProviderUsage,
  'eventId' | 'itemId' | 'occurredAt' | 'runtimeKind' | 'status' | 'model' | 'accountId'> {
  const inputTokens = tokenCount(usage.inputTokens);
  const cacheReadInputTokens = tokenCount(usage.cacheReadInputTokens);
  const cacheCreationInputTokens = tokenCount(usage.cacheCreationInputTokens);
  const outputTokens = tokenCount(usage.outputTokens);
  const reasoningOutputTokens = tokenCount(usage.reasoningOutputTokens);
  const suppliedTotal = tokenCount(usage.totalTokens);
  const parts = [inputTokens, cacheReadInputTokens, cacheCreationInputTokens, outputTokens]
    .filter((value): value is number => value !== undefined);
  const totalTokens = suppliedTotal ?? (parts.length > 0 ? parts.reduce((sum, value) => sum + value, 0) : undefined);
  return {
    ...(cacheCreationInputTokens !== undefined ? { cacheCreationInputTokens } : {}),
    ...(cacheReadInputTokens !== undefined ? { cacheReadInputTokens } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };
}

/**
 * A run's usage as how far the session's totals moved since the ledger last saw
 * them, one part per model. A run's own counts leave out its subagents, its
 * compactions, and a run before it that was cut short; the totals have them all.
 *
 * The run's own counts stand in when the totals can't say what is new: the first
 * time a session with earlier runs is seen, and when the provider was killed and
 * came back with older totals. The totals then moved by less than the run used.
 */
function usageSinceLastTotals(
  usage: ProviderUsageInput,
  totals: ProviderSessionTotals,
  previous: ProviderSessionTotals['models'] | undefined,
): ProviderUsageInput[] {
  if (!previous && totals.resumed) return [usage];
  const moved = Object.entries(totals.models).map(([model, total]) => ({
    model,
    ...mapTotals((field) => total[field] - (previous?.[model]?.[field] ?? 0)),
  }));
  const used = moved.filter((part) => MODEL_TOTAL_FIELDS.some((field) => part[field] !== 0));
  if (used.length === 0) {
    // Every model call moves the totals, so a run with counts of its own was
    // recorded before. One without failed before its first call: still a run.
    return MODEL_TOTAL_FIELDS.some((field) => usage[field]) ? [] : [usage];
  }
  const fellBack = MODEL_TOTAL_FIELDS.some((field) =>
    used.some((part) => part[field] < 0)
    || used.reduce((sum, part) => sum + part[field], 0) < (usage[field] ?? 0));
  if (fellBack) return [usage];
  return used.map((part) => ({ ...part, sourceId: `${usage.sourceId}:${part.model}` }));
}

const MODEL_TOTAL_FIELDS = [
  'inputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens', 'outputTokens',
] as const satisfies ReadonlyArray<keyof ProviderModelTotals>;

function mapTotals(value: (field: keyof ProviderModelTotals) => number): ProviderModelTotals {
  return {
    cacheCreationInputTokens: value('cacheCreationInputTokens'),
    cacheReadInputTokens: value('cacheReadInputTokens'),
    inputTokens: value('inputTokens'),
    outputTokens: value('outputTokens'),
  };
}

function summarizeAgent(
  agentId: string,
  agentName: string,
  coverageStartedAt: string | undefined,
  records: StoredUsageCounts[],
  timezone: string,
): AgentTokenUsageSummary {
  const localDate = localDateReader(timezone);
  const days = new Map<string, AgentTokenUsageDay>();
  // A run has a record per model it used, all with the run's time.
  const runs = new Set<string>();
  for (const record of records) {
    const date = localDate(record.occurredAt);
    if (!date) continue;
    const day = days.get(date) ?? {
      ...EMPTY_TOKEN_USAGE_TOTALS,
      date,
      reportedRuns: 0,
      unknownRuns: 0,
    };
    if (!runs.has(record.occurredAt)) {
      runs.add(record.occurredAt);
      if (record.status === 'reported') day.reportedRuns += 1;
      else day.unknownRuns += 1;
    }
    addRecord(day, record);
    days.set(date, day);
  }
  const sortedDays = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
  const totals = sortedDays.reduce<TokenUsageTotals>(addSummary, { ...EMPTY_TOKEN_USAGE_TOTALS });
  return {
    ...totals,
    agentId,
    agentName,
    ...(coverageStartedAt ? { coverageStartedAt } : {}),
    days: sortedDays,
    reportedRuns: sortedDays.reduce((sum, day) => sum + day.reportedRuns, 0),
    unknownRuns: sortedDays.reduce((sum, day) => sum + day.unknownRuns, 0),
  };
}

function addRecord(target: TokenUsageTotals, record: StoredUsageCounts): void {
  target.cacheCreationInputTokens += record.cacheCreationInputTokens ?? 0;
  target.cacheReadInputTokens += record.cacheReadInputTokens ?? 0;
  target.inputTokens += record.inputTokens ?? 0;
  target.outputTokens += record.outputTokens ?? 0;
  target.reasoningOutputTokens += record.reasoningOutputTokens ?? 0;
  target.totalTokens += record.totalTokens ?? 0;
}

function addSummary<T extends TokenUsageTotals>(target: TokenUsageTotals, current: T): TokenUsageTotals {
  return {
    cacheCreationInputTokens: target.cacheCreationInputTokens + current.cacheCreationInputTokens,
    cacheReadInputTokens: target.cacheReadInputTokens + current.cacheReadInputTokens,
    inputTokens: target.inputTokens + current.inputTokens,
    outputTokens: target.outputTokens + current.outputTokens,
    reasoningOutputTokens: target.reasoningOutputTokens + current.reasoningOutputTokens,
    totalTokens: target.totalTokens + current.totalTokens,
  };
}

function hasReportedUsage(usage: ReturnType<typeof normalizedUsage>): boolean {
  return Object.values(usage).some((value) => typeof value === 'number');
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function validIso(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const parsed = DateTime.fromISO(value, { setZone: true });
  return parsed.isValid ? parsed.toUTC().toISO() ?? undefined : undefined;
}

function utcRange(from: string, through: string, timezone: string): { fromUtc: string; throughUtc: string } {
  const start = DateTime.fromISO(from, { zone: timezone }).startOf('day');
  const end = DateTime.fromISO(through, { zone: timezone }).endOf('day');
  if (!start.isValid || !end.isValid || start > end) throw new Error('Invalid token usage range');
  return {
    fromUtc: start.toUTC().toISO()!,
    throughUtc: end.toUTC().toISO()!,
  };
}
