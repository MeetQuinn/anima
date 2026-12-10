import assert from 'node:assert/strict';
import test from 'node:test';
import { ClaudeBackgroundTasks } from '../providers/claude-background-tasks.js';

const at = '2026-10-06T00:00:00.000Z';
const later = '2026-10-06T00:05:00.000Z';
const level = (tasks: unknown[]) => ({ type: 'system', subtype: 'background_tasks_changed', tasks });

test('listed tasks carry display fields, the launching call, and the owning item', () => {
  const tasks = new ClaudeBackgroundTasks();
  tasks.record({
    type: 'system',
    subtype: 'task_started',
    task_id: 'agent-1',
    tool_use_id: 'toolu_launch',
    task_type: 'local_agent',
    description: 'Review the diff',
    prompt: 'PRIVATE_PROMPT',
  }, 'item-1', at);
  tasks.record(level([
    {
      task_id: 'agent-1',
      task_type: 'local_agent',
      subagent_type: 'general-purpose',
      description: 'Review the diff',
      start_time: Date.parse('2026-10-05T23:59:00.000Z'),
    },
    { task_id: 'shell-1', task_type: 'local_bash', description: 'pnpm test' },
    { task_id: 'mcp-1', task_type: 'mcp_task', description: 'Long MCP call' },
    { task_id: 'ambient-1', task_type: 'local_bash', description: 'Watcher', ambient: true },
    { task_id: '../bad', task_type: 'local_bash', description: 'Invalid id' },
  ]), 'item-2', later);
  tasks.record({
    type: 'system',
    subtype: 'task_notification',
    task_id: 'unlisted',
    status: 'completed',
    summary: 'PRIVATE_SUMMARY',
    output_file: '/tmp/PRIVATE_OUTPUT',
  }, 'item-2', later);

  const snapshot = tasks.snapshot();
  assert.deepEqual(snapshot, {
    backgroundTasks: [
      {
        description: 'Review the diff',
        id: 'agent-1',
        kind: 'subagent',
        startedAt: '2026-10-05T23:59:00.000Z',
        status: 'running',
        agentType: 'general-purpose',
        itemId: 'item-1',
        toolCallId: 'toolu_launch',
      },
      { description: 'pnpm test', id: 'shell-1', kind: 'shell', startedAt: later, status: 'running', itemId: 'item-2' },
      { description: 'Long MCP call', id: 'mcp-1', kind: 'mcp', startedAt: later, status: 'running', itemId: 'item-2' },
    ],
  });
  assert.equal(JSON.stringify(snapshot).includes('PRIVATE_'), false);
});

test('a task keeps its first-seen start time and owner across replace-all lists', () => {
  const tasks = new ClaudeBackgroundTasks();
  tasks.record(level([{ task_id: 'shell-1', task_type: 'local_bash', description: 'sleep 600' }]), 'item-1', at);
  tasks.record(level([
    { task_id: 'shell-1', task_type: 'local_bash', description: 'sleep 600' },
    { task_id: 'shell-2', task_type: 'local_bash', description: 'sleep 60' },
  ]), 'item-2', later);
  assert.deepEqual(
    tasks.snapshot()?.backgroundTasks?.map((task) => [task.id, task.startedAt, task.itemId]),
    [
      ['shell-1', at, 'item-1'],
      ['shell-2', later, 'item-2'],
    ],
  );
});

test('a terminal notification ends a listed task until the list empties or the task resumes', () => {
  const tasks = new ClaudeBackgroundTasks();
  const listed = level([
    { task_id: 'agent-1', task_type: 'local_agent', description: 'First' },
    { task_id: 'agent-2', task_type: 'local_agent', description: 'Second' },
  ]);
  tasks.record(listed, 'item-1', at);
  tasks.record({ type: 'system', subtype: 'task_notification', task_id: 'agent-1', status: 'failed' }, 'item-1', later);
  assert.deepEqual(
    tasks.snapshot()?.backgroundTasks?.map((task) => [task.id, task.status, task.endedAt]),
    [
      ['agent-2', 'running', undefined],
      ['agent-1', 'failed', later],
    ],
  );

  tasks.record(level([{ task_id: 'agent-2', task_type: 'local_agent', description: 'Second' }]), 'item-1', later);
  assert.deepEqual(tasks.snapshot()?.backgroundTasks?.map((task) => task.status), ['running', 'failed']);

  tasks.record({ type: 'system', subtype: 'task_started', task_id: 'agent-1', description: 'First' }, 'item-3', later);
  tasks.record(listed, 'item-3', later);
  assert.deepEqual(tasks.snapshot()?.backgroundTasks?.map((task) => [task.id, task.status]), [
    ['agent-1', 'running'],
    ['agent-2', 'running'],
  ]);

  tasks.record(level([]), 'item-1', later);
  assert.equal(tasks.snapshot(), undefined);
});

test('active hooks are listed beside tasks until their response', () => {
  const tasks = new ClaudeBackgroundTasks();
  tasks.record({
    type: 'system',
    subtype: 'hook_started',
    hook_id: 'hook-1',
    hook_name: 'background-check',
    hook_event: 'Stop',
  }, 'item-1', at);
  assert.deepEqual(tasks.snapshot()?.backgroundTasks, [
    { description: 'Stop · background-check', id: 'hook-1', kind: 'hook', startedAt: at, status: 'running', itemId: 'item-1' },
  ]);
  tasks.record({ type: 'system', subtype: 'hook_response', hook_id: 'hook-1', exit_code: 0 }, 'item-1', later);
  assert.equal(tasks.snapshot(), undefined);
});

test('descriptions are one bounded line and the running list is capped', () => {
  const tasks = new ClaudeBackgroundTasks();
  tasks.record(level([
    { task_id: 'long', task_type: 'local_bash', description: `first\nsecond\u0007\t${'x'.repeat(400)}` },
    ...Array.from({ length: 40 }, (_, index) => ({ task_id: `task-${index}`, task_type: 'local_bash', description: 'd' })),
  ]), 'item-1', at);
  const snapshot = tasks.snapshot();
  assert.equal(snapshot?.backgroundTasks?.length, 32);
  assert.equal(snapshot?.backgroundTasksTruncated, true);
  const description = snapshot?.backgroundTasks?.[0]?.description ?? '';
  assert.equal(description.length, 200);
  assert.match(description, /^first second x+…$/);
});
