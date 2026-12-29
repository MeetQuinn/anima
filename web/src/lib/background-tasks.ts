import type { Activity } from '@shared/activity';
import type { AgentMessageRecord } from '@shared/messages';
import type { ProviderBackgroundTask, ProviderBackgroundTaskKind } from '@shared/snapshot';

export const BACKGROUND_TASK_KIND_LABELS: Record<ProviderBackgroundTaskKind, string> = {
  hook: 'Hook',
  mcp: 'MCP call',
  other: 'Task',
  shell: 'Shell',
  subagent: 'Subagent',
  workflow: 'Workflow',
};

/**
 * The task's own steps from the activity already loaded in the view: a
 * subagent's stream (its `subRunId`), otherwise the tool call that started it.
 * Nothing is read beyond the activity feed the page already shows.
 */
export function backgroundTaskActivities(
  task: ProviderBackgroundTask,
  activities: Activity[],
  limit = 8,
): Activity[] {
  const own = activities.filter((activity) => activity.payload?.['subRunId'] === task.id);
  const rows = own.length > 0 || !task.toolCallId
    ? own
    : activities.filter((activity) => activity.payload?.['providerToolId'] === task.toolCallId);
  return [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-limit);
}

/** The inbound message that started the task's conversation item, when it is loaded. */
export function backgroundTaskMessage(
  task: ProviderBackgroundTask,
  messages: AgentMessageRecord[],
): AgentMessageRecord | undefined {
  if (!task.itemId) return undefined;
  return messages.find(
    (message) => message.direction === 'in' && message.source.kind === 'inbox' && message.source.id === task.itemId,
  );
}

/** "45s" / "12m" / "1h 4m" / "2d 3h": from start to end, or to now while running. */
export function backgroundTaskElapsed(task: ProviderBackgroundTask, now: Date): string | undefined {
  if (!task.startedAt) return undefined;
  const end = task.endedAt ? new Date(task.endedAt).getTime() : now.getTime();
  const ms = end - new Date(task.startedAt).getTime();
  if (!Number.isFinite(ms)) return undefined;
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ${min % 60}m`;
  return `${Math.floor(hr / 24)}d ${hr % 24}h`;
}

export interface RunningTask {
  task: ProviderBackgroundTask;
  /** What this subagent started itself and is still running. */
  children: RunningTask[];
}

/**
 * The running tasks by who started them. A command a subagent started stands
 * under that subagent: the call that started it carries the subagent's
 * `subRunId`. It stands on its own when the subagent has ended, or when that
 * call isn't in the loaded activity.
 */
export function runningTaskTree(tasks: ProviderBackgroundTask[], activities: Activity[]): RunningTask[] {
  const nodes = new Map<string, RunningTask>();
  for (const task of tasks) if (task.status === 'running') nodes.set(task.id, { children: [], task });
  const calls = new Set([...nodes.values()].map(({ task }) => task.toolCallId).filter(Boolean));
  const startedBy = new Map<unknown, unknown>();
  for (const { payload } of activities) {
    if (payload?.['subRunId'] && calls.has(payload['providerToolId'] as string)) {
      startedBy.set(payload['providerToolId'], payload['subRunId']);
    }
  }
  const roots: RunningTask[] = [];
  for (const node of nodes.values()) {
    const parent = node.task.toolCallId ? nodes.get(startedBy.get(node.task.toolCallId) as string) : undefined;
    (parent && parent !== node ? parent.children : roots).push(node);
  }
  return roots;
}
