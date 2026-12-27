import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { AgentRuntimeInput, ClaudeCodeAgentProviderConfig } from './contract.js';

export const CLAUDE_DEFAULT_AUTO_COMPACT_WINDOW = 272000;
export const CLAUDE_DISABLE_AUTO_MEMORY = '1';
// Claude Code moves a subagent or MCP call that runs past about two minutes to
// the background only in interactive sessions unless this is set. Anima keeps
// the Claude process alive between items, so the result still arrives as a task
// notification and Claude starts a turn for it; the agent isn't blocked meanwhile.
export const CLAUDE_DEFAULT_AUTO_BACKGROUND_TASKS = '1';
// Claude Code's own MCP tool timeout is about 28 hours. A stdio server that
// stops answering is aborted only by its 30-minute idle check, and a call in the
// background keeps the agent's Claude process from going idle until it ends.
// Ten minutes leaves room for slow tools; a server's own `timeout` still wins.
export const CLAUDE_DEFAULT_MCP_TOOL_TIMEOUT_MS = 10 * 60 * 1000;
// Claude Code keeps every line of a session transcript, and an agent's session
// lives for weeks, so transcripts reach gigabytes. With this set, after each
// compaction Claude Code drops the pre-compaction history once the file passes
// 5 MB; resuming restores the same conversation. Only the launch environment can
// turn it on, not a settings `env` block.
export const CLAUDE_DEFAULT_TRANSCRIPT_LOCAL_GC = '1';
// Claude Code writes a summary when it compacts, and the agent can do nothing
// else meanwhile. Its own instructions set no length and ask for earlier
// summaries to be carried over, so in a session that lives for weeks the summary
// only grows, and with it the minutes that people wait at each compaction.
// Two parts are there because tests on real sessions failed without them:
// - The number: without it a promise was lost after a few compactions. Summaries
//   can come out somewhat longer.
// - What the agent learned, as an item of its own: otherwise most of it went, often
//   with the claim that it was in the notes.
export const CLAUDE_COMPACT_INSTRUCTIONS = `Keep this summary under 8,000 tokens; shorter is better. You write it again at every compaction. Nobody can reach you while you write it, and every later step reads all of it.

It replaces every earlier summary. Write it new from where things stand now instead of carrying an earlier one over. Keep:

- What is still open, in full detail: what was asked, by whom and where, what is done, what is next, what you and others promised and by when, and the ids and links it needs.
- Standing instructions and limits, word for word.
- What you learned by working, in one line each, from earlier summaries too: how a tool or system behaves, which failures are known, what to leave alone. You can't write notes now, so what is in no file is lost if you leave it out.

Leave out the rest: what is finished, answered, merged or no longer true, how you got there, and user messages that are no longer open. Name a file in place of something only if you have seen it there.`;
export const CLAUDE_DISALLOWED_TOOLS = [
  'AskUserQuestion',
  'CronCreate',
  'CronDelete',
  'CronList',
  'ScheduleWakeup',
  'RemoteTrigger',
  'PushNotification',
];

export function claudeProviderEnv(config: ClaudeCodeAgentProviderConfig): Record<string, string> {
  return {
    CLAUDE_AUTO_BACKGROUND_TASKS: CLAUDE_DEFAULT_AUTO_BACKGROUND_TASKS,
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(CLAUDE_DEFAULT_AUTO_COMPACT_WINDOW),
    CLAUDE_CODE_TRANSCRIPT_LOCAL_GC: CLAUDE_DEFAULT_TRANSCRIPT_LOCAL_GC,
    MCP_TOOL_TIMEOUT: String(CLAUDE_DEFAULT_MCP_TOOL_TIMEOUT_MS),
    ...(config.env ?? {}),
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: CLAUDE_DISABLE_AUTO_MEMORY,
  };
}

export function claudeCommonArgs(
  config: ClaudeCodeAgentProviderConfig,
  systemPromptFilePath: string | undefined,
): string[] {
  const args = [
    '--permission-mode', 'bypassPermissions',
    '--disallowedTools', CLAUDE_DISALLOWED_TOOLS.join(','),
  ];
  if (config.model) args.push('--model', config.model);
  if (config.reasoningEffort) args.push('--effort', config.reasoningEffort);
  if (systemPromptFilePath) args.push('--system-prompt-file', systemPromptFilePath);
  return args;
}

/** One `--settings` source: Claude Code uses only the last one it is given. */
export function claudeSettingsArgs(config: ClaudeCodeAgentProviderConfig): string[] {
  // What a PreCompact hook prints is added to Claude Code's instructions for the summary.
  const command = `printf '%s\\n' ${shellQuote(CLAUDE_COMPACT_INSTRUCTIONS)}`;
  const settings: Record<string, unknown> = {
    hooks: { PreCompact: [{ hooks: [{ type: 'command', command }] }] },
  };
  if (config.fastMode) settings['fastMode'] = true;
  return ['--settings', JSON.stringify(settings)];
}

export function claudeAutoCompactWindowFor(
  runtimeKind: string,
  runtimeEnv: Record<string, string> | undefined,
): number | undefined {
  if (runtimeKind !== 'claude-code') return undefined;
  const configured = runtimeEnv?.['CLAUDE_CODE_AUTO_COMPACT_WINDOW'];
  if (configured !== undefined) {
    const value = Number(configured);
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }
  return CLAUDE_DEFAULT_AUTO_COMPACT_WINDOW;
}

export async function writeSystemPromptFile(
  input: Pick<AgentRuntimeInput, 'systemPrompt' | 'systemPromptFilePath'>,
): Promise<string | undefined> {
  if (!input.systemPrompt || !input.systemPromptFilePath) return undefined;
  await mkdir(dirname(input.systemPromptFilePath), { recursive: true });
  await writeFile(input.systemPromptFilePath, input.systemPrompt, 'utf8');
  return input.systemPromptFilePath;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
