import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { accessSync, constants as fsConstants, realpathSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { errorMessage } from '../ids.js';
import { isRecord, stringField } from '../json.js';
import { truncateForActivity } from '../activities/format.js';
import type { AgentRuntimeInput, AntigravityCliAgentProviderConfig } from './contract.js';

/**
 * The context limit an agent can set for its `agy` conversation. `agy`'s own TUI
 * compacts at this point, but `agy acp` (1.5.18) ignores it, so under Anima the
 * runtime worker starts a new session once a conversation has reached it (see
 * `archiveProviderSessionAtContextLimit`). Anima still passes it to `agy`, so a
 * later `agy` that honors it in ACP compacts before Anima would start over.
 */
export const ANTIGRAVITY_CONTEXT_LIMIT_ENV = 'AGY_CLI_AUTO_COMPACT_OVERRIDE';

/**
 * Where Anima starts a new session when the agent sets no limit, in tokens. `agy acp`
 * compacts a conversation on its own at about half the model's window (518K → 20K
 * on Gemini's 1M), keeping a summary, so this only catches a conversation that has
 * grown well past that point without compacting. A model whose window is smaller
 * never reaches it.
 */
export const ANTIGRAVITY_FALLBACK_CONTEXT_LIMIT_TOKENS = 700_000;

/** The agent's Launch env; with no limit set, `agy` compacts at its own point. */
export function antigravityProviderEnv(config: AntigravityCliAgentProviderConfig): Record<string, string> {
  return { ...(config.env ?? {}) };
}

/**
 * The context limit under this Launch env, in tokens: where Anima starts a new
 * session, and with a limit set, what the context gauge measures against. The value
 * is what `agy` takes: a count (`240000`), a K/M shorthand (`240K`, `0.25M`, either
 * case) or a percentage of the model's window (`25%`), which needs `contextWindow`.
 * `0`, an empty or an unreadable value sets no limit, so those give undefined. With
 * none set, it is the fallback past `agy`'s own compaction point.
 */
export function antigravityContextLimitFor(
  runtimeKind: string,
  runtimeEnv: Record<string, string> | undefined,
  contextWindow?: number,
): number | undefined {
  if (runtimeKind !== 'antigravity-cli') return undefined;
  const configured = runtimeEnv?.[ANTIGRAVITY_CONTEXT_LIMIT_ENV];
  if (configured === undefined) return ANTIGRAVITY_FALLBACK_CONTEXT_LIMIT_TOKENS;
  const match = /^(?:(\d+)|(\d+(?:\.\d+)?)([km%]))$/i.exec(configured.trim());
  if (!match) return undefined;
  const unit = match[3]?.toLowerCase();
  if (unit === '%') {
    const percent = Number(match[2]);
    if (!(percent > 0 && percent <= 100) || !contextWindow || contextWindow <= 0) return undefined;
    return Math.round((percent / 100) * contextWindow);
  }
  const value = match[1] !== undefined
    ? Number(match[1])
    : Math.round(Number(match[2]) * (unit === 'k' ? 1_000 : 1_000_000));
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * Where the context gauge's limit is for `agy`: the limit the agent set, which Anima
 * starts a new session at. With none set, `agy` compacts at its own point, which it
 * does not report, so the gauge measures against the model's window.
 */
export function antigravityGaugeLimitFor(
  runtimeKind: string,
  runtimeEnv: Record<string, string> | undefined,
  contextWindow?: number,
): number | undefined {
  if (runtimeEnv?.[ANTIGRAVITY_CONTEXT_LIMIT_ENV] === undefined) return undefined;
  return antigravityContextLimitFor(runtimeKind, runtimeEnv, contextWindow);
}

/** The custom agent Anima writes for `agy acp --agent`. */
const ANTIGRAVITY_AGENT_NAME = 'anima-runtime';

/**
 * The Antigravity tools an Anima agent keeps. A custom agent that excludes the
 * default components starts with none of them (agy always adds manage_task,
 * which manages commands that went to the background). Questions and reminders
 * go through Anima, so ask_question and schedule stay out, and so do swarm and
 * run_workflow. Subagents run in the background and report in a turn agy starts
 * on its own; the controller attaches that turn to the item that started them.
 */
const ANTIGRAVITY_AGENT_TOOLS = [
  'read_file',
  'write_file',
  'edit_file',
  'run_command',
  'search_web',
  'define_subagent',
  'invoke_subagent',
  'manage_subagents',
  'send_message',
];

/** Names the file the hooks append to; one file per `agy acp` process. */
export const ANTIGRAVITY_HOOK_EVENTS_ENV = 'ANIMA_ANTIGRAVITY_HOOK_EVENTS';
export const ANTIGRAVITY_HOOK_KEY_ENV = 'ANIMA_ANTIGRAVITY_HOOK_KEY';

/**
 * `agy acp` is Antigravity CLI's official ACP server — the same entry point Zed,
 * JetBrains and Xcode launch. Flags go after `acp`. An Anima agent has no one to
 * answer permission prompts, so tool calls are approved up front, as with the
 * other providers. With `agentDir`, the session runs Anima's custom agent from
 * that directory (see antigravityAgentDefinition).
 */
export function antigravityAcpLaunchArgs(providerArgs: readonly string[] = [], agentDir?: string): string[] {
  return [
    'acp',
    ...providerArgs,
    '--dangerously-skip-permissions',
    ...(agentDir ? ['--add-dir', agentDir, '--agent', ANTIGRAVITY_AGENT_NAME] : []),
  ];
}

/**
 * `agy acp` can only append to its own system prompt, which describes Antigravity
 * and a dozen tools Anima does not use. A custom agent with
 * `excludeDefaultComponents: true` replaces it: the body becomes the whole system
 * prompt and `tools` the whole tool set. Without the default prompt the model is
 * not told its working directory, so the definition says it. The agent's MCP
 * servers come over ACP and reach the agent as they are; naming one in an
 * `mcpServers` line makes `agy agents` leave the agent out, and the session would
 * then run without it.
 */
export function antigravityAgentDefinition(systemPrompt: string, cwd: string): string {
  return [
    '---',
    `name: ${ANTIGRAVITY_AGENT_NAME}`,
    'description: Anima agent runtime',
    'excludeDefaultComponents: true',
    `tools: [${ANTIGRAVITY_AGENT_TOOLS.join(', ')}]`,
    '---',
    systemPrompt.trim(),
    '',
    `Your working directory is ${cwd}.`,
    '',
  ].join('\n');
}

/** An MCP server agy starts for the session, in ACP's stdio form. */
export interface AntigravityMcpServer {
  args: string[];
  command: string;
  env: { name: string; value: string }[];
  name: string;
}

/**
 * The agent's own MCP servers: the enabled stdio entries of agy's project file
 * `<cwd>/.agents/mcp_config.json` (where `lcu setup --agent antigravity --scope
 * project` registers LCU). Under `agy acp` a server from that file starts but its
 * tools never reach the model, and a custom agent sees only the servers it names,
 * so Anima passes these on session/new and session/resume and names them in its
 * agent; agy then does not start the file's entry of the same name. ACP has no
 * field for the file's per-server `timeoutSeconds` or `tools`, so agy's defaults
 * apply to those. No file, or an empty one, means none.
 */
export async function readAntigravityMcpServers(cwd: string): Promise<AntigravityMcpServer[]> {
  let text: string;
  try {
    text = await readFile(join(cwd, '.agents', 'mcp_config.json'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  if (!text.trim()) return [];
  const config: unknown = JSON.parse(text);
  const entries = isRecord(config) && isRecord(config.mcpServers) ? Object.entries(config.mcpServers) : [];
  const servers: AntigravityMcpServer[] = [];
  for (const [name, entry] of entries) {
    if (!isRecord(entry) || entry.disabled === true) continue;
    const command = stringField(entry, 'command');
    if (!command) continue;
    const args = Array.isArray(entry.args) ? entry.args.filter((arg): arg is string => typeof arg === 'string') : [];
    const env = isRecord(entry.env)
      ? Object.entries(entry.env).flatMap(([key, value]) => (typeof value === 'string' ? [{ name: key, value }] : []))
      : [];
    servers.push({ args, command, env, name });
  }
  return servers;
}

/**
 * agy reads lifecycle hooks from `.agents/hooks.json` in the same directory as the
 * custom agent. The Stop hook runs each time an execution loop ends, and its
 * `fullyIdle` says whether background work (subagents, commands that went to the
 * background) is still running. The PreInvocation hook runs before each model
 * call, in the session and in every subagent, including a subagent that a message
 * woke after it stopped. agy runs hooks synchronously and in order, so the events
 * are on disk in the order agy got to them, before agy sends its next message.
 */
export function antigravityHooksDefinition(nodePath: string, scriptPath: string): string {
  const handler = { command: `${shellQuote(nodePath)} ${shellQuote(scriptPath)}`, timeout: 10, type: 'command' };
  return `${JSON.stringify({ anima: { PreInvocation: [handler], Stop: [handler] } }, null, 2)}\n`;
}

function antigravityHookScript(): string {
  return fileURLToPath(new URL('./antigravity-hook.js', import.meta.url));
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function writeFileAtomic(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temp, content, 'utf8');
  await rename(temp, file);
}

/**
 * agy reads custom agents from `<workspace>/.agents/agents/<name>.md`, and `--add-dir`
 * adds a workspace directory without changing the session's cwd. The directory sits
 * beside the agent's other provider files in Anima's run directory.
 */
function antigravityAgentDir(systemPromptFilePath: string): string {
  return join(dirname(systemPromptFilePath), 'antigravity-cli-agent');
}

/**
 * Writes Anima's custom agent and its hooks, and checks that this `agy` finds
 * the agent. agy runs an unknown `--agent` as its default agent without saying so,
 * which would drop the system prompt entirely, so the session uses the agent only
 * when `agy agents` lists it; otherwise the prompt is appended as before.
 * `hookEvents` is the file this launch's hooks append to, and `hookKey` the
 * key of the input digests they write. Undefined when there is no system prompt to carry.
 */
export async function prepareAntigravityAgent(
  command: string,
  input: AgentRuntimeInput,
  env: NodeJS.ProcessEnv,
  check: AntigravityAgentCheckOptions,
): Promise<{ dir: string; hookEvents: string; hookKey: string } | { problem: string } | undefined> {
  const systemPrompt = input.systemPrompt?.trim();
  if (!systemPrompt) return undefined;
  if (!input.systemPromptFilePath) return { problem: 'no runtime directory' };
  const dir = antigravityAgentDir(input.systemPromptFilePath);
  try {
    await writeFileAtomic(
      join(dir, '.agents', 'agents', `${ANTIGRAVITY_AGENT_NAME}.md`),
      antigravityAgentDefinition(systemPrompt, input.cwd),
    );
    await writeFileAtomic(
      join(dir, '.agents', 'hooks.json'),
      antigravityHooksDefinition(process.execPath, antigravityHookScript()),
    );
    await mkdir(join(dir, 'events'), { recursive: true });
    const stdout = await listAntigravityAgents(command, dir, { cwd: input.cwd, env, signal: input.signal }, check);
    const listed = stdout.split(/\r?\n/).some((line) => line.trim() === ANTIGRAVITY_AGENT_NAME);
    return listed
      ? { dir, hookEvents: join(dir, 'events', `${randomUUID()}.jsonl`), hookKey: randomBytes(32).toString('hex') }
      : { problem: '`agy agents` did not list the agent' };
  } catch (error) {
    if (input.signal?.aborted) throw error;
    return { problem: truncateForActivity(errorMessage(error)) };
  }
}

export interface AntigravityAgentCheckOptions {
  killGraceMs?: number;
  timeoutMs?: number;
}

/**
 * Runs `agy --add-dir <dir> agents` and returns what it prints. The check runs
 * while the provider launch permit is held, so it is bounded.
 */
async function listAntigravityAgents(
  command: string,
  dir: string,
  input: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal | undefined },
  options: AntigravityAgentCheckOptions,
): Promise<string> {
  const result = await runAntigravityCommand(command, ['--add-dir', dir, 'agents'], 'agy agents', input, options);
  if (result.code === 0) return result.stdout;
  const detail = result.stderr.trim() ? `: ${result.stderr.trim()}` : '';
  throw new Error(`\`agy agents\` exited with ${result.signal ?? `code ${String(result.code)}`}${detail}`);
}

/** How a bounded `agy` run ended: exit code or signal, the first MiB of stdout, the last 4 KiB of stderr. */
export interface AntigravityCommandResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  stdout: string;
}

/**
 * Runs `agy <args>` to its end, or to `timeoutMs` (it then rejects, naming the run
 * `name`). It starts in a process group of its own, so a wrapper script and the CLI
 * it starts are stopped together: on timeout or abort the group gets SIGTERM, then
 * SIGKILL after a grace period, and the call waits for the group to be gone.
 */
export async function runAntigravityCommand(
  command: string,
  args: string[],
  name: string,
  input: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal | undefined },
  options: AntigravityAgentCheckOptions,
): Promise<AntigravityCommandResult> {
  input.signal?.throwIfAborted();
  const timeoutMs = options.timeoutMs ?? 15_000;
  const killGraceMs = options.killGraceMs ?? 2_000;
  const child = spawn(command, args, {
    cwd: input.cwd,
    detached: true,
    env: input.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    if (stdout.length < 1024 * 1024) stdout += chunk;
  });
  child.stderr.on('data', (chunk: string) => {
    stderr = `${stderr}${chunk}`.slice(-4096);
  });
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  let stopped = false;
  try {
    return await new Promise<AntigravityCommandResult>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal, stderr, stdout }));
      timer = setTimeout(() => {
        stopped = true;
        reject(new Error(`\`${name}\` did not finish within ${timeoutMs} ms`));
      }, timeoutMs);
      onAbort = () => {
        stopped = true;
        reject(input.signal?.reason);
      };
      input.signal?.addEventListener('abort', onAbort, { once: true });
    });
  } finally {
    clearTimeout(timer);
    if (onAbort) input.signal?.removeEventListener('abort', onAbort);
    // A wrapper can exit on SIGTERM and leave the CLI behind, so the whole group is
    // stopped even when the direct child is already gone.
    if (stopped || (child.exitCode === null && child.signalCode === null)) {
      await stopProcessGroup(child.pid, killGraceMs);
    }
  }
}

/** SIGTERM to the process group led by `pid`, SIGKILL after `killGraceMs`, then wait (bounded) for it to be gone. */
async function stopProcessGroup(pid: number | undefined, killGraceMs: number): Promise<void> {
  // pid 0 or below would signal Anima's own process group.
  if (pid === undefined || pid <= 0) return;
  const signalGroup = (signal: NodeJS.Signals | 0): boolean => {
    try {
      process.kill(-pid, signal);
      return true;
    } catch {
      return false;
    }
  };
  const goneWithin = async (ms: number): Promise<boolean> => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      if (!signalGroup(0)) return true;
    }
    return false;
  };
  if (!signalGroup('SIGTERM')) return;
  if (await goneWithin(killGraceMs)) return;
  signalGroup('SIGKILL');
  await goneWithin(1_000);
}

/**
 * The sign-in lives in the OS keyring and `~/.gemini`, both machine-wide, so HOME
 * comes from the service environment rather than an agent's Launch env.
 */
export function antigravityLaunchEnvironment(
  env: NodeJS.ProcessEnv,
  machineEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  const home = machineEnv.HOME?.trim();
  if (home) next.HOME = home;
  return next;
}

/**
 * The Antigravity desktop app installs its own `agy` (an IDE launcher script inside
 * Antigravity.app). Launching that with `acp` would open an editor window instead of
 * an ACP server, so refuse it with a pointer to the CLI.
 */
export function antigravityCommandProblem(
  command: string,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const resolved = resolveExecutable(command, env);
  if (!resolved) return undefined;
  let real = resolved;
  try {
    real = realpathSync(resolved);
  } catch {
    return undefined;
  }
  if (!/\.app[/\\]Contents[/\\]/.test(real) && !/\.wrapper\.sh$/.test(real)) return undefined;
  return (
    `${resolved} is the Antigravity app's editor launcher, not Antigravity CLI. `
    + 'Install Antigravity CLI (it lives in ~/.local/bin/agy) and put it first on PATH, '
    + 'or set the Antigravity command to its full path in Settings → Providers.'
  );
}

function resolveExecutable(command: string, env: NodeJS.ProcessEnv): string | undefined {
  const candidates = command.includes('/') || isAbsolute(command)
    ? [command]
    : (env.PATH ?? '').split(delimiter).filter(Boolean).map((dir) => join(dir, command));
  for (const candidate of candidates) {
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // try the next PATH entry
    }
  }
  return undefined;
}
