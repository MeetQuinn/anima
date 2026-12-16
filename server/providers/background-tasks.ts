import type { ProviderBackgroundTask } from '../../shared/snapshot.js';

/** Running tasks published per agent; the count still covers every task. */
export const RUNNING_BACKGROUND_TASK_LIMIT = 32;
export const ENDED_BACKGROUND_TASK_LIMIT = 8;

/** Provider text shown in the dashboard: one line, bounded. */
export function backgroundTaskText(value: string, max: number): string {
  const line = value.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

export function backgroundToolCallId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[\w.:-]{1,128}$/.test(value) ? value : undefined;
}

export function boundedBackgroundTasks(
  running: ProviderBackgroundTask[],
  ended: ProviderBackgroundTask[] = [],
): { backgroundTasks: ProviderBackgroundTask[]; backgroundTasksTruncated?: true } {
  return {
    backgroundTasks: [...running.slice(0, RUNNING_BACKGROUND_TASK_LIMIT), ...ended.slice(-ENDED_BACKGROUND_TASK_LIMIT)],
    ...(running.length > RUNNING_BACKGROUND_TASK_LIMIT ? { backgroundTasksTruncated: true as const } : {}),
  };
}
