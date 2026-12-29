import { useMemo, useState } from 'react';
import { Bot, CircleDashed, Plug, Terminal, Webhook, Workflow, type LucideIcon } from 'lucide-react';
import type { Activity } from '@shared/activity';
import type { AgentMessageRecord } from '@shared/messages';
import type { ProviderBackgroundTask, ProviderBackgroundTaskKind } from '@shared/snapshot';
import { activityRow } from '@/lib/activities';
import { buildTaskStream, surfaceChipForInboundMessage } from '@/lib/activity-feed';
import {
  BACKGROUND_TASK_KIND_LABELS,
  backgroundTaskActivities,
  backgroundTaskElapsed,
  backgroundTaskMessage,
  runningTaskTree,
  type RunningTask,
} from '@/lib/background-tasks';
import { Pressable } from '@/components/ui/button';
import { Turn } from '@/components/ui/disclosure';
import { clockHM, formatRelativeShort } from '@/lib/format';
import { renderMrkdwn } from '@/lib/mrkdwn';
import { FoldToggle } from '../conversation/FoldToggle';
import { SurfaceText } from './Row';

export interface BackgroundTaskSources {
  activities: Activity[];
  messages: AgentMessageRecord[];
}

const NOTHING_LOADED: BackgroundTaskSources = { activities: [], messages: [] };

const KIND_ICONS: Record<ProviderBackgroundTaskKind, LucideIcon> = {
  hook: Webhook,
  mcp: Plug,
  other: CircleDashed,
  shell: Terminal,
  subagent: Bot,
  workflow: Workflow,
};

// What runs behind the BACKGROUND count: each piece of work, what it is doing now
// and for how long. What has ended is folded under it.
// Read-only: it shows what the provider reported and the activity the page has
// already loaded; it never stops a task or reads provider output files.
export function BackgroundTasksPanel({
  id,
  now,
  sources = NOTHING_LOADED,
  taskCount,
  tasks,
  truncated,
}: {
  id: string;
  now: Date;
  sources: BackgroundTaskSources | undefined;
  taskCount: number | undefined;
  tasks: ProviderBackgroundTask[];
  truncated: boolean;
}) {
  const [endedOpen, setEndedOpen] = useState(false);
  const running = useMemo(() => runningTaskTree(tasks, sources.activities), [tasks, sources.activities]);
  const ended = tasks.filter((task) => task.status !== 'running').reverse();
  const failed = ended.filter((task) => task.status === 'failed').length;
  const left = truncated && taskCount ? taskCount - (tasks.length - ended.length) : 0;
  return (
    <section id={id} aria-label="Background work" className="mt-1 max-h-[50vh] max-w-3xl overflow-y-auto pl-1.5">
      <TaskList now={now} sources={sources} tasks={running} />
      {left > 0 && <p className="px-2 py-1 type-meta text-text-subtle">{left} more running</p>}
      {ended.length > 0 && (
        <div className="px-2 pt-1">
          <FoldToggle open={endedOpen} onToggle={() => setEndedOpen((open) => !open)}>
            {ended.length} ended{failed > 0 && <span className="text-health-error"> · {failed} failed</span>}
          </FoldToggle>
        </div>
      )}
      {endedOpen && <TaskList now={now} sources={sources} tasks={ended.map((task) => ({ children: [], task }))} />}
    </section>
  );
}

function TaskList({ now, sources, tasks }: { now: Date; sources: BackgroundTaskSources; tasks: RunningTask[] }) {
  return (
    <ul>
      {tasks.map(({ children, task }) => (
        <li key={`${task.id}:${task.status}`}>
          <TaskRow now={now} sources={sources} task={task} />
          {children.length > 0 && (
            <div className="pl-6">
              <TaskList now={now} sources={sources} tasks={children} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/** What a step does. A command that came with a line on what it is for is told by that line. */
function stepLine(activity: Activity): string {
  const { kind, target, title } = activityRow(activity);
  const purpose = activity.payload?.['command'] ? activity.payload['target'] : undefined;
  return [
    (kind === 'failure' || !purpose) && title,
    typeof purpose === 'string' ? purpose : target,
  ].filter(Boolean).join(' · ');
}

const saidIn = (step: Activity | undefined) =>
  step?.type === 'agent.text' && typeof step.payload?.['text'] === 'string' ? step.payload['text'].trim() : undefined;

function TaskRow({ now, sources, task }: { now: Date; sources: BackgroundTaskSources; task: ProviderBackgroundTask }) {
  const [open, setOpen] = useState(false);
  const kind = BACKGROUND_TASK_KIND_LABELS[task.kind];
  const Icon = KIND_ICONS[task.kind];
  const running = task.status === 'running';
  const steps = useMemo(
    () => (buildTaskStream(task.id, backgroundTaskActivities(task, sources.activities))?.items ?? [])
      .flatMap((item) => (item.kind === 'step' ? [item.activity] : [])),
    [task, sources.activities],
  );
  // Only a step of its own: the call that started a task says no more than its name.
  const last = running ? steps.findLast((step) => step.payload?.['subRunId'] === task.id) : undefined;
  const time = running
    ? backgroundTaskElapsed(task, now)
    : [
        task.status !== 'completed' && (task.status === 'failed' ? 'Failed' : 'Stopped'),
        task.endedAt && clockHM(task.endedAt),
      ].filter(Boolean).join(' ');
  return (
    <>
      <Pressable
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 w-full items-start gap-2.5 rounded-md px-2 py-2.5 transition-colors hover:bg-surface-hover md:min-h-8 md:py-1.5"
      >
        <Icon role="img" aria-label={kind} className="mt-0.75 size-3.5 shrink-0 text-text-subtle" />
        <span className="min-w-0 flex-1">
          <span className="block truncate type-ui text-text">{task.description || kind}</span>
          {last && !open && (
            <span className="flex type-meta text-text-subtle">
              <span className="truncate">{saidIn(last) ?? stepLine(last)}</span>
              <span className="shrink-0 whitespace-pre"> · {formatRelativeShort(last.createdAt, now)}</span>
            </span>
          )}
        </span>
        <span
          className={['mt-0.5 shrink-0 type-meta', task.status === 'failed' ? 'text-health-error' : 'text-text-subtle'].join(' ')}
        >
          {time}
        </span>
        <Turn open={open} after className="mt-0.75" />
      </Pressable>
      {open && <TaskDetail now={now} sources={sources} steps={steps} task={task} />}
    </>
  );
}

function TaskDetail({ now, sources, steps, task }: {
  now: Date;
  sources: BackgroundTaskSources;
  steps: Activity[];
  task: ProviderBackgroundTask;
}) {
  const message = backgroundTaskMessage(task, sources.messages);
  const command = task.kind === 'shell' ? (steps[0]?.payload?.['command'] ?? task.description) : undefined;
  // What a subagent says last is its report. Once it has ended, that is what counts.
  const report = task.status === 'running' ? undefined : saidIn(steps.at(-1));
  return (
    <div className="space-y-2 pb-3 pl-8 pr-8 type-ui text-text-muted">
      {typeof command === 'string' && (
        <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-sm bg-surface-sunken px-2 py-1.5 type-code [overflow-wrap:anywhere]">
          {command}
        </pre>
      )}
      {report && <Said text={report} />}
      {!command && !report && (
        <ol className="space-y-1">
          {steps.map((step) => {
            const said = saidIn(step);
            return (
              <li key={step.activityId} className="flex gap-2">
                <span className="mt-0.5 w-8 shrink-0 type-meta text-text-subtle">{clockHM(step.createdAt)}</span>
                {said ? <Said text={said} /> : <span className="truncate">{stepLine(step)}</span>}
              </li>
            );
          })}
        </ol>
      )}
      <p className="flex type-meta text-text-subtle">
        <span className="shrink-0 whitespace-pre">
          {[
            task.agentType,
            task.startedAt && `started ${clockHM(task.startedAt)}`,
            task.endedAt && `ran ${backgroundTaskElapsed(task, now)}`,
            message && 'from ',
          ].filter(Boolean).join(' · ')}
        </span>
        {message && (
          <span className="truncate">
            <SurfaceText chip={surfaceChipForInboundMessage(message)} />
            {message.text && ` · ${message.text}`}
          </span>
        )}
      </p>
    </div>
  );
}

function Said({ text }: { text: string }) {
  return <div className="min-w-0 whitespace-pre-wrap text-text [overflow-wrap:anywhere]">{renderMrkdwn(text)}</div>;
}
