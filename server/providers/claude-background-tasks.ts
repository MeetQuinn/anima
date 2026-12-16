import { isRecord, numberField, stringField } from '../json.js';
import type { ProviderBackgroundTask, ProviderBackgroundTaskKind, ProviderWorkSnapshot } from '../../shared/snapshot.js';
import {
  backgroundTaskText,
  backgroundToolCallId,
  boundedBackgroundTasks,
  ENDED_BACKGROUND_TASK_LIMIT,
} from './background-tasks.js';

const safeTaskId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(value);

function taskKind(type: string | undefined): ProviderBackgroundTaskKind {
  if (type === 'local_bash') return 'shell';
  if (type === 'mcp_task') return 'mcp';
  if (type === 'local_workflow') return 'workflow';
  if (type?.endsWith('_agent')) return 'subagent';
  return 'other';
}

interface StartedTask {
  agentType?: string;
  description?: string;
  itemId?: string;
  receivedAt: string;
  toolCallId?: string;
  type?: string;
}

const STARTED_TASK_LIMIT = 64;

function isoFromEpochMs(value: number | undefined): string | undefined {
  if (value === undefined || value <= 0) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * Per-task detail for the dashboard. The replace-all `background_tasks_changed`
 * list decides what is running; `task_started` adds the launching tool call and
 * Anima item, which the list does not carry. Only display fields are kept:
 * prompts, summaries, results, and output paths never enter this state.
 */
export class ClaudeBackgroundTasks {
  private readonly started = new Map<string, StartedTask>();
  private running = new Map<string, ProviderBackgroundTask>();
  private readonly hooks = new Map<string, ProviderBackgroundTask>();
  private ended: ProviderBackgroundTask[] = [];

  /** `itemId` is the Anima item that owns the provider output carrying `value`. */
  record(value: Record<string, unknown>, itemId: string | undefined, receivedAt = new Date().toISOString()): void {
    if (stringField(value, 'type') !== 'system') return;
    const subtype = stringField(value, 'subtype');
    if (subtype === 'task_started' && safeTaskId(value['task_id'])) {
      const id = value['task_id'];
      const started: StartedTask = { receivedAt };
      const agentType = stringField(value, 'subagent_type');
      const description = stringField(value, 'description');
      const toolCallId = backgroundToolCallId(value['tool_use_id']);
      const type = stringField(value, 'task_type');
      if (agentType) started.agentType = agentType;
      if (description) started.description = description;
      if (itemId) started.itemId = itemId;
      if (toolCallId) started.toolCallId = toolCallId;
      if (type) started.type = type;
      // A resumed task keeps its id: the new run replaces the ended one.
      this.ended = this.ended.filter((task) => task.id !== id);
      this.started.delete(id);
      this.started.set(id, started);
      if (this.started.size > STARTED_TASK_LIMIT) {
        const oldest = this.started.keys().next().value;
        if (oldest !== undefined) this.started.delete(oldest);
      }
    }
    if (subtype === 'background_tasks_changed' && Array.isArray(value['tasks'])) {
      const next = new Map<string, ProviderBackgroundTask>();
      for (const task of value['tasks']) {
        if (!isRecord(task) || task['ambient'] === true || !safeTaskId(task['task_id'])) continue;
        const id = task['task_id'];
        if (next.has(id)) continue;
        next.set(id, this.listedTask(id, task, itemId, receivedAt));
      }
      this.running = next;
      if (next.size === 0) this.ended = [];
    }
    if (subtype === 'task_notification' && safeTaskId(value['task_id'])) {
      const status = stringField(value, 'status');
      const task = this.running.get(value['task_id']);
      if (!task) return;
      if (status !== 'completed' && status !== 'failed' && status !== 'stopped') return;
      const ended: ProviderBackgroundTask = { ...task, endedAt: receivedAt, status };
      this.ended = [...this.ended.filter((entry) => entry.id !== task.id), ended].slice(-ENDED_BACKGROUND_TASK_LIMIT);
    }
    if (subtype === 'hook_started' && safeTaskId(value['hook_id'])) {
      const name = [stringField(value, 'hook_event'), stringField(value, 'hook_name')].filter(Boolean).join(' · ');
      const hook: ProviderBackgroundTask = {
        description: backgroundTaskText(name || 'Hook', 200),
        id: value['hook_id'],
        kind: 'hook',
        startedAt: receivedAt,
        status: 'running',
      };
      if (itemId) hook.itemId = itemId;
      this.hooks.set(hook.id, hook);
    }
    if (subtype === 'hook_response') {
      const hookId = stringField(value, 'hook_id');
      if (hookId) this.hooks.delete(hookId);
    }
  }

  snapshot(): Pick<ProviderWorkSnapshot, 'backgroundTasks' | 'backgroundTasksTruncated'> | undefined {
    const endedIds = new Set(this.ended.map((task) => task.id));
    const running = [...this.running.values(), ...this.hooks.values()].filter((task) => !endedIds.has(task.id));
    if (running.length === 0 && this.ended.length === 0) return undefined;
    return boundedBackgroundTasks(running, this.ended);
  }

  private listedTask(
    id: string,
    task: Record<string, unknown>,
    itemId: string | undefined,
    receivedAt: string,
  ): ProviderBackgroundTask {
    const previous = this.running.get(id);
    const started = this.started.get(id);
    const agentType = stringField(task, 'subagent_type') ?? started?.agentType;
    const owner = started?.itemId ?? previous?.itemId ?? itemId;
    const toolCallId = started?.toolCallId ?? previous?.toolCallId ?? backgroundToolCallId(task['tool_use_id']);
    const startTime = numberField(task, 'start_time');
    const entry: ProviderBackgroundTask = {
      description: backgroundTaskText(stringField(task, 'description') ?? started?.description ?? '', 200),
      id,
      kind: taskKind(stringField(task, 'task_type') ?? started?.type),
      startedAt: isoFromEpochMs(startTime) ?? started?.receivedAt ?? previous?.startedAt ?? receivedAt,
      status: 'running',
    };
    if (agentType) entry.agentType = backgroundTaskText(agentType, 64);
    if (owner) entry.itemId = owner;
    if (toolCallId) entry.toolCallId = toolCallId;
    return entry;
  }
}
