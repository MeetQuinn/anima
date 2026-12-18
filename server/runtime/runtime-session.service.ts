import type { Activity } from '../../shared/activity.js';
import type { InboxItem } from '../../shared/inbox.js';
import type { ProviderSessionStatsSummary } from '../../shared/snapshot.js';
import { nowIso } from '../ids.js';
import { numberField, stringField } from '../json.js';
import { AgentUsageStore, type AgentUsage } from '../storage/schema/agent-usage.store.js';
import {
  SessionStore,
  currentProviderSessionStartedAt,
  type ArchivedProviderSession,
  type ProviderSession,
  type Session,
} from '../storage/schema/session.store.js';
import { activitiesTaggedToItem } from './item-activities.js';
import { antigravityContextLimitFor, antigravityGaugeLimitFor } from '../providers/antigravity-launch.js';
import { claudeAutoCompactWindowFor } from '../providers/claude-launch.js';
import { codexAutoCompactTokenLimitFor } from '../providers/codex.js';
import type { ProviderSessionRecord } from '../providers/contract.js';

export type { ProviderSession, Session };

export interface RecoveredProviderSession {
  archived: ArchivedProviderSession;
  session: Session;
}

export interface ContextLimitRotation extends RecoveredProviderSession {
  contextLimit: number;
  currentContextTokens: number;
}

export class RuntimeSessionService {
  constructor(
    private readonly agentId: string,
    private readonly sessionStore: SessionStore = new SessionStore(agentId),
    private readonly usageStore: AgentUsageStore = new AgentUsageStore(agentId),
  ) {}

  async upsertPrimarySession(): Promise<Session> {
    const existing = await this.sessionStore.read();
    const now = nowIso();
    if (!existing) {
      const session: Session = { createdAt: now, currentStartedAt: now, updatedAt: now };
      await this.sessionStore.write(session);
      return session;
    }
    const updated = await this.sessionStore.update((session) => {
      if (!session) return undefined;
      return {
        ...session,
        currentStartedAt: session.currentStartedAt ?? currentProviderSessionStartedAt(session),
        updatedAt: now,
      };
    });
    return updated ?? existing;
  }

  async persistProviderSession(kind: string, session: ProviderSessionRecord): Promise<Session | undefined> {
    let updatedSession: Session | undefined;
    await this.sessionStore.update((stateSession) => {
      if (!stateSession) return undefined;
      const archivedProviderSessions = stateSession.archived ?? [];
      if (
        archivedProviderSessions.some(
          (archivedSession) => archivedSession.kind === kind && archivedSession.id === session.id,
        )
      ) {
        updatedSession = stateSession;
        return stateSession;
      }
      const updatedAt = nowIso();
      const previous = stateSession.current;
      const startedAt = previous?.kind === kind && previous.id === session.id ? previous.startedAt : updatedAt;
      const nextSession: ProviderSession = {
        ...session,
        kind,
        ...(startedAt ? { startedAt } : {}),
        updatedAt,
      };
      updatedSession = {
        ...stateSession,
        current: nextSession,
        currentStartedAt: stateSession.currentStartedAt ?? currentProviderSessionStartedAt(stateSession),
        updatedAt,
      };
      return updatedSession;
    });
    return updatedSession;
  }

  async archiveCorruptProviderSession(
    kind: string,
    providerSessionId: string,
    note: string,
  ): Promise<RecoveredProviderSession | undefined> {
    return this.archiveCurrentProviderSession(kind, (current) => (current.id === providerSessionId ? note : undefined));
  }

  /** Whether the current provider session's last turn left its context at or over the limit. */
  async providerSessionAtContextLimit(
    kind: string,
    runtimeEnv: Record<string, string> | undefined,
  ): Promise<boolean> {
    const session = await this.sessionStore.read();
    return session?.current?.kind === kind && contextLimitReached(kind, runtimeEnv, session) !== undefined;
  }

  /**
   * Archives the provider session once the context of its last turn has reached
   * the limit Anima keeps it under, so the next turn starts a new session. Only
   * `agy` has such a limit: its ACP server doesn't compact at a configured point.
   * The stats are the current session's own: archiving a session drops them, and
   * stats from before `currentStartedAt` are never recorded. `canLeave` is asked
   * last, under the session file's lock, so work the provider took up while this
   * waited for the lock keeps its session.
   */
  async archiveProviderSessionAtContextLimit(
    kind: string,
    runtimeEnv: Record<string, string> | undefined,
    canLeave: () => boolean = () => true,
  ): Promise<ContextLimitRotation | undefined> {
    let reached: ContextLimitReached | undefined;
    const recovered = await this.archiveCurrentProviderSession(kind, (_current, session) => {
      reached = contextLimitReached(kind, runtimeEnv, session);
      if (!reached || !canLeave()) return undefined;
      return `Context reached ${reached.currentContextTokens} of ${reached.contextLimit} tokens`;
    });
    return recovered && reached ? { ...recovered, ...reached } : undefined;
  }

  /**
   * Archives the current session of this provider when `noteFor` gives a note for
   * it, read and written under the session file's lock.
   */
  private async archiveCurrentProviderSession(
    kind: string,
    noteFor: (current: ProviderSession, session: Session) => string | undefined,
  ): Promise<RecoveredProviderSession | undefined> {
    const archivedAt = nowIso();
    let recovered: RecoveredProviderSession | undefined;
    await this.sessionStore.update((session) => {
      if (session?.current?.kind !== kind) return undefined;
      const note = noteFor(session.current, session);
      if (note === undefined) return undefined;
      const archived: ArchivedProviderSession = {
        ...session.current,
        archivedAt,
        archivedBy: 'recovery',
        note,
      };
      const { current: _current, latestProviderStats: _latestProviderStats, ...rest } = session;
      const updated: Session = {
        ...rest,
        archived: [
          archived,
          ...(session.archived ?? []).filter(
            (candidate) => candidate.kind !== archived.kind || candidate.id !== archived.id,
          ),
        ],
        currentStartedAt: archivedAt,
        updatedAt: archivedAt,
      };
      recovered = { archived, session: updated };
      return updated;
    });
    return recovered;
  }

  async updateRuntimeStats(
    runtimeKind: string,
    runtimeEnv: Record<string, string> | undefined,
    activity: Activity,
  ): Promise<Session | undefined> {
    let updated: Session | undefined;
    await this.sessionStore.update((session) => {
      if (!session) return undefined;
      const currentStartedAt = session.currentStartedAt ?? currentProviderSessionStartedAt(session);
      if (activity.createdAt < currentStartedAt || statsOfArchivedSession(session, runtimeKind, activity)) {
        updated = session.currentStartedAt ? session : { ...session, currentStartedAt };
        return updated;
      }

      const latestProviderStats = nextProviderSessionStats(
        session.latestProviderStats,
        activity,
        runtimeKind,
        runtimeEnv,
      );
      if (latestProviderStats === session.latestProviderStats && currentStartedAt === session.currentStartedAt) {
        updated = session;
        return updated;
      }
      updated = {
        ...session,
        currentStartedAt,
        ...(latestProviderStats ? { latestProviderStats } : {}),
        ...(latestProviderStats ? { updatedAt: maxIso(session.updatedAt, activity.createdAt) } : {}),
      };
      return updated;
    });
    return updated;
  }

  async readLifetimeTokens(): Promise<number | undefined> {
    const usage = await this.readUsage();
    return validTokenCount(usage.totalTokens);
  }

  async recordLifetimeTokenUsageForItem(item: InboxItem): Promise<number | undefined> {
    const activities = await activitiesTaggedToItem(this.agentId, item);
    if (!activities.some((activity) => activity.type === 'runtime.completed')) return undefined;

    const delta = tokenDeltaForActivities(activities);
    if (delta === undefined || delta <= 0) return undefined;

    const updatedAt = nowIso();
    const updated = await this.usageStore.update(async (current) => {
      const base = validTokenCount(current.totalTokens) !== undefined ? current : await this.readUsage();
      const totalTokens = (validTokenCount(base.totalTokens) ?? 0) + delta;
      return {
        totalTokens,
        updatedAt,
      };
    });
    const totalTokens = validTokenCount(updated.totalTokens);
    if (totalTokens !== undefined) {
      await this.sessionStore.update((session) =>
        session ? { ...session, lifetimeTokens: totalTokens, updatedAt } : undefined,
      );
    }
    return totalTokens;
  }

  private readUsage(): Promise<AgentUsage> {
    return this.usageStore.read();
  }
}

export function runtimeSessionServiceForAgent(agentId: string): RuntimeSessionService {
  return new RuntimeSessionService(agentId);
}

export function tokenDeltaForActivities(activities: Activity[]): number | undefined {
  const sessionStats = latestActivity(
    activities,
    (eventType) =>
      eventType === 'claude.session.stats'
      || eventType === 'codex.session.stats'
      || eventType === 'pi.session.stats',
  );
  if (sessionStats) return tokenDeltaFromPayload(sessionStats.payload);

  const acpStats = latestActivity(
    activities,
    (eventType) =>
      eventType === 'grok.context.stats'
      || eventType === 'kimi.context.stats'
      || eventType === 'opencode.context.stats'
      || eventType === 'antigravity.context.stats'
      || eventType === 'pi.context.stats',
  );
  return acpStats ? tokenDeltaFromPayload(acpStats.payload) : undefined;
}

function latestActivity(
  activities: Activity[],
  matches: (eventType: string | undefined) => boolean,
): Activity | undefined {
  let latest: Activity | undefined;
  for (const activity of activities) {
    const eventType = stringField(activity.payload, 'eventType');
    if (!matches(eventType)) continue;
    if (!latest || activity.createdAt > latest.createdAt) latest = activity;
  }
  return latest;
}

function tokenDeltaFromPayload(payload: Activity['payload']): number | undefined {
  const totalTokens = validTokenCount(numberField(payload, 'totalTokens'));
  if (totalTokens !== undefined) return totalTokens;

  const parts = [
    numberField(payload, 'inputTokens'),
    numberField(payload, 'cacheReadInputTokens'),
    numberField(payload, 'cacheCreationInputTokens'),
    numberField(payload, 'outputTokens'),
  ].filter((value): value is number => value !== undefined);
  if (parts.length === 0) return undefined;
  return parts.reduce((sum, value) => sum + value, 0);
}

function validTokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function nextProviderSessionStats(
  current: ProviderSessionStatsSummary | undefined,
  activity: Activity,
  runtimeKind: string,
  runtimeEnv: Record<string, string> | undefined,
): ProviderSessionStatsSummary | undefined {
  const statsPayload = providerSessionStatsPayload(activity.payload);
  if (statsPayload) return mergeSessionStats(current, activity, runtimeKind, runtimeEnv, statsPayload);

  const contextPayload = providerContextStatsPayload(activity.payload);
  if (contextPayload) return mergeContextStats(current, activity, runtimeKind, runtimeEnv, contextPayload);

  if (isCompletedCompactEvent(activity.payload)) {
    return mergeCompactionStats(current, activity, runtimeKind, runtimeEnv);
  }

  return current;
}

function mergeSessionStats(
  current: ProviderSessionStatsSummary | undefined,
  activity: Activity,
  runtimeKind: string,
  runtimeEnv: Record<string, string> | undefined,
  payload: Record<string, unknown>,
): ProviderSessionStatsSummary {
  const summary = providerSessionStatsSummary(activity, runtimeKind, payload);
  const eventType = stringField(payload, 'eventType');
  const usedTokens =
    eventType === 'grok.context.stats'
    || eventType === 'kimi.context.stats'
    || eventType === 'opencode.context.stats'
    || eventType === 'antigravity.context.stats'
      ? undefined
      : summary.usedTokens;
  const currentContextTokens =
    eventType === 'grok.context.stats'
      ? summary.currentContextTokens
      : summary.currentContextTokens ?? current?.currentContextTokens;
  const contextWindow = summary.contextWindow ?? current?.contextWindow;
  return providerStatsSummary({
    ...summary,
    autoCompactWindow: providerAutoCompactWindowFor(runtimeKind, runtimeEnv, contextWindow),
    contextWindow,
    currentContextTokens,
    sessionCompactionCount: current?.sessionCompactionCount,
    sessionTokenUsage: addOptional(current?.sessionTokenUsage, usedTokens),
  });
}

function mergeContextStats(
  current: ProviderSessionStatsSummary | undefined,
  activity: Activity,
  runtimeKind: string,
  runtimeEnv: Record<string, string> | undefined,
  payload: Record<string, unknown>,
): ProviderSessionStatsSummary {
  const keepProviderStatsStamp = hasProviderSessionStats(current);
  return providerStatsSummary({
    ...(current ?? {}),
    activityId: keepProviderStatsStamp ? current?.activityId : activity.activityId,
    autoCompactWindow: providerAutoCompactWindowFor(
      runtimeKind,
      runtimeEnv,
      numberField(payload, 'contextWindow') ?? current?.contextWindow,
    ),
    createdAt: keepProviderStatsStamp ? current?.createdAt : activity.createdAt,
    runtimeKind: stringField(payload, 'runtimeKind') ?? current?.runtimeKind ?? runtimeKind,
    contextWindow: numberField(payload, 'contextWindow') ?? current?.contextWindow,
    currentContextTokens: numberField(payload, 'currentContextTokens') ?? current?.currentContextTokens,
  });
}

function mergeCompactionStats(
  current: ProviderSessionStatsSummary | undefined,
  activity: Activity,
  runtimeKind: string,
  runtimeEnv: Record<string, string> | undefined,
): ProviderSessionStatsSummary {
  const keepProviderStatsStamp = hasProviderSessionStats(current);
  return providerStatsSummary({
    ...(current ?? {}),
    activityId: keepProviderStatsStamp ? current?.activityId : activity.activityId,
    autoCompactWindow: providerAutoCompactWindowFor(runtimeKind, runtimeEnv, current?.contextWindow),
    createdAt: keepProviderStatsStamp ? current?.createdAt : activity.createdAt,
    runtimeKind: stringField(activity.payload, 'runtimeKind') ?? current?.runtimeKind ?? runtimeKind,
    sessionCompactionCount: (current?.sessionCompactionCount ?? 0) + 1,
  });
}

function providerSessionStatsSummary(
  activity: Activity,
  runtimeKind: string,
  payload: Record<string, unknown>,
): ProviderSessionStatsSummary {
  const summary = providerStatsSummary({
    activityId: activity.activityId,
    cacheCreationInputTokens: numberField(payload, 'cacheCreationInputTokens'),
    cacheReadInputTokens: numberField(payload, 'cacheReadInputTokens'),
    contextWindow: numberField(payload, 'contextWindow'),
    createdAt: activity.createdAt,
    currentContextTokens: numberField(payload, 'currentContextTokens'),
    inputTokens: numberField(payload, 'inputTokens'),
    model: stringField(payload, 'model'),
    outputTokens: numberField(payload, 'outputTokens'),
    runtimeKind: stringField(payload, 'runtimeKind') ?? runtimeKind,
    serviceTier: stringField(payload, 'serviceTier'),
    terminalReason: stringField(payload, 'terminalReason'),
    totalTokens: numberField(payload, 'totalTokens'),
  });
  const usedTokens = providerUsedTokens(summary);
  return usedTokens !== undefined ? { ...summary, usedTokens } : summary;
}

/**
 * Where the gauge's limit is: the point a provider compacts at, or for `agy` with a
 * limit set, the point Anima starts a new session at (see antigravityGaugeLimitFor).
 */
function providerAutoCompactWindowFor(
  runtimeKind: string,
  runtimeEnv: Record<string, string> | undefined,
  contextWindow: number | undefined,
): number | undefined {
  if (runtimeKind === 'codex-cli') return codexAutoCompactTokenLimitFor(runtimeEnv);
  if (runtimeKind === 'antigravity-cli') return antigravityGaugeLimitFor(runtimeKind, runtimeEnv, contextWindow);
  return claudeAutoCompactWindowFor(runtimeKind, runtimeEnv);
}

/**
 * Stats a provider reports for a session Anima has archived, such as for a report
 * `agy` finishes there before an item moves on, are not the current session's.
 * Their activity stays on its item.
 */
function statsOfArchivedSession(session: Session, runtimeKind: string, activity: Activity): boolean {
  const providerSessionId = stringField(activity.payload, 'providerSessionId');
  return Boolean(providerSessionId)
    && (session.archived ?? []).some((archived) => archived.kind === runtimeKind && archived.id === providerSessionId);
}

interface ContextLimitReached {
  contextLimit: number;
  currentContextTokens: number;
}

function contextLimitReached(
  kind: string,
  runtimeEnv: Record<string, string> | undefined,
  session: Session,
): ContextLimitReached | undefined {
  const stats = session.latestProviderStats;
  if (stats?.runtimeKind !== kind) return undefined;
  const contextLimit = providerContextLimitFor(kind, runtimeEnv, stats.contextWindow);
  const currentContextTokens = stats.currentContextTokens;
  if (contextLimit === undefined || currentContextTokens === undefined) return undefined;
  return currentContextTokens >= contextLimit ? { contextLimit, currentContextTokens } : undefined;
}

/** The context limit Anima starts a new provider session at, for providers that need one. */
function providerContextLimitFor(
  runtimeKind: string,
  runtimeEnv: Record<string, string> | undefined,
  contextWindow: number | undefined,
): number | undefined {
  return antigravityContextLimitFor(runtimeKind, runtimeEnv, contextWindow);
}

function providerStatsSummary(value: Record<string, unknown>): ProviderSessionStatsSummary {
  return compact(value) as unknown as ProviderSessionStatsSummary;
}

function providerSessionStatsPayload(
  payload: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const eventType = stringField(payload, 'eventType');
  return eventType === 'claude.session.stats' ||
    eventType === 'codex.session.stats' ||
    eventType === 'grok.context.stats' ||
    eventType === 'kimi.context.stats' ||
    eventType === 'opencode.context.stats' ||
    eventType === 'antigravity.context.stats' ||
    eventType === 'pi.session.stats'
    ? payload
    : undefined;
}

function providerContextStatsPayload(
  payload: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const eventType = stringField(payload, 'eventType');
  return eventType === 'claude.context.stats' ||
    eventType === 'codex.context.stats' ||
    eventType === 'grok.context.stats' ||
    eventType === 'kimi.context.stats' ||
    eventType === 'opencode.context.stats' ||
    eventType === 'antigravity.context.stats' ||
    eventType === 'pi.context.stats'
    ? payload
    : undefined;
}

function isCompletedCompactEvent(payload: Record<string, unknown> | undefined): boolean {
  return stringField(payload, 'eventType')?.endsWith('.compact.completed') === true;
}

function providerUsedTokens(stats: ProviderSessionStatsSummary): number | undefined {
  if (stats.totalTokens !== undefined) return stats.totalTokens;
  const parts = [
    stats.inputTokens,
    stats.cacheReadInputTokens,
    stats.cacheCreationInputTokens,
    stats.outputTokens,
  ].filter((value): value is number => value !== undefined);
  return parts.length > 0 ? parts.reduce((sum, value) => sum + value, 0) : undefined;
}

function hasProviderSessionStats(stats: ProviderSessionStatsSummary | undefined): boolean {
  return Boolean(
    stats?.usedTokens !== undefined ||
    stats?.totalTokens !== undefined ||
    stats?.inputTokens !== undefined ||
    stats?.outputTokens !== undefined ||
    stats?.cacheReadInputTokens !== undefined ||
    stats?.cacheCreationInputTokens !== undefined ||
    stats?.model !== undefined ||
    stats?.serviceTier !== undefined ||
    stats?.terminalReason !== undefined,
  );
}

function addOptional(current: number | undefined, next: number | undefined): number | undefined {
  if (next === undefined) return current;
  return (current ?? 0) + next;
}

function maxIso(a: string, b: string): string {
  return a > b ? a : b;
}

function compact(obj: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined));
}
