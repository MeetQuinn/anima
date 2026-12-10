import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { Activity } from '@shared/activity';
import type { AgentMessageRecord } from '@shared/messages';
import type { ProviderBackgroundTask } from '@shared/snapshot';
import { buildTaskStream, surfaceChipForInboundMessage } from '@/lib/activity-feed';
import {
  BACKGROUND_TASK_KIND_LABELS,
  BACKGROUND_TASK_STATUS_LABELS,
  backgroundTaskActivities,
  backgroundTaskElapsed,
  backgroundTaskMessage,
} from '@/lib/background-tasks';
import { clockHM, dateTimeFull } from '@/lib/format';
import { SubagentStreamSection } from './AuditRows';
import { SurfaceText } from './Row';

export interface BackgroundTaskSources {
  activities: Activity[];
  messages: AgentMessageRecord[];
}

// The list of provider-native background work behind the BACKGROUND count.
// Read-only: it shows what the provider reported and the activity the page has
// already loaded; it never stops a task or reads provider output files.
export function BackgroundTasksPanel({
  id,
  now,
  sources,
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
  const running = tasks.filter((task) => task.status === 'running').length;
  const ended = tasks.length - running;
  const summary = [
    truncated && taskCount ? `${running} of ${taskCount} running shown` : `${running} running`,
    ended > 0 ? `${ended} ended` : undefined,
  ].filter(Boolean).join(' · ');
  return (
    <section
      id={id}
      aria-label="Background work"
      className="mt-2 max-h-[50vh] overflow-y-auto rounded-sm border border-border-soft bg-surface"
    >
      <p className="chrome px-3 pt-2 text-[10px] uppercase tracking-[0.12em] text-text-subtle">{summary}</p>
      <ul className="divide-y divide-border-soft/60">
        {tasks.map((task) => (
          <BackgroundTaskRow key={`${task.id}:${task.status}`} now={now} sources={sources} task={task} />
        ))}
      </ul>
    </section>
  );
}

function BackgroundTaskRow({
  now,
  sources,
  task,
}: {
  now: Date;
  sources: BackgroundTaskSources | undefined;
  task: ProviderBackgroundTask;
}) {
  const [open, setOpen] = useState(false);
  const kind = BACKGROUND_TASK_KIND_LABELS[task.kind];
  const elapsed = backgroundTaskElapsed(task, now);
  const running = task.status === 'running';
  const meta = [
    task.agentType,
    BACKGROUND_TASK_STATUS_LABELS[task.status],
    task.startedAt ? `started ${clockHM(task.startedAt)}` : undefined,
    elapsed ? (running ? `running ${elapsed}` : `ran ${elapsed}`) : undefined,
  ].filter(Boolean).join(' · ');
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-start gap-2 px-3 py-2 text-left transition-colors hover:bg-surface-raised/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
      >
        <ChevronRight
          aria-hidden
          className={['mt-0.5 h-3 w-3 shrink-0 text-text-subtle transition-transform', open ? 'rotate-90' : ''].join(' ')}
        />
        <span className="chrome mt-px w-16 shrink-0 text-[10px] uppercase tracking-[0.1em] text-text-subtle">{kind}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-sans text-[12px] text-text">{task.description || kind}</span>
          <span
            className={[
              'block truncate font-sans text-[11px]',
              task.status === 'failed' ? 'text-health-error' : 'text-text-subtle',
            ].join(' ')}
          >
            {meta}
          </span>
        </span>
      </button>
      {open && <BackgroundTaskDetail sources={sources} task={task} />}
    </li>
  );
}

function BackgroundTaskDetail({
  sources,
  task,
}: {
  sources: BackgroundTaskSources | undefined;
  task: ProviderBackgroundTask;
}) {
  const message = sources ? backgroundTaskMessage(task, sources.messages) : undefined;
  const rows = sources ? backgroundTaskActivities(task, sources.activities) : [];
  const stream = rows.length > 0 ? buildTaskStream(task.id, rows) : undefined;
  const label = 'text-text-subtle';
  return (
    <div className="pb-2 pl-[2.75rem] pr-3 font-sans text-[11px]">
      {task.description && <p className="mb-1 whitespace-pre-wrap break-words text-[12px] text-text">{task.description}</p>}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-text-muted">
        <dt className={label}>Conversation</dt>
        <dd className="min-w-0 truncate">
          {message ? (
            <>
              <SurfaceText chip={surfaceChipForInboundMessage(message)} />
              {message.text && <span className="text-text-subtle"> · {message.text}</span>}
            </>
          ) : (
            <span className="font-mono">{task.itemId ?? 'Unknown'}</span>
          )}
        </dd>
        {task.startedAt && (
          <>
            <dt className={label}>Started</dt>
            <dd>{dateTimeFull(task.startedAt)}</dd>
          </>
        )}
        {task.endedAt && (
          <>
            <dt className={label}>Ended</dt>
            <dd>{dateTimeFull(task.endedAt)}</dd>
          </>
        )}
        <dt className={label}>Task id</dt>
        <dd className="truncate font-mono">{task.id}</dd>
      </dl>
      <p className="chrome mb-0.5 mt-2 text-[10px] uppercase tracking-[0.12em] text-text-subtle">Recent steps</p>
      {stream && stream.items.length > 0 ? (
        <SubagentStreamSection stream={stream} showHeader={false} />
      ) : (
        <p className="text-text-subtle">No steps for this task in the loaded activity.</p>
      )}
    </div>
  );
}
