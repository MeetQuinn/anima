import { join } from 'node:path';

import { z } from 'zod';

import { SLACK_CONNECTION_REASONS } from '../../shared/snapshot.js';
import { resolveAnimaHome } from '../anima-home.js';
import { ENDED_BACKGROUND_TASK_LIMIT, RUNNING_BACKGROUND_TASK_LIMIT } from '../providers/background-tasks.js';
import { JsonStore } from '../storage/json-store.js';
import { ensureDirectoryUnderRoot } from '../storage/write-root.js';
import type {
  AgentHealthReason,
  AgentHealthState,
  AgentRestartOutcome,
  AgentRestartStatusSummary,
  AgentRuntimeHandleSnapshot,
  AgentRuntimeHealthSummary,
  ProviderChildHealthSnapshot,
  ProviderWorkSnapshot,
} from '../../shared/snapshot.js';

const AGENT_HEALTH_FILE = 'agent-health-snapshots.json';

const AgentHealthStateSchema: z.ZodType<AgentHealthState> = z.enum([
  'degraded',
  'healthy',
  'starting',
  'unhealthy',
  'unknown',
]);

const AgentHealthReasonSchema: z.ZodType<AgentHealthReason> = z.enum([
  'provider_child_missing',
  'provider_child_exited',
  'provider_auth_failed',
  'provider_quota_exhausted',
  'provider_error',
  'provider_rate_limited',
  'stale_running_item',
  'restart_pending',
  'restart_failed',
  'start_failed',
]);

const AgentRestartOutcomeSchema: z.ZodType<AgentRestartOutcome> = z.enum([
  'pending',
  'recovered',
  'failed',
]);

const ProviderChildHealthSnapshotSchema: z.ZodType<ProviderChildHealthSnapshot> = z.object({
  alive: z.boolean(),
  command: z.string().min(1),
  exited: z.boolean(),
  exitedAt: z.string().min(1).optional(),
  exitCode: z.number().nullable().optional(),
  label: z.string().min(1),
  lastStderrAt: z.string().min(1).optional(),
  lastStdoutAt: z.string().min(1).optional(),
  pid: z.number().int().positive().optional(),
  signal: z.string().nullable().optional(),
  startedAt: z.string().min(1),
  stdinWritable: z.boolean(),
});

const ProviderWorkSnapshotSchema: z.ZodType<ProviderWorkSnapshot> = z.object({
  backgroundTaskCount: z.number().int().nonnegative().optional(),
  backgroundHookIds: z.array(z.string().min(1).max(128)).max(32).optional(),
  backgroundHookIdsTruncated: z.boolean().optional(),
  backgroundEvidence: z.object({
    snapshotReceivedAt: z.string().datetime().optional(),
    listedTaskIds: z.array(z.string().min(1).max(128)).max(32).optional(),
    ambientTaskIds: z.array(z.string().min(1).max(128)).max(32).optional(),
    listedTaskIdsTruncated: z.boolean().optional(),
    terminalNotifications: z.array(z.object({
      taskId: z.string().min(1).max(128),
      status: z.enum(['completed', 'failed', 'stopped']),
      receivedAt: z.string().datetime(),
    })).max(16),
  }).optional(),
  backgroundTasks: z.array(z.object({
    id: z.string().min(1).max(128),
    kind: z.enum(['hook', 'mcp', 'other', 'shell', 'subagent', 'workflow']),
    description: z.string().max(200),
    agentType: z.string().max(64).optional(),
    startedAt: z.string().datetime().optional(),
    endedAt: z.string().datetime().optional(),
    itemId: z.string().min(1).optional(),
    toolCallId: z.string().min(1).max(128).optional(),
    status: z.enum(['completed', 'failed', 'running', 'stopped']),
  })).max(RUNNING_BACKGROUND_TASK_LIMIT + ENDED_BACKGROUND_TASK_LIMIT).optional(),
  backgroundTasksTruncated: z.boolean().optional(),
  state: z.enum(['background', 'working']),
});

const AgentRuntimeHandleSnapshotSchema: z.ZodType<AgentRuntimeHandleSnapshot> = z.object({
  activeItemId: z.string().min(1).optional(),
  activeItemStartedAt: z.string().min(1).optional(),
  processId: z.number().int().positive().optional(),
  providerChild: ProviderChildHealthSnapshotSchema.optional(),
  providerChildExpected: z.boolean(),
  providerWork: ProviderWorkSnapshotSchema.optional(),
  transports: z.object({
    slack: z.object({
      state: z.enum(['connecting', 'connected', 'reconnecting', 'failed', 'stopped']),
      observedAt: z.string().datetime(), since: z.string().datetime(), attempts: z.number().int().nonnegative(),
      connectedAt: z.string().datetime().optional(), disconnectedAt: z.string().datetime().optional(),
      retryAt: z.string().datetime().optional(), reason: z.enum(SLACK_CONNECTION_REASONS).optional(),
    }).optional(),
  }).optional(),
  workerId: z.string().min(1).optional(),
});

const AgentRestartStatusSummarySchema: z.ZodType<AgentRestartStatusSummary> = z.object({
  completedAt: z.string().min(1).optional(),
  outcome: AgentRestartOutcomeSchema,
  providerChildPid: z.number().int().positive().optional(),
  reason: AgentHealthReasonSchema.optional(),
  requestId: z.string().min(1),
  requestedAt: z.string().min(1),
  workerPid: z.number().int().positive().optional(),
});

const AgentRuntimeHealthSummarySchema: z.ZodType<AgentRuntimeHealthSummary> = z.object({
  reason: AgentHealthReasonSchema.optional(),
  restart: AgentRestartStatusSummarySchema.optional(),
  runtime: AgentRuntimeHandleSnapshotSchema.optional(),
  state: AgentHealthStateSchema,
  updatedAt: z.string().min(1),
});

const AgentHealthStoreSchema = z.object({
  snapshots: z.record(z.string(), AgentRuntimeHealthSummarySchema),
});

interface AgentHealthStoreFile {
  snapshots: Record<string, AgentRuntimeHealthSummary>;
}

export class AgentHealthStore {
  private readonly store: JsonStore<AgentHealthStoreFile>;

  constructor(private readonly options: { animaHome?: string } = {}) {
    this.store = new JsonStore({
      empty: () => ({ snapshots: {} }),
      parse: (value) => AgentHealthStoreSchema.parse(value),
      path: () => this.path(),
      // Same authority as path(): both derive from this store's home, so the
      // guard always protects the root the target actually lives under.
      writeRoot: () => this.animaHome(),
    });
  }

  directory(): string {
    return join(this.animaHome(), 'run');
  }

  filename(): string {
    return AGENT_HEALTH_FILE;
  }

  path(): string {
    return join(this.directory(), this.filename());
  }

  async ensureDirectory(): Promise<void> {
    // Beneath the root only. A recursive mkdir here would make this store a
    // second provisioner of the runtime root - see storage/write-root.ts.
    await ensureDirectoryUnderRoot(this.directory(), this.animaHome());
  }

  async get(agentId: string): Promise<AgentRuntimeHealthSummary | undefined> {
    return (await this.store.read()).snapshots[agentId];
  }

  async list(): Promise<Record<string, AgentRuntimeHealthSummary>> {
    return (await this.store.read()).snapshots;
  }

  // `apply` returning undefined leaves the snapshot untouched; the decision is
  // made inside the lock, so it holds against concurrent writers.
  async update(
    agentId: string,
    apply: (previous: AgentRuntimeHealthSummary | undefined) => AgentRuntimeHealthSummary | undefined,
  ): Promise<void> {
    await this.store.update((current) => {
      const next = apply(current.snapshots[agentId]);
      if (!next) return current;
      return {
        snapshots: {
          ...current.snapshots,
          [agentId]: next,
        },
      };
    });
  }

  // Several agents' updates in one locked read-modify-write, applied in order.
  async updateMany(
    updates: ReadonlyArray<{
      agentId: string;
      apply: (previous: AgentRuntimeHealthSummary | undefined) => AgentRuntimeHealthSummary | undefined;
    }>,
  ): Promise<void> {
    if (updates.length === 0) return;
    await this.store.update((current) => {
      let snapshots = current.snapshots;
      for (const { agentId, apply } of updates) {
        const next = apply(snapshots[agentId]);
        if (next) snapshots = { ...snapshots, [agentId]: next };
      }
      return snapshots === current.snapshots ? current : { snapshots };
    });
  }

  async clear(agentId: string): Promise<void> {
    await this.store.update((current) => {
      if (!current.snapshots[agentId]) return current;
      const next = { ...current.snapshots };
      delete next[agentId];
      return { snapshots: next };
    });
  }

  private animaHome(): string {
    return this.options.animaHome ?? resolveAnimaHome();
  }
}

export const defaultAgentHealthStore = new AgentHealthStore();
