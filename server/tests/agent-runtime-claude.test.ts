import { randomUUID } from 'node:crypto';
import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { sleep, waitFor, withTimeout } from './helpers/harness.js';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentRuntime } from '../providers/factory.js';
import { classifyProviderRetry } from '../providers/provider-retry.js';
import {
  CLAUDE_DISABLE_AUTO_MEMORY,
  CLAUDE_DISALLOWED_TOOLS,
  claudeSettingsArgs,
} from '../providers/claude-launch.js';
import type { AgentRuntime, AgentRuntimeFollowupInput, AgentRuntimeFollowupResult, AgentRuntimeResult } from '../providers/contract.js';
import { makeSlackEvent } from './helpers/slack.js';
import { ingestEvent } from './helpers/inbox.js';
import { allActivities, loadState } from './helpers/state.js';
import { activitiesForInboxItemWindow } from '../runtime/item-activities.js';
import { withAnimaHome } from './anima-home.js';
import { agentTokenUsageServiceForAgent } from '../usage/agent-token-usage.service.js';
import { runtimeInput, runtimeFollowupInput, assertFollowupPrompt, providerSessionStartedPayload, runtimeTestEnv } from './helpers/agent-runtime.js';

test('claude-code runtime leaves `--settings` to Runtime Arguments that set it', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-claude-provider-args-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const argvPath = join(stateDir, 'argv.json');
      const fakeClaude = join(stateDir, 'claude');
      await writeFile(
        fakeClaude,
        [
          '#!/usr/bin/env node',
          "import { writeFileSync } from 'node:fs';",
          "import readline from 'node:readline';",
          "writeFileSync(process.env.ARGV_PATH, JSON.stringify(process.argv.slice(2)));",
          "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
          "send({ type: 'system', subtype: 'init', session_id: 'claude-args-session', cwd: process.cwd(), claude_code_version: 'test' });",
          "readline.createInterface({ input: process.stdin }).once('line', () => {",
          "  send({ type: 'assistant', message: { content: [{ type: 'text', text: 'args ok' }] }, session_id: 'claude-args-session' });",
          "  send({ type: 'result', subtype: 'success', result: 'args ok', session_id: 'claude-args-session' });",
          '});',
          '',
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeClaude, 0o755);

      const ctx = await ingestEvent(
        makeSlackEvent({
          channelId: 'D-anima',
          teamId: 'T-demo',
          text: 'check provider args',
          userId: 'U1',
        }),
        { agentId: 'anima', stateDir },
      );
      runtime = createAgentRuntime(
        {
          env: runtimeTestEnv(stateDir, { ARGV_PATH: argvPath }),
          fastMode: true,
          kind: 'claude-code',
        },
        {
          args: [
            '--settings',
            '{"fastMode":false,"outputStyle":"Explanatory"}',
            '--chrome',
            '--profile',
            'team one',
          ],
          command: fakeClaude,
        },
      );

      assert.equal(
        (await runtime.run(await runtimeInput(runtime, ctx, await loadState()))).text,
        'args ok',
      );
      const argv = JSON.parse(await readFile(argvPath, 'utf8')) as string[];
      assert.deepEqual(argv.slice(0, 5), [
        '--settings',
        '{"fastMode":false,"outputStyle":"Explanatory"}',
        '--chrome',
        '--profile',
        'team one',
      ]);
      assert.equal(argv.filter((arg) => arg === '--settings').length, 1);
      assert.equal(argv.includes('--output-format'), true);
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('claude-code runtime streams activity, persists Claude session metadata, and resumes it', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  const previousClaudeProjectsDir = process.env.CLAUDE_PROJECTS_DIR;
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    const callsPath = join(stateDir, 'claude-calls.jsonl');
    const claudeConfigDir = join(stateDir, 'claude-config');
    const claudeMdSentinel = 'VISIBLE_CLAUDE_MD_SENTINEL';
    const existingNativeMemoryPath = join(
      claudeConfigDir,
      'projects',
      'existing-project',
      'memory',
      'MEMORY.md',
    );
    const claudeProjectsDir = join(stateDir, 'claude-projects');
    const claudeSubagentCwd = '/tmp/anima-claude-subagent-cwd';
    const claudeProjectRoot = join(claudeProjectsDir, claudeSubagentCwd.replace(/\/+$/, '').replaceAll('/', '-'));
    const claudeProjectDir = join(claudeProjectRoot, 'claude-session-1', 'subagents');
    const claudeParentTranscriptLog = join(claudeProjectRoot, 'claude-session-1.jsonl');
    const claudeResultSubagentLog = join(claudeProjectDir, 'agent-claude-child-result.jsonl');
    process.env.CLAUDE_PROJECTS_DIR = claudeProjectsDir;
    await mkdir(claudeProjectDir, { recursive: true });
    await mkdir(dirname(existingNativeMemoryPath), { recursive: true });
    await writeFile(join(stateDir, 'CLAUDE.md'), `${claudeMdSentinel}\n`, 'utf8');
    await writeFile(existingNativeMemoryPath, 'existing native auto-memory\n', 'utf8');
    await writeFile(
      join(claudeProjectDir, 'agent-claude-child-meta.meta.json'),
      `${JSON.stringify({ agentType: 'general-purpose', description: 'metadata child', toolUseId: 'toolu_parent_task' })}\n`,
      'utf8',
    );
    await writeFile(
      join(claudeProjectDir, 'agent-claude-child-meta.jsonl'),
      `${JSON.stringify({ agentId: 'claude-child-meta', type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_child_meta_read', name: 'Read' }] } })}\n`,
      'utf8',
    );
    await writeFile(
      join(claudeProjectDir, 'agent-claude-child-result.meta.json'),
      `${JSON.stringify({ agentType: 'general-purpose', description: 'result child', toolUseId: 'toolu_result_task' })}\n`,
      'utf8',
    );
    const fakeClaude = join(stateDir, 'claude');
    await writeFile(
      fakeClaude,
      [
        '#!/usr/bin/env node',
        "import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';",
        "import readline from 'node:readline';",
        "const argv = process.argv.slice(2);",
        "const resumeIndex = argv.indexOf('--resume');",
        "const systemPromptFileIndex = argv.indexOf('--system-prompt-file');",
        "const systemPromptFile = systemPromptFileIndex === -1 ? '' : argv[systemPromptFileIndex + 1];",
        "const systemPrompt = systemPromptFile ? readFileSync(systemPromptFile, 'utf8') : '';",
        'if (argv.includes("-p")) process.exit(41);',
        'if (argv.includes("--append-system-prompt")) process.exit(58);',
        'if (argv.includes("--chrome")) process.exit(63);',
        'if (!argv.includes("--verbose")) process.exit(42);',
        'if (!argv.includes("--include-partial-messages")) process.exit(60);',
        'if (!argv.includes("--include-hook-events")) process.exit(61);',
        `if (argv[argv.indexOf("--disallowedTools") + 1] !== ${JSON.stringify(CLAUDE_DISALLOWED_TOOLS.join(','))}) process.exit(62);`,
        'if (argv[argv.indexOf("--output-format") + 1] !== "stream-json") process.exit(43);',
        'if (argv[argv.indexOf("--permission-mode") + 1] !== "bypassPermissions") process.exit(44);',
        'if (argv[argv.indexOf("--model") + 1] !== "opus[1m]") process.exit(56);',
        'if (argv[argv.indexOf("--effort") + 1] !== "max") process.exit(57);',
        'if (process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW !== "272000") process.exit(59);',
        'if (process.env.MCP_TOOL_TIMEOUT !== "600000") process.exit(66);',
        'if (process.env.CLAUDE_AUTO_BACKGROUND_TASKS !== "1") process.exit(67);',
        'if (process.env.CLAUDE_CODE_TRANSCRIPT_LOCAL_GC !== "1") process.exit(68);',
        `if (process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY !== ${JSON.stringify(CLAUDE_DISABLE_AUTO_MEMORY)}) process.exit(64);`,
        `if (!readFileSync('CLAUDE.md', 'utf8').includes(${JSON.stringify(claudeMdSentinel)})) process.exit(65);`,
        'if (!systemPrompt.includes("You are Anima, general-purpose Anima agent.")) process.exit(53);',
        'if (!systemPrompt.includes("anima message send <target flags>")) process.exit(54);',
        'console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "claude-session-1", cwd: process.env.CLAUDE_SUBAGENT_CWD, claude_code_version: "test", model: "claude-opus-test[1m]", permissionMode: "bypassPermissions", tools: ["Read", "Bash"], mcp_servers: ["filesystem"], agents: ["Explore"], skills: ["frontend"], plugins: ["Browser"], memory_paths: ["/tmp/MEMORY.md"] }));',
        'const rl = readline.createInterface({ input: process.stdin });',
        'let count = 0;',
        "rl.on('line', (line) => {",
        '  count += 1;',
        '  const msg = JSON.parse(line);',
        '  const prompt = msg.message.content[0].text;',
        '  appendFileSync(process.env.CALLS_PATH, JSON.stringify({ argv, count, prompt }) + "\\n");',
        '  if (!prompt.includes("What did I ask?")) process.exit(45);',
        '  if (!prompt.includes("New Slack message:")) process.exit(46);',
        '  if (prompt.includes("\\\"currentEvent\\\"")) process.exit(47);',
        '  if (prompt.includes("You are Anima, general-purpose Anima agent.")) process.exit(51);',
        '  if (prompt.includes("Reply command")) process.exit(52);',
        '  if (count === 2) {',
        '    if (prompt.includes("Recovery context:")) process.exit(49);',
        '    console.log(JSON.stringify({ type: "assistant", parent_tool_use_id: null, message: { model: "claude-opus-test", usage: { input_tokens: 30, cache_read_input_tokens: 300, cache_creation_input_tokens: 7 }, content: [{ type: "text", text: "checking resumed Claude context" }] }, session_id: "claude-session-1" }));',
        // The session ran on the 200K model before; this process runs its 1M variant,
        // which only the first run's mapper heard from `init`.
        '    console.log(JSON.stringify({ type: "result", subtype: "success", result: "second run", session_id: "claude-session-1", duration_ms: 1200, duration_api_ms: 900, ttft_ms: 42, num_turns: 1, usage: { cache_read_input_tokens: 1234, output_tokens: 12, server_tool_use: { web_search_requests: 1, web_fetch_requests: 2 } }, modelUsage: { "claude-opus-test": { contextWindow: 200000, maxOutputTokens: 32000, costUSD: 0.05 }, "claude-opus-test[1m]": { contextWindow: 1000000, maxOutputTokens: 64000, costUSD: 0.02 } }, permission_denials: [{ tool_name: "Bash" }], terminal_reason: "completed", fast_mode_state: "disabled" }));',
        '    return;',
        '  }',
        '  if (resumeIndex !== -1) process.exit(48);',
        '  if (prompt.includes("Recovery context:")) process.exit(50);',
        '  console.log(JSON.stringify({ type: "stream_event", event: { type: "message_start", message: { id: "msg_1", model: "claude-opus-test", usage: { input_tokens: 9, cache_read_input_tokens: 90 } } }, ttft_ms: 42, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "toolu_read_1", name: "Read", input: {}, caller: { type: "model" } } }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", index: 1, delta: { type: "thinking_delta", thinking: "checking the file first" } }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "stream_event", event: { type: "message_delta", delta: { stop_reason: "tool_use", context_management: { applied_edits: [{ type: "clear_tool_uses_20250919" }] } }, usage: { output_tokens: 3 } }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "allowed_warning", rateLimitType: "seven_day", resetsAt: "2026-05-21T00:00:00Z", utilization: 0.26, isUsingOverage: false }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "assistant", message: { usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5 }, content: [{ type: "tool_use", id: "toolu_read_1", name: "Read", input: { file_path: "/tmp/context.md" } }] }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_read_1", content: "file contents should stay out of agent text", is_error: false }] }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "assistant", message: { usage: { input_tokens: 11, cache_read_input_tokens: 200, cache_creation_input_tokens: 6 }, content: [{ type: "tool_use", id: "toolu_skill_1", name: "Skill", input: { skill: "deep-research", args: "research usage telemetry and summarize with citations" } }] }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_task_create_1", name: "TaskCreate", input: { subject: "Trace task activity", activeForm: "Tracing task activity", description: "long internal task description must not enter activity", metadata: { privateValue: "create metadata must not enter task activity", nested: { secret: "create nested metadata" } } } }] }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_task_update_1", name: "TaskUpdate", input: { taskId: "7", status: "completed", activeForm: "Tracing task activity", description: "updated internal task description must not enter activity", metadata: { privateValue: "update metadata must not enter task activity", nested: { secret: "update nested metadata" } } } }] }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "assistant", message: { usage: { input_tokens: 11, cache_read_input_tokens: 200, cache_creation_input_tokens: 6 }, content: [{ type: "tool_use", id: "toolu_anima_1", name: "Bash", input: { command: "ANIMA_HOME=/tmp/anima anima file send --channel C1 /tmp/image.png", description: "Upload file" } }] }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_anima_1", content: "uploaded successfully", is_error: false }] }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "assistant", message: { usage: { input_tokens: 11, cache_read_input_tokens: 200, cache_creation_input_tokens: 6 }, content: [{ type: "tool_use", id: "toolu_parent_task", name: "Task", input: { description: "Research child" } }] }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "assistant", parent_tool_use_id: "toolu_parent_task", agentId: "claude-child-1", attributionAgent: "researcher", slug: "child-researcher", message: { usage: { input_tokens: 11, cache_read_input_tokens: 200, cache_creation_input_tokens: 6 }, content: [{ type: "tool_use", id: "toolu_child_read", name: "Read", input: { file_path: "/tmp/child.md" } }] }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "assistant", parent_tool_use_id: "toolu_parent_task", agentId: "claude-child-1", attributionAgent: "researcher", slug: "child-researcher", message: { usage: { input_tokens: 12, cache_read_input_tokens: 220, cache_creation_input_tokens: 8 }, content: [{ type: "text", text: "child draft summary" }] }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "assistant", agentId: "claude-child-meta", attributionAgent: "general-purpose", message: { usage: { input_tokens: 11, cache_read_input_tokens: 200, cache_creation_input_tokens: 6 }, content: [{ type: "tool_use", id: "toolu_child_meta_read", name: "Read", input: { file_path: "/tmp/child-meta.md" } }] } }));',
        '  console.log(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_bash_1", content: "", is_error: false, tool_use_result: { stdout: "command output", stderr: "", interrupted: false, isImage: false, noOutputExpected: false } }] }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_result_task", name: "Agent", input: { description: "Result child", prompt: "Read the child file." } }] }, session_id: "claude-session-1" }));',
        '  writeFileSync(process.env.CLAUDE_RESULT_SUBAGENT_LOG, [',
        '    JSON.stringify({ agentId: "claude-child-result", type: "user", message: { role: "user", content: "Read the child file." }, cwd: process.env.CLAUDE_SUBAGENT_CWD, sessionId: "claude-session-1" }),',
        '    JSON.stringify({ agentId: "claude-child-result", attributionAgent: "general-purpose", type: "assistant", message: { model: "claude-haiku-4-5-test", content: [{ type: "tool_use", id: "toolu_child_result_read", name: "Read", input: { file_path: "/tmp/child-result.md" } }] }, cwd: process.env.CLAUDE_SUBAGENT_CWD, sessionId: "claude-session-1" }),',
        '    JSON.stringify({ agentId: "claude-child-result", type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_child_result_read", content: "child result contents", is_error: false }] }, cwd: process.env.CLAUDE_SUBAGENT_CWD, sessionId: "claude-session-1" }),',
        '    JSON.stringify({ agentId: "claude-child-result", attributionAgent: "general-purpose", type: "assistant", message: { content: [{ type: "text", text: "child result summary" }] }, cwd: process.env.CLAUDE_SUBAGENT_CWD, sessionId: "claude-session-1" }),',
        '  ].join("\\n") + "\\n", "utf8");',
        '  writeFileSync(process.env.CLAUDE_PARENT_TRANSCRIPT_LOG, JSON.stringify({ type: "user", cwd: process.env.CLAUDE_SUBAGENT_CWD, sessionId: "claude-session-1", message: { content: [{ type: "tool_result", tool_use_id: "toolu_result_task", content: "child result done", is_error: false, tool_use_result: { stdout: "child result done" } }] }, toolUseResult: { status: "completed", agentId: "claude-child-result", agentType: "general-purpose" } }) + "\\n", "utf8");',
        '  console.log(JSON.stringify({ type: "assistant", message: { usage: { input_tokens: 12, cache_read_input_tokens: 220, cache_creation_input_tokens: 8 }, content: [{ type: "text", text: "checking via Claude" }] }, session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "system", subtype: "status", status: "compacting", session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "system", subtype: "compact_boundary", session_id: "claude-session-1" }));',
        '  console.log(JSON.stringify({ type: "result", subtype: "success", result: "first run", session_id: "claude-session-1", duration_ms: 1200, duration_api_ms: 900, ttft_ms: 42, num_turns: 1, usage: { cache_read_input_tokens: 1000, output_tokens: 10, server_tool_use: { web_search_requests: 1, web_fetch_requests: 2 } }, modelUsage: { "claude-opus-test": { contextWindow: 200000, maxOutputTokens: 32000, costUSD: 0.05 } }, permission_denials: [{ tool_name: "Bash" }], terminal_reason: "completed", fast_mode_state: "disabled" }));',
        '  return;',
        '});',
        '',
      ].join('\n'),
      'utf8',
    );
    await chmod(fakeClaude, 0o755);

    const config = { agentId: 'anima', stateDir };
    await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'previous context',
        userId: 'U1',
      }),
      config,
    );
    const firstCtx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'What did I ask?',
        userId: 'U1',
      }),
      config,
    );

    runtime = createAgentRuntime({
      env: {
        CALLS_PATH: callsPath,
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0',
        CLAUDE_CONFIG_DIR: claudeConfigDir,
        ...runtimeTestEnv(stateDir, {
          CLAUDE_RESULT_SUBAGENT_LOG: claudeResultSubagentLog,
          CLAUDE_PARENT_TRANSCRIPT_LOG: claudeParentTranscriptLog,
          CLAUDE_SUBAGENT_CWD: claudeSubagentCwd,
        }),
      },
      kind: 'claude-code',
      model: 'opus[1m]',
      reasoningEffort: 'max',
    });

    assert.equal(
      (await runtime.run(await runtimeInput(runtime, firstCtx, await loadState()))).text,
      'first run',
    );
    assert.equal(runtime.health?.().child?.version, 'test');
    const stateAfterFirst = await loadState();
    assert.equal(stateAfterFirst.sessions.anima?.current?.id, 'claude-session-1');
    const firstActivities = await activitiesForInboxItemWindow('anima', firstCtx.item.id);
    assert.deepEqual(await providerSessionStartedPayload(firstCtx.item.id), { kind: 'claude-code', resumed: false });
    assert.equal(
      firstActivities.find((activity) => activity.type === 'agent.text' && !activity.payload?.['subRunId'])?.payload?.['text'],
      'checking via Claude',
    );
    const providerToolActivity = firstActivities.find((activity) => activity.payload?.['tool'] === 'claude.Read');
    assert.equal(providerToolActivity?.type, 'tool.call.started');
    assert.equal(providerToolActivity?.payload?.['target'], '/tmp/context.md');
    assert.equal(providerToolActivity?.payload?.['providerToolId'], 'toolu_read_1');
    const skillToolActivity = firstActivities.find((activity) => activity.payload?.['providerToolId'] === 'toolu_skill_1');
    assert.equal(skillToolActivity?.type, 'tool.call.started');
    assert.equal(skillToolActivity?.payload?.['providerToolName'], 'Skill');
    assert.equal(skillToolActivity?.payload?.['skill'], 'deep-research');
    assert.equal(skillToolActivity?.payload?.['args'], 'research usage telemetry and summarize with citations');
    assert.equal(skillToolActivity?.payload?.['target'], 'deep-research');
    assert.equal(firstActivities.find((activity) => activity.payload?.['providerToolId'] === 'toolu_parent_task')?.payload?.['target'], 'Research child');
    assert.equal(firstActivities.find((activity) => activity.payload?.['providerToolId'] === 'toolu_result_task')?.payload?.['target'], 'Result child');
    const childToolActivity = firstActivities.find((activity) => activity.payload?.['providerToolId'] === 'toolu_child_read');
    assert.equal(childToolActivity?.type, 'tool.call.started');
    assert.equal(childToolActivity?.payload?.['parentToolCallId'], 'toolu_parent_task');
    assert.equal(childToolActivity?.payload?.['subRunId'], 'claude-child-1');
    assert.equal(childToolActivity?.payload?.['role'], 'researcher');
    assert.equal(childToolActivity?.payload?.['name'], 'child-researcher');
    assert.equal(childToolActivity?.payload?.['depth'], 1);
    const childAgentText = firstActivities.find((activity) => activity.type === 'agent.text' && activity.payload?.['subRunId'] === 'claude-child-1');
    assert.equal(childAgentText?.payload?.['text'], 'child draft summary');
    assert.equal(childAgentText?.payload?.['parentToolCallId'], 'toolu_parent_task');
    const metaChildToolActivity = firstActivities.find((activity) => activity.payload?.['providerToolId'] === 'toolu_child_meta_read');
    assert.equal(metaChildToolActivity?.type, 'tool.call.started');
    assert.equal(metaChildToolActivity?.payload?.['parentToolCallId'], 'toolu_parent_task');
    assert.equal(metaChildToolActivity?.payload?.['subRunId'], 'claude-child-meta');
    assert.equal(metaChildToolActivity?.payload?.['role'], 'general-purpose');
    assert.equal(metaChildToolActivity?.payload?.['name'], 'metadata child');
    const resultChildTools = firstActivities.filter((activity) => activity.payload?.['providerToolId'] === 'toolu_child_result_read');
    assert.equal(resultChildTools.length, 1);
    assert.equal(resultChildTools[0]?.type, 'tool.call.started');
    assert.equal(resultChildTools[0]?.payload?.['parentToolCallId'], 'toolu_result_task');
    assert.equal(resultChildTools[0]?.payload?.['subRunId'], 'claude-child-result');
    assert.equal(resultChildTools[0]?.payload?.['role'], 'general-purpose');
    assert.equal(resultChildTools[0]?.payload?.['name'], 'result child');
    // Subagent model is read from the transcript assistant line and stamped onto
    // every child activity so the dashboard can show what the parent delegated to.
    assert.equal(resultChildTools[0]?.payload?.['model'], 'claude-haiku-4-5-test');
    const resultChildText = firstActivities.find((activity) => activity.type === 'agent.text' && activity.payload?.['subRunId'] === 'claude-child-result');
    assert.equal(resultChildText?.payload?.['text'], 'child result summary');
    assert.equal(resultChildText?.payload?.['model'], 'claude-haiku-4-5-test');
    assert.equal(resultChildText?.payload?.['parentToolCallId'], 'toolu_result_task');
    const taskCreated = firstActivities.find((activity) => activity.payload?.['providerToolId'] === 'toolu_task_create_1');
    assert.equal(taskCreated?.payload?.['taskSubject'], 'Trace task activity');
    assert.equal(taskCreated?.payload?.['taskActiveForm'], 'Tracing task activity');
    assert.equal(taskCreated?.payload?.['target'], 'Trace task activity');
    assert.equal(taskCreated?.payload?.['description'], undefined);
    const taskUpdated = firstActivities.find((activity) => activity.payload?.['providerToolId'] === 'toolu_task_update_1');
    assert.equal(taskUpdated?.payload?.['taskId'], '7');
    assert.equal(taskUpdated?.payload?.['taskStatus'], 'completed');
    assert.equal(taskUpdated?.payload?.['taskActiveForm'], 'Tracing task activity');
    assert.equal(taskUpdated?.payload?.['target'], 'Tracing task activity');
    assert.equal(taskUpdated?.payload?.['description'], undefined);
    for (const task of [taskCreated, taskUpdated]) {
      assert.equal(task?.payload?.['metadata'], undefined);
      const summary = JSON.stringify(task?.payload);
      assert.doesNotMatch(summary!, /internal task description|metadata must not enter task activity|nested metadata/);
    }
    assert.equal(
      allActivities(stateAfterFirst).some((activity) => activity.payload?.['providerToolId'] === 'toolu_anima_1'),
      false,
    );
    assert.equal(
      allActivities(stateAfterFirst).some((activity) => JSON.stringify(activity.payload ?? {}).includes('file contents should stay out of agent text')),
      false,
    );
    assert.equal(
      firstActivities.some((activity) => activity.type === 'tool.call.failed'),
      false,
    );

    const secondCtx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'What did I ask?',
        userId: 'U1',
      }),
      config,
    );
    assert.equal(
      (await runtime.run(await runtimeInput(runtime, secondCtx, await loadState()))).text,
      'second run',
    );

    const stateAfterSecond = await loadState();
    const resumedProviderSession = await providerSessionStartedPayload(secondCtx.item.id);
    assert.equal(resumedProviderSession?.['id'], 'claude-session-1');
    assert.equal(resumedProviderSession?.['kind'], 'claude-code');
    assert.equal(resumedProviderSession?.['resumed'], true);
    const calls = (await readFile(callsPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { argv: string[] });
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.argv.includes('-p'), false);
    assert.equal(calls[0]?.argv.includes('--append-system-prompt'), false);
    assert.equal(calls[0]?.argv.includes('--system-prompt-file'), true);
    assert.equal(calls[0]?.argv.includes('--resume'), false);
    const [settingsFlag, settings] = claudeSettingsArgs({ kind: 'claude-code' });
    assert.equal(calls[0]?.argv[calls[0].argv.indexOf(settingsFlag!) + 1], settings);
    const compactStarted = allActivities(stateAfterSecond).find((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'claude.compact.started');
    const compactCompleted = allActivities(stateAfterSecond).find((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'claude.compact.completed');
    const stats = allActivities(stateAfterSecond).filter((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'claude.session.stats').at(-1);
    const rateLimit = allActivities(stateAfterSecond).find((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'claude.rate_limit');
    assert.ok(compactStarted);
    assert.ok(compactCompleted);
    for (const hiddenEventType of [
      'claude.context.stats',
      'claude.system.init',
      'claude.stream.message_start',
      'claude.stream.message_delta',
      'claude.thinking.delta',
      'provider.reasoning',
      'claude.tool_result',
    ]) {
      assert.equal(
        allActivities(stateAfterSecond).some((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === hiddenEventType),
        false,
      );
    }
    assert.equal(rateLimit?.payload?.['rateLimitType'], 'seven_day');
    assert.equal(rateLimit?.payload?.['utilization'], 0.26);
    assert.equal(stats?.payload?.['model'], 'claude-opus-test[1m]');
    assert.equal(stats?.payload?.['contextWindow'], 1000000);
    const persisted = JSON.parse(await readFile(join(stateDir, 'agents/anima/sessions.json'), 'utf8')) as {
      current?: { id?: string };
      latestProviderStats?: { contextWindow?: number };
    };
    assert.equal(persisted.current?.id, 'claude-session-1');
    assert.equal(persisted.latestProviderStats?.contextWindow, 1000000);
    assert.equal(stats?.payload?.['durationMs'], 1200);
    assert.equal(stats?.payload?.['durationApiMs'], 900);
    assert.equal(stats?.payload?.['numTurns'], 1);
    assert.equal(stats?.payload?.['webSearchRequests'], 1);
    assert.equal(stats?.payload?.['webFetchRequests'], 2);
    assert.equal(stats?.payload?.['maxOutputTokens'], 64000);
    assert.equal(stats?.payload?.['permissionDenialCount'], 1);
    const usage = await agentTokenUsageServiceForAgent('anima').summary({
      agentName: 'Anima',
      from: '2000-01-01',
      through: '2100-01-01',
      timezone: 'UTC',
    });
    assert.equal(usage.totalTokens, 2256);
    assert.equal(usage.reportedRuns, 2);
    assert.equal(usage.unknownRuns, 0);
    assert.equal(await readFile(existingNativeMemoryPath, 'utf8'), 'existing native auto-memory\n');
    await runtime.close?.();
    runtime = undefined;
    });
  } finally {
    await runtime?.close?.();
    if (previousClaudeProjectsDir === undefined) delete process.env.CLAUDE_PROJECTS_DIR;
    else process.env.CLAUDE_PROJECTS_DIR = previousClaudeProjectsDir;
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('claude-code keeps the provider child until background work finishes plus the idle window', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    const releasePath = join(stateDir, 'claude-background-release');
    const fakeClaude = join(stateDir, 'claude');
    await writeFile(
      fakeClaude,
      [
        '#!/usr/bin/env node',
        "import { existsSync } from 'node:fs';",
        "import readline from 'node:readline';",
        "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
        "send({ type: 'system', subtype: 'init', session_id: 'claude-background-session', cwd: process.cwd(), claude_code_version: 'test' });",
        "const rl = readline.createInterface({ input: process.stdin });",
        "rl.once('line', () => {",
        "  send({ type: 'system', subtype: 'task_started', task_id: 'background-agent-1', tool_use_id: 'toolu_background', task_type: 'local_agent', description: 'Background agent', prompt: 'PRIVATE_PROMPT', session_id: 'claude-background-session' });",
        "  send({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'background-agent-1', task_type: 'local_agent', subagent_type: 'general-purpose', description: 'Background agent' }], session_id: 'claude-background-session' });",
        "  send({ type: 'result', subtype: 'success', result: 'main turn done', session_id: 'claude-background-session' });",
        "  const release = setInterval(() => {",
        "    if (!existsSync(process.env.RELEASE_PATH)) return;",
        "    clearInterval(release);",
        "    send({ type: 'system', subtype: 'background_tasks_changed', tasks: [], session_id: 'claude-background-session' });",
        "    send({ type: 'system', subtype: 'task_notification', task_id: 'background-agent-1', status: 'stopped', output_file: '', summary: 'Stopped', session_id: 'claude-background-session' });",
        "  }, 5);",
        "});",
        '',
      ].join('\n'),
      'utf8',
    );
    await chmod(fakeClaude, 0o755);

    const ctx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'Run work in the background.',
        userId: 'U1',
      }),
      { agentId: 'anima', stateDir },
    );
    runtime = createAgentRuntime({
      env: runtimeTestEnv(stateDir, { RELEASE_PATH: releasePath }),
      kind: 'claude-code',
      providerChildIdleTimeoutMs: 50,
    });

    const input = await runtimeInput(runtime, ctx, await loadState());
    assert.equal((await runtime.run(input)).text, 'main turn done');
    assert.equal(runtime.health?.().providerWork?.backgroundTaskCount, 1);
    assert.equal(runtime.health?.().providerWork?.state, 'background');
    assert.deepEqual(runtime.health?.().providerWork?.backgroundEvidence?.listedTaskIds, ['background-agent-1']);
    const [task] = runtime.health?.().providerWork?.backgroundTasks ?? [];
    assert.deepEqual({ ...task, startedAt: undefined }, {
      agentType: 'general-purpose',
      description: 'Background agent',
      id: 'background-agent-1',
      itemId: input.itemId,
      kind: 'subagent',
      startedAt: undefined,
      status: 'running',
      toolCallId: 'toolu_background',
    });
    assert.doesNotMatch(JSON.stringify(runtime.health?.().providerWork), /PRIVATE_/);
    const backgroundStartedAt = runtime.health?.().child?.lastStdoutAt;
    await sleep(100);
    assert.ok(runtime.health?.().child?.alive);

    await writeFile(releasePath, '1', 'utf8');
    await waitFor(
      () => runtime?.health?.().child?.lastStdoutAt !== backgroundStartedAt,
      { description: 'Claude background completion event', timeoutMs: 1_000 },
    );
    await waitFor(
      () => runtime?.health?.().providerWork === undefined,
      { description: 'Claude background status clear', timeoutMs: 1_000 },
    );
    await sleep(20);
    assert.ok(runtime.health?.().child?.alive);
    await waitFor(
      () => runtime?.health?.().child === undefined,
      { description: 'Claude provider child idle reset after background completion', timeoutMs: 1_000 },
    );
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('claude-code bridges an async hook native rewake into the original turn lifecycle', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    const hookReleasePath = join(stateDir, 'claude-hook-release');
    const resultReleasePath = join(stateDir, 'claude-rewake-result-release');
    const fakeClaude = join(stateDir, 'claude');
    await writeFile(
      fakeClaude,
      [
        '#!/usr/bin/env node',
        "import { existsSync } from 'node:fs';",
        "import readline from 'node:readline';",
        "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
        "send({ type: 'system', subtype: 'init', session_id: 'claude-rewake-session', cwd: process.cwd(), claude_code_version: 'test' });",
        "readline.createInterface({ input: process.stdin }).once('line', () => {",
        "  send({ type: 'system', subtype: 'hook_started', hook_id: 'hook-async-rewake', hook_name: 'background-check', hook_event: 'Stop', session_id: 'claude-rewake-session' });",
        "  send({ type: 'result', subtype: 'success', result: 'main turn done', session_id: 'claude-rewake-session' });",
        "  const hookRelease = setInterval(() => {",
        "    if (!existsSync(process.env.HOOK_RELEASE_PATH)) return;",
        "    clearInterval(hookRelease);",
        "    send({ type: 'system', subtype: 'hook_response', hook_id: 'hook-async-rewake', hook_name: 'background-check', hook_event: 'Stop', output: 'retry with feedback', stdout: '', stderr: 'retry with feedback', exit_code: 2, outcome: 'error', session_id: 'claude-rewake-session' });",
        "    send({ type: 'system', subtype: 'turn_starting', mode: 'task-notification', task_id: null, session_id: 'claude-rewake-session' });",
        "    send({ type: 'assistant', message: { content: [{ type: 'text', text: 'native rewake follow-up' }] }, session_id: 'claude-rewake-session' });",
        "    const resultRelease = setInterval(() => {",
        "      if (!existsSync(process.env.RESULT_RELEASE_PATH)) return;",
        "      clearInterval(resultRelease);",
        "      send({ type: 'result', subtype: 'success', result: 'native rewake follow-up', session_id: 'claude-rewake-session' });",
        "    }, 5);",
        "  }, 5);",
        "});",
        '',
      ].join('\n'),
      'utf8',
    );
    await chmod(fakeClaude, 0o755);

    const ctx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'Run a background hook and react to its result.',
        userId: 'U1',
      }),
      { agentId: 'anima', stateDir },
    );
    runtime = createAgentRuntime({
      env: runtimeTestEnv(stateDir, {
        HOOK_RELEASE_PATH: hookReleasePath,
        RESULT_RELEASE_PATH: resultReleasePath,
      }),
      kind: 'claude-code',
      providerChildIdleTimeoutMs: 50,
    });

    assert.equal(
      (await runtime.run(await runtimeInput(runtime, ctx, await loadState()))).text,
      'main turn done',
    );
    assert.equal(runtime.health?.().providerWork?.backgroundTaskCount, 1);
    assert.equal(runtime.health?.().providerWork?.state, 'background');
    assert.deepEqual(runtime.health?.().providerWork?.backgroundHookIds, ['hook-async-rewake']);

    await writeFile(hookReleasePath, '1', 'utf8');
    await waitFor(
      () => runtime?.health?.().providerWork?.state === 'working',
      { description: 'Claude native rewake working state', timeoutMs: 1_000 },
    );
    await waitFor(async () => {
      const activities = await activitiesForInboxItemWindow('anima', ctx.item.id);
      return activities.some((activity) => (
        activity.type === 'agent.text'
        && activity.payload?.['text'] === 'native rewake follow-up'
      ));
    }, { description: 'Claude native rewake activity on original item', timeoutMs: 1_000 });

    await writeFile(resultReleasePath, '1', 'utf8');
    await waitFor(
      () => runtime?.health?.().providerWork === undefined,
      { description: 'Claude native rewake completion', timeoutMs: 1_000 },
    );
    const activities = await activitiesForInboxItemWindow('anima', ctx.item.id);
    assert.equal(
      activities.filter((activity) => activity.type === 'runtime.started').length,
      1,
    );
    assert.equal(
      activities.filter((activity) => activity.type === 'runtime.completed').length,
      1,
    );
    await waitFor(
      () => runtime?.health?.().child === undefined,
      { description: 'Claude provider child idle reset after native rewake', timeoutMs: 1_000 },
    );
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('claude-code keeps native rewake output on its original item while a new wake is queued', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    const nativeReleasePath = join(stateDir, 'claude-native-release');
    const fakeClaude = join(stateDir, 'claude');
    await writeFile(
      fakeClaude,
      [
        '#!/usr/bin/env node',
        "import { existsSync } from 'node:fs';",
        "import readline from 'node:readline';",
        "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
        "send({ type: 'system', subtype: 'init', session_id: 'claude-concurrent-rewake-session', cwd: process.cwd(), claude_code_version: 'test' });",
        "const rl = readline.createInterface({ input: process.stdin });",
        "let promptCount = 0;",
        "rl.on('line', () => {",
        "  promptCount += 1;",
        "  if (promptCount === 1) {",
        "    send({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'background-agent-1', task_type: 'local_agent', description: 'Background agent' }], session_id: 'claude-concurrent-rewake-session' });",
        "    send({ type: 'result', subtype: 'success', result: 'first main turn done', session_id: 'claude-concurrent-rewake-session' });",
        "    return;",
        "  }",
        "  const nativeRelease = setInterval(() => {",
        "    if (!existsSync(process.env.NATIVE_RELEASE_PATH)) return;",
        "    clearInterval(nativeRelease);",
        "    send({ type: 'system', subtype: 'background_tasks_changed', tasks: [], session_id: 'claude-concurrent-rewake-session' });",
        "    send({ type: 'system', subtype: 'task_notification', task_id: 'background-agent-1', status: 'completed', output_file: '', summary: 'Done', session_id: 'claude-concurrent-rewake-session' });",
        "    send({ type: 'system', subtype: 'turn_starting', mode: 'task-notification', task_id: 'background-agent-1', session_id: 'claude-concurrent-rewake-session' });",
        "    send({ type: 'assistant', message: { content: [{ type: 'text', text: 'first item native follow-up' }] }, session_id: 'claude-concurrent-rewake-session' });",
        "    send({ type: 'result', subtype: 'success', result: 'first item native follow-up', session_id: 'claude-concurrent-rewake-session' });",
        "    send({ type: 'system', subtype: 'turn_starting', mode: 'prompt', session_id: 'claude-concurrent-rewake-session' });",
        "    send({ type: 'assistant', message: { content: [{ type: 'text', text: 'second item response' }] }, session_id: 'claude-concurrent-rewake-session' });",
        "    send({ type: 'result', subtype: 'success', session_id: 'claude-concurrent-rewake-session' });",
        "  }, 5);",
        "});",
        '',
      ].join('\n'),
      'utf8',
    );
    await chmod(fakeClaude, 0o755);

    const firstCtx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'Start the background work.',
        ts: '1770000000.000021',
        userId: 'U1',
      }),
      { agentId: 'anima', stateDir },
    );
    const secondCtx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'Handle this next message too.',
        ts: '1770000000.000022',
        userId: 'U1',
      }),
      { agentId: 'anima', stateDir },
    );
    runtime = createAgentRuntime({
      env: runtimeTestEnv(stateDir, { NATIVE_RELEASE_PATH: nativeReleasePath }),
      kind: 'claude-code',
    });

    assert.equal(
      (await runtime.run(await runtimeInput(runtime, firstCtx, await loadState()))).text,
      'first main turn done',
    );
    const secondRun = runtime.run(await runtimeInput(runtime, secondCtx, await loadState()));
    await writeFile(nativeReleasePath, '1', 'utf8');
    assert.equal((await secondRun).text, 'second item response');

    const firstActivities = await activitiesForInboxItemWindow('anima', firstCtx.item.id);
    const secondActivities = await activitiesForInboxItemWindow('anima', secondCtx.item.id);
    assert.equal(
      firstActivities.some((activity) => (
        activity.type === 'agent.text'
        && activity.payload?.['text'] === 'first item native follow-up'
      )),
      true,
    );
    assert.equal(
      secondActivities.some((activity) => (
        activity.type === 'agent.text'
        && activity.payload?.['text'] === 'first item native follow-up'
      )),
      false,
    );
    assert.equal(
      secondActivities.some((activity) => (
        activity.type === 'agent.text'
        && activity.payload?.['text'] === 'second item response'
      )),
      true,
    );
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

for (const exitCode of [0, 1]) for (const source of ['stderr', 'result', 'stderr-result', 'result-stderr']) test(`claude-code runtime retries fresh when persisted session is missing: exit=${exitCode}, source=${source}`, async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    const callsPath = join(stateDir, 'claude-stale-session-calls.jsonl');
    const fakeClaude = join(stateDir, 'claude');
    await writeFile(
      fakeClaude,
      [
        '#!/usr/bin/env node',
        "import { appendFileSync } from 'node:fs';",
        "import readline from 'node:readline';",
        "const argv = process.argv.slice(2);",
        "const rl = readline.createInterface({ input: process.stdin });",
        "rl.once('line', (line) => {",
        "  const prompt = JSON.parse(line).message.content[0].text;",
        "  appendFileSync(process.env.CALLS_PATH, JSON.stringify({ argv, prompt }) + '\\n');",
        "  if (argv.includes('--resume')) {",
        "    // Earlier stderr must not push the message out of the runtime's stderr tail.",
        "    // Exit from the write callback: a pipe write can still be queued on macOS.",
        "    process.stderr.write('x'.repeat(20_000) + '\\n');",
        "    const diagnostic = 'No conversation found with session ID: stale-claude-session\\n';",
        "    const result = JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: [diagnostic.trim()] }) + '\\n';",
        `    const finish = () => process.exit(${exitCode});`,
        `    const source = ${JSON.stringify(source)};`,
        "    if (source.startsWith('result')) process.stdout.write(result, () => source === 'result-stderr' ? process.stderr.write(diagnostic, finish) : finish());",
        "    else process.stderr.write(diagnostic, () => source === 'stderr-result' ? process.stdout.write(result, finish) : finish());",
        "    return;",
        "  }",
        "  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fresh-claude-session', cwd: process.cwd(), claude_code_version: 'test' }));",
        "  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'fresh reply' }] }, session_id: 'fresh-claude-session' }));",
        "  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'fresh run', session_id: 'fresh-claude-session' }));",
        "});",
        '',
      ].join('\n'),
      'utf8',
    );
    await chmod(fakeClaude, 0o755);

    const ctx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'recover after migration',
        userId: 'U1',
      }),
      { agentId: 'anima', stateDir },
    );
    const sessionPath = join(stateDir, 'agents/anima/sessions.json');
    const session = JSON.parse(await readFile(sessionPath, 'utf8')) as Record<string, unknown>;
    await writeFile(
      sessionPath,
      `${JSON.stringify({
        ...session,
        current: {
          id: 'stale-claude-session',
          kind: 'claude-code',
          updatedAt: '2026-05-19T00:00:00.000Z',
        },
      }, null, 2)}\n`,
      'utf8',
    );

    runtime = createAgentRuntime({
      env: {
        CALLS_PATH: callsPath,
        ...runtimeTestEnv(stateDir),
      },
      kind: 'claude-code',
    });
    assert.equal(
      (await runtime.run(await runtimeInput(runtime, ctx, await loadState()))).text,
      'fresh run',
    );

    const calls = (await readFile(callsPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { argv: string[] });
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0]?.argv.slice(calls[0].argv.indexOf('--resume'), calls[0].argv.indexOf('--resume') + 2), ['--resume', 'stale-claude-session']);
    assert.equal(calls[1]?.argv.includes('--resume'), false);

    const state = await loadState();
    assert.equal(state.sessions.anima?.current?.id, 'fresh-claude-session');
    const activities = await activitiesForInboxItemWindow('anima', ctx.item.id);
    assert.ok(activities.some((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'claude.session.resume_missing'));
    assert.ok(activities.some((activity) => activity.type === 'runtime.completed'));
    assert.equal(activities.some((activity) => activity.type === 'runtime.failed'), false);
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

for (const evidence of ['init', 'assistant', 'tool', 'stream', 'native-start', 'hook', 'wrong-id', 'generic', 'fresh'] as const) {
  test(`claude-code missing-session recovery never replays unsafe input: ${evidence}`, async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'anima-claude-missing-guard-'));
    let runtime: AgentRuntime | undefined;
    try {
      await withAnimaHome(stateDir, async () => {
        const callsPath = join(stateDir, 'calls.jsonl'), fakeClaude = join(stateDir, 'claude');
        await writeFile(fakeClaude, [
          '#!/usr/bin/env node',
          "import { appendFileSync } from 'node:fs';",
          "import readline from 'node:readline';",
          `const evidence = ${JSON.stringify(evidence)};`,
          "readline.createInterface({ input: process.stdin }).once('line', (line) => {",
          "  const input = JSON.parse(line);",
          "  appendFileSync(process.env.CALLS_PATH, JSON.stringify(process.argv.slice(2)) + '\\n');",
          "  const events = {",
          "    init: { type: 'system', subtype: 'init', session_id: 'stale-claude-session' },",
          "    assistant: { type: 'assistant', message: { content: [{ type: 'text', text: 'Work began' }] } },",
          "    tool: { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'synthetic-tool', name: 'Bash', input: { command: 'synthetic only' } }] } },",
          "    stream: { type: 'stream_event', event: { type: 'message_start' } },",
          "    'native-start': { type: 'command_lifecycle', command_uuid: input.uuid, state: 'started' },",
          "    hook: { type: 'system', subtype: 'hook_started', hook_id: 'synthetic-hook' },",
          "  };",
          "  const finish = () => process.stderr.write(evidence === 'generic' ? 'Synthetic process failed\\n' : 'No conversation found with session ID: ' + (evidence === 'wrong-id' ? 'another-session' : 'stale-claude-session') + '\\n', () => process.exit(1));",
          "  if (events[evidence]) process.stdout.write(JSON.stringify(events[evidence]) + '\\n', finish); else finish();",
          "});", '',
        ].join('\n'));
        await chmod(fakeClaude, 0o755);
        const ctx = await ingestEvent(makeSlackEvent({ channelId: 'D-control', teamId: 'T-control', text: 'Synthetic input', userId: 'U1' }), { agentId: 'anima', stateDir });
        runtime = createAgentRuntime({ env: runtimeTestEnv(stateDir, { CALLS_PATH: callsPath }), kind: 'claude-code' });
        const input = await runtimeInput(runtime, ctx, await loadState());
        if (evidence !== 'fresh') input.providerSession = { id: 'stale-claude-session', updatedAt: new Date().toISOString() };
        await assert.rejects(runtime.run(input), /exited with code 1/);
        const calls = (await readFile(callsPath, 'utf8')).trim().split('\n');
        assert.equal(calls.length, 1, 'Possible work and unrelated failures must not trigger a fresh execution');
        const activities = await activitiesForInboxItemWindow('anima', ctx.item.id);
        assert.equal(activities.some((a) => a.type === 'runtime.event' && a.payload?.['eventType'] === 'claude.session.resume_missing'), false);
      });
    } finally { await runtime?.close?.(); await rm(stateDir, { force: true, recursive: true }); }
  });
}

test('claude-code missing-session recovery does not replay after a follow-up was written', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-claude-missing-followup-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const callsPath = join(stateDir, 'calls.jsonl');
      const fakeClaude = join(stateDir, 'claude');
      await writeFile(fakeClaude, [
        '#!/usr/bin/env node',
        "import { appendFileSync } from 'node:fs';",
        "import readline from 'node:readline';",
        'let count = 0;',
        "readline.createInterface({ input: process.stdin }).on('line', (line) => {",
        "  appendFileSync(process.env.CALLS_PATH, JSON.stringify({ pid: process.pid, line }) + '\\n');",
        "  if (!process.argv.includes('--resume')) { console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'unexpected fresh replay' })); return; }",
        "  if (++count === 2) process.stderr.write('No conversation found with session ID: stale-claude-session\\n', () => process.exit(1));",
        '});', '',
      ].join('\n'));
      await chmod(fakeClaude, 0o755);
      const config = { agentId: 'anima', stateDir };
      const first = await ingestEvent(makeSlackEvent({ channelId: 'D-control', teamId: 'T-control', text: 'first input', userId: 'U1' }), config);
      const second = await ingestEvent(makeSlackEvent({ channelId: 'D-control', teamId: 'T-control', text: 'follow-up input', userId: 'U1', messageTs: '200.002' }), config);
      runtime = createAgentRuntime({ env: runtimeTestEnv(stateDir, { CALLS_PATH: callsPath }), kind: 'claude-code' });
      const input = await runtimeInput(runtime, first, await loadState());
      input.providerSession = { id: 'stale-claude-session', updatedAt: new Date().toISOString() };
      const rejected = assert.rejects(runtime.run(input), /exited with code 1/);
      await waitFor(async () => (await readFile(callsPath, 'utf8').catch(() => '')).includes('first input'));
      const appended = await runtime.appendToActiveRun(await runtimeFollowupInput(runtime, first, second, await loadState()));
      assert.equal(appended.accepted, true);
      await rejected;
      const calls = (await readFile(callsPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { pid: number });
      assert.equal(calls.length, 2);
      assert.equal(new Set(calls.map((call) => call.pid)).size, 1, 'both inputs were sent to one child, with no fresh replay');
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('claude-code runtime retries transient provider protocol errors before tool use', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
    const callsPath = join(stateDir, 'claude-provider-retry-calls.jsonl');
    const fakeClaude = join(stateDir, 'claude');
    await writeFile(
      fakeClaude,
      [
        '#!/usr/bin/env node',
        "import { appendFileSync } from 'node:fs';",
        "import readline from 'node:readline';",
        "const rl = readline.createInterface({ input: process.stdin });",
        "let count = 0;",
        "rl.on('line', (line) => {",
        "  count += 1;",
        "  appendFileSync(process.env.CALLS_PATH, line + '\\n');",
        "  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-error-session', cwd: process.cwd(), claude_code_version: 'test' }));",
        "  if (count === 1) {",
        "  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'API Error: The socket connection was closed unexpectedly' }] }, session_id: 'claude-error-session', error: 'socket_closed', request_id: 'req-test' }));",
        "  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, api_error_status: 503, result: 'API Error: The socket connection was closed unexpectedly', session_id: 'claude-error-session', usage: { input_tokens: 0, output_tokens: 0 }, terminal_reason: 'completed' }));",
        "    return;",
        "  }",
        "  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'recovered after retry' }] }, session_id: 'claude-error-session' }));",
        "  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'recovered after retry', session_id: 'claude-error-session' }));",
        "});",
        '',
      ].join('\n'),
      'utf8',
    );
    await chmod(fakeClaude, 0o755);

    const config = { agentId: 'anima', stateDir };
    const ctx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'trigger provider error',
        userId: 'U1',
      }),
      config,
    );
    const runtime = createAgentRuntime({
      env: runtimeTestEnv(stateDir, { CALLS_PATH: callsPath }),
      kind: 'claude-code',
    });

    assert.equal(
      (await runtime.run(await runtimeInput(runtime, ctx, await loadState()))).text,
      'recovered after retry',
    );

    const activities = await activitiesForInboxItemWindow('anima', ctx.item.id);
    assert.equal(
      activities.some((activity) => activity.type === 'agent.text' && activity.payload?.['text'] === 'API Error: The socket connection was closed unexpectedly'),
      false,
    );
    assert.ok(activities.some((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'claude.provider.retry'));
    assert.ok(activities.some((activity) => activity.type === 'runtime.completed'));
    assert.equal(activities.some((activity) => activity.type === 'runtime.failed'), false);
    assert.equal((await readFile(callsPath, 'utf8')).trim().split('\n').length, 2);
    const usage = await agentTokenUsageServiceForAgent('anima').summary({
      agentName: 'Anima',
      from: '2000-01-01',
      through: '2100-01-01',
      timezone: 'UTC',
    });
    assert.equal(usage.reportedRuns, 1);
    assert.equal(usage.unknownRuns, 1);
    await runtime.close?.();
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('claude-code runtime does not retry non-transient provider protocol errors', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
    const fakeClaude = join(stateDir, 'claude');
    await writeFile(
      fakeClaude,
      [
        '#!/usr/bin/env node',
        "import readline from 'node:readline';",
        "const rl = readline.createInterface({ input: process.stdin });",
        "rl.once('line', () => {",
        "  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-error-session', cwd: process.cwd(), claude_code_version: 'test' }));",
        "  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Invalid API key' }] }, session_id: 'claude-error-session', error: 'authentication_failed', request_id: 'req-test' }));",
        "  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, api_error_status: 401, result: 'Invalid API key', session_id: 'claude-error-session', usage: { input_tokens: 0, output_tokens: 0 }, terminal_reason: 'completed' }));",
        "});",
        '',
      ].join('\n'),
      'utf8',
    );
    await chmod(fakeClaude, 0o755);

    const config = { agentId: 'anima', stateDir };
    const ctx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'trigger provider error',
        userId: 'U1',
      }),
      config,
    );
    const runtime = createAgentRuntime({
      env: runtimeTestEnv(stateDir),
      kind: 'claude-code',
    });

    await assert.rejects(
      runtime.run(await runtimeInput(runtime, ctx, await loadState())),
      /Invalid API key \(api status 401\)/,
    );

    const activities = await activitiesForInboxItemWindow('anima', ctx.item.id);
    assert.equal(activities.some((activity) => activity.type === 'agent.text'), false);
    const failed = activities.find((activity) => activity.type === 'runtime.failed');
    assert.equal(failed?.payload?.['failureSource'], 'provider');
    assert.equal(failed?.payload?.['providerReason'], 'provider_auth_failed');
    assert.equal(failed?.payload?.['retryable'], false);
    assert.ok(activities.some((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'assistant'));
    await runtime.close?.();
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

const CLAUDE_STALLED_STREAM_ERRORS = [
  'API Error: Response stalled mid-stream. The response above may be incomplete.',
  'API Error: The response stopped arriving. The response above may be incomplete.',
];

for (const providerErrorText of CLAUDE_STALLED_STREAM_ERRORS) {
  test(`claude-code runtime resumes after "${providerErrorText}" when tool use already started`, async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
    try {
      await withAnimaHome(stateDir, async () => {
      const callsPath = join(stateDir, 'claude-provider-tool-error-calls.jsonl');
      const fakeClaude = join(stateDir, 'claude');
      await writeFile(
        fakeClaude,
        [
          '#!/usr/bin/env node',
          "import { appendFileSync } from 'node:fs';",
          "import readline from 'node:readline';",
          "const rl = readline.createInterface({ input: process.stdin });",
          "let count = 0;",
          "rl.on('line', (line) => {",
          "  count += 1;",
          "  appendFileSync(process.env.CALLS_PATH, line + '\\n');",
          "  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-error-session', cwd: process.cwd(), claude_code_version: 'test' }));",
          "  if (count === 1) {",
          "  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_side_effect', name: 'Bash', input: { command: 'touch /tmp/anima-side-effect' } }] }, session_id: 'claude-error-session' }));",
          "  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: process.env.PROVIDER_ERROR_TEXT, session_id: 'claude-error-session', usage: { input_tokens: 0, output_tokens: 0 }, terminal_reason: 'api_error' }));",
          "    return;",
          "  }",
          "  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'continued safely after provider error' }] }, session_id: 'claude-error-session' }));",
          "  console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'continued safely after provider error', session_id: 'claude-error-session' }));",
          "});",
          '',
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeClaude, 0o755);

      const config = { agentId: 'anima', stateDir };
      const ctx = await ingestEvent(
        makeSlackEvent({
          channelId: 'D-anima',
          teamId: 'T-demo',
          text: 'trigger provider error',
          userId: 'U1',
        }),
        config,
      );
      const runtime = createAgentRuntime({
        env: runtimeTestEnv(stateDir, { CALLS_PATH: callsPath, PROVIDER_ERROR_TEXT: providerErrorText }),
        kind: 'claude-code',
      });

      assert.equal(
        (await runtime.run(await runtimeInput(runtime, ctx, await loadState()))).text,
        'continued safely after provider error',
      );

      const activities = await activitiesForInboxItemWindow('anima', ctx.item.id);
      assert.ok(activities.some((activity) => activity.type === 'tool.call.started' && activity.payload?.['providerToolId'] === 'toolu_side_effect'));
      assert.ok(activities.some((activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'claude.provider.resume_retry'));
      assert.ok(activities.some((activity) => activity.type === 'runtime.completed'));
      assert.equal(activities.some((activity) => activity.type === 'runtime.failed'), false);
      const calls = (await readFile(callsPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { message: { content: Array<{ text: string }> } });
      assert.equal(calls.length, 2);
      assert.match(calls[1]?.message.content[0]?.text ?? '', /transient API or transport error/);
      assert.doesNotMatch(calls[1]?.message.content[0]?.text ?? '', /trigger provider error/);
      await runtime.close?.();
      });
    } finally {
      await rm(stateDir, { force: true, recursive: true });
    }
  });
}

test('claude-code stream-json input keeps stdin open for active-run follow-up', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
    const callsPath = join(stateDir, 'claude-stream-input.jsonl');
    const fakeClaude = join(stateDir, 'claude');
    await writeFile(
      fakeClaude,
      [
        '#!/usr/bin/env node',
        "import { appendFileSync } from 'node:fs';",
        "import readline from 'node:readline';",
        "const argv = process.argv.slice(2);",
        "if (argv[argv.indexOf('--input-format') + 1] !== 'stream-json') process.exit(50);",
        "if (argv[argv.indexOf('--output-format') + 1] !== 'stream-json') process.exit(51);",
        "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
        "let count = 0;",
        "send({ type: 'system', subtype: 'init', session_id: 'claude-stream-session', cwd: process.cwd(), claude_code_version: 'test' });",
        "const rl = readline.createInterface({ input: process.stdin });",
        "rl.on('line', (line) => {",
        "  const msg = JSON.parse(line);",
        "  appendFileSync(process.env.CALLS_PATH, JSON.stringify(msg) + '\\n');",
        "  const text = msg.message.content[0].text;",
        "  count += 1;",
        "  if (count === 1 && !text.includes('first message')) process.exit(52);",
        "  if (count === 2) {",
        "    if (!text.includes('second message')) process.exit(53);",
        "    send({ type: 'assistant', message: { content: [{ type: 'text', text: 'handled both messages' }] }, session_id: 'claude-stream-session' });",
        "    send({ type: 'result', subtype: 'success', result: 'stream-json done', session_id: 'claude-stream-session' });",
        "  }",
        "});",
        '',
      ].join('\n'),
      'utf8',
    );
    await chmod(fakeClaude, 0o755);

    const config = { agentId: 'anima', stateDir };
    const firstCtx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'first message',
        userId: 'U1',
      }),
      config,
    );
    const secondCtx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'second message',
        userId: 'U1',
      }),
      config,
    );

    const runtime = createAgentRuntime({
      env: runtimeTestEnv(stateDir, { CALLS_PATH: callsPath }),
      kind: 'claude-code',
    });
    const runPromise = runtime.run(await runtimeInput(runtime, firstCtx, await loadState()));
    await waitFor(async () => (await readFile(callsPath, 'utf8')).includes('first message'));
    const appended = await runtime.appendToActiveRun(await runtimeFollowupInput(runtime, firstCtx, secondCtx, await loadState()));
    assert.equal(appended.accepted, true);
    assert.equal(appended.text, 'appended to Claude stream-json stdin');
    assert.ok(appended.inputReceipt);
    assert.equal((await runPromise).text, 'stream-json done');

    const calls = (await readFile(callsPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { message: { content: Array<{ text: string }> } });
    assert.equal(calls.length, 2);
    assertFollowupPrompt(calls[1]?.message.content[0]?.text ?? '', 'second message');
    await runtime.close?.();
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('claude-code follow-up append waits for compact and tool gates before writing stdin', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    const callsPath = join(stateDir, 'claude-gated-input.jsonl');
    const boundaryPath = join(stateDir, 'claude-gated-boundary');
    const releasePath = join(stateDir, 'claude-gated-release');
    const fakeClaude = join(stateDir, 'claude');
    await writeFile(
      fakeClaude,
      [
        '#!/usr/bin/env node',
        "import { appendFileSync, existsSync } from 'node:fs';",
        "import readline from 'node:readline';",
        "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
        "let count = 0;",
        "send({ type: 'system', subtype: 'init', session_id: 'claude-gated-session', cwd: process.cwd(), claude_code_version: 'test' });",
        "const rl = readline.createInterface({ input: process.stdin });",
        "rl.on('line', (line) => {",
        "  const msg = JSON.parse(line);",
        "  appendFileSync(process.env.CALLS_PATH, JSON.stringify(msg) + '\\n');",
        "  const text = msg.message.content[0].text;",
        "  count += 1;",
        "  if (count === 1) {",
        "    if (!text.includes('first message')) process.exit(52);",
        "    send({ type: 'system', subtype: 'status', status: 'compacting', session_id: 'claude-gated-session' });",
        "    send({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_gate_1', name: 'Read', input: { file_path: '/tmp/gated.md' } }] }, session_id: 'claude-gated-session' });",
        "    const boundary = setInterval(() => {",
        "      if (!existsSync(process.env.BOUNDARY_PATH)) return;",
        "      clearInterval(boundary);",
        "      send({ type: 'system', subtype: 'compact_boundary', session_id: 'claude-gated-session' });",
        "    }, 10);",
        "    const release = setInterval(() => {",
        "      if (!existsSync(process.env.RELEASE_PATH)) return;",
        "      clearInterval(release);",
        "      send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_gate_1', content: 'done', is_error: false }] }, session_id: 'claude-gated-session' });",
        "    }, 10);",
        "    return;",
        "  }",
        "  if (count === 2) {",
        "    if (!text.includes('second message')) process.exit(53);",
        "    send({ type: 'assistant', message: { content: [{ type: 'text', text: 'handled gated follow-up' }] }, session_id: 'claude-gated-session' });",
        "    send({ type: 'result', subtype: 'success', result: 'gated done', session_id: 'claude-gated-session' });",
        "  }",
        "});",
        '',
      ].join('\n'),
      'utf8',
    );
    await chmod(fakeClaude, 0o755);

    const config = { agentId: 'anima', stateDir };
    const firstCtx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'first message',
        userId: 'U1',
      }),
      config,
    );
    const secondCtx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'second message',
        userId: 'U1',
      }),
      config,
    );

    runtime = createAgentRuntime({
      env: runtimeTestEnv(stateDir, {
        BOUNDARY_PATH: boundaryPath,
        CALLS_PATH: callsPath,
        RELEASE_PATH: releasePath,
      }),
      kind: 'claude-code',
    });
    const firstInput = await runtimeInput(runtime, firstCtx, await loadState());
    const gatePersistenceReached = deferredSignal();
    const releaseGatePersistence = deferredSignal();
    const originalEffects = firstInput.effects;
    firstInput.effects = {
      ...originalEffects,
      async recordEvent(payload) {
        await originalEffects.recordEvent(payload);
        if (payload['eventType'] !== 'claude.compact.started') return;
        gatePersistenceReached.resolve();
        await releaseGatePersistence.promise;
      },
    };
    const runPromise = runtime.run(firstInput);
    await waitFor(async () => (await readFile(callsPath, 'utf8')).includes('first message'));
    await withTimeout(gatePersistenceReached.promise, 5_000);
    const activitiesAtBarrier = await activitiesForInboxItemWindow('anima', firstCtx.item.id);
    assert.ok(activitiesAtBarrier.some(
      (activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'claude.compact.started',
    ));
    let appendSettled = false;
    const appendPromise = runtime.appendToActiveRun(
      await runtimeFollowupInput(runtime, firstCtx, secondCtx, await loadState()),
    ).finally(() => {
      appendSettled = true;
    });

    try {
      await nextImmediate();
      assert.equal(appendSettled, false);
      assert.equal((await readFile(callsPath, 'utf8')).trim().split('\n').length, 1);

      releaseGatePersistence.resolve();
      await writeFile(boundaryPath, '1', 'utf8');
      await waitFor(async () => {
        const activities = await activitiesForInboxItemWindow('anima', firstCtx.item.id);
        return activities.some(
          (activity) => activity.type === 'runtime.event' && activity.payload?.['eventType'] === 'claude.compact.completed',
        );
      });
      await nextImmediate();
      assert.equal(appendSettled, false);
      assert.equal((await readFile(callsPath, 'utf8')).trim().split('\n').length, 1);

      await writeFile(releasePath, '1', 'utf8');
      const appended = await withTimeout(appendPromise, 2_000);
      assert.equal(appended.accepted, true);
      assert.equal(appended.text, 'appended to Claude stream-json stdin');
      assert.ok(appended.inputReceipt);
      assert.equal((await withTimeout(runPromise, 2_000)).text, 'gated done');
    } finally {
      releaseGatePersistence.resolve();
      await writeFile(boundaryPath, '1', 'utf8');
      await writeFile(releasePath, '1', 'utf8');
      await Promise.allSettled([
        withTimeout(appendPromise, 2_000),
        withTimeout(runPromise, 2_000),
      ]);
    }

    const calls = (await readFile(callsPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { message: { content: Array<{ text: string }> } });
    assert.equal(calls.length, 2);
    assert.match(calls[1]?.message.content[0]?.text ?? '', /second message/);
    await runtime.close?.();
    runtime = undefined;
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('claude-code closes the tool gate before tool.call.started persists', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
    const callsPath = join(stateDir, 'claude-toolgate-input.jsonl');
    const releasePath = join(stateDir, 'claude-toolgate-release');
    const fakeClaude = join(stateDir, 'claude');
    await writeFile(
      fakeClaude,
      [
        '#!/usr/bin/env node',
        "import { appendFileSync, existsSync } from 'node:fs';",
        "import readline from 'node:readline';",
        "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
        "let count = 0;",
        "send({ type: 'system', subtype: 'init', session_id: 'claude-toolgate-session', cwd: process.cwd(), claude_code_version: 'test' });",
        "const rl = readline.createInterface({ input: process.stdin });",
        "rl.on('line', (line) => {",
        "  const msg = JSON.parse(line);",
        "  appendFileSync(process.env.CALLS_PATH, JSON.stringify(msg) + '\\n');",
        "  const text = msg.message.content[0].text;",
        "  count += 1;",
        "  if (count === 1) {",
        "    if (!text.includes('first message')) process.exit(52);",
        "    send({ type: 'command_lifecycle', command_uuid: crypto.randomUUID(), state: 'queued' });",
        "    send({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_only_1', name: 'Read', input: { file_path: '/tmp/gated.md' } }] }, session_id: 'claude-toolgate-session' });",
        "    const release = setInterval(() => {",
        "      if (!existsSync(process.env.RELEASE_PATH)) return;",
        "      clearInterval(release);",
        "      send({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_only_1', content: 'done', is_error: false }] }, session_id: 'claude-toolgate-session' });",
        "    }, 10);",
        "    return;",
        "  }",
        "  if (count === 2) {",
        "    if (!text.includes('second message')) process.exit(53);",
        "    send({ type: 'assistant', message: { content: [{ type: 'text', text: 'handled tool-gated follow-up' }] }, session_id: 'claude-toolgate-session' });",
        "    send({ type: 'result', subtype: 'success', result: 'tool gated done', session_id: 'claude-toolgate-session' });",
        "  }",
        "});",
        '',
      ].join('\n'),
      'utf8',
    );
    await chmod(fakeClaude, 0o755);

    const config = { agentId: 'anima', stateDir };
    const firstCtx = await ingestEvent(
      makeSlackEvent({ channelId: 'D-anima', teamId: 'T-demo', text: 'first message', userId: 'U1' }),
      config,
    );
    const secondCtx = await ingestEvent(
      makeSlackEvent({ channelId: 'D-anima', teamId: 'T-demo', text: 'second message', userId: 'U1' }),
      config,
    );

    runtime = createAgentRuntime({
      env: runtimeTestEnv(stateDir, { CALLS_PATH: callsPath, RELEASE_PATH: releasePath }),
      kind: 'claude-code',
    });
    const firstInput = await runtimeInput(runtime, firstCtx, await loadState());
    const toolPersistenceReached = deferredSignal();
    const releaseToolPersistence = deferredSignal();
    const originalEffects = firstInput.effects;
    firstInput.effects = {
      ...originalEffects,
      async recordToolStarted(payload) {
        await originalEffects.recordToolStarted(payload);
        if (payload['providerToolId'] !== 'toolu_only_1') return;
        toolPersistenceReached.resolve();
        await releaseToolPersistence.promise;
      },
    };
    const runPromise = runtime.run(firstInput);
    await waitFor(async () => (await readFile(callsPath, 'utf8')).includes('first message'));
    await withTimeout(toolPersistenceReached.promise, 2_000);

    let appendSettled = false;
    const appendPromise = runtime.appendToActiveRun(
      await runtimeFollowupInput(runtime, firstCtx, secondCtx, await loadState()),
    ).finally(() => {
      appendSettled = true;
    });

    try {
      await nextImmediate();
      assert.equal(appendSettled, false);
      assert.equal((await readFile(callsPath, 'utf8')).trim().split('\n').length, 1);

      releaseToolPersistence.resolve();
      await nextImmediate();
      assert.equal(appendSettled, false);

      await writeFile(releasePath, '1', 'utf8');
      const appended = await withTimeout(appendPromise, 2_000);
      assert.equal(appended.accepted, true);
      assert.equal(appended.text, 'appended to Claude stream-json stdin');
      assert.ok(appended.inputReceipt);
      assert.equal((await withTimeout(runPromise, 2_000)).text, 'tool gated done');
    } finally {
      releaseToolPersistence.resolve();
      await writeFile(releasePath, '1', 'utf8');
      await Promise.allSettled([
        withTimeout(appendPromise, 2_000),
        withTimeout(runPromise, 2_000),
      ]);
    }

    const calls = (await readFile(callsPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as { message: { content: Array<{ text: string }> } });
    assert.equal(calls.length, 2);
    assert.match(calls[1]?.message.content[0]?.text ?? '', /second message/);
    await runtime.close?.();
    runtime = undefined;
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

function deferredSignal(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function nextImmediate(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

test('claude-code stream-json input completes when process exits without a result event', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
    const fakeClaude = join(stateDir, 'claude');
    await writeFile(
      fakeClaude,
      [
        '#!/usr/bin/env node',
        "import readline from 'node:readline';",
        "const argv = process.argv.slice(2);",
        "if (argv[argv.indexOf('--input-format') + 1] !== 'stream-json') process.exit(50);",
        "if (argv[argv.indexOf('--output-format') + 1] !== 'stream-json') process.exit(51);",
        "const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');",
        "const rl = readline.createInterface({ input: process.stdin });",
        "rl.once('line', () => {",
        "  send({ type: 'assistant', message: { content: [{ type: 'text', text: 'assistant fallback' }] }, session_id: 'claude-stream-session' });",
        "  process.exit(0);",
        "});",
        '',
      ].join('\n'),
      'utf8',
    );
    await chmod(fakeClaude, 0o755);

    const ctx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'first message',
        userId: 'U1',
      }),
      { agentId: 'anima', stateDir },
    );

    const runtime = createAgentRuntime({
      env: runtimeTestEnv(stateDir),
      kind: 'claude-code',
    });
    const result = await withTimeout(runtime.run(await runtimeInput(runtime, ctx, await loadState())), 5_000);

    assert.equal(result.text, 'assistant fallback');
    const usage = await agentTokenUsageServiceForAgent('anima').summary({
      agentName: 'Anima',
      from: '2000-01-01',
      through: '2100-01-01',
      timezone: 'UTC',
    });
    assert.equal(usage.reportedRuns, 0);
    assert.equal(usage.unknownRuns, 1);
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('claude-code runtime records failed Bash command details', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-runtime-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
    const fakeClaude = join(stateDir, 'claude');
    await writeFile(
      fakeClaude,
      [
        '#!/usr/bin/env node',
        "import readline from 'node:readline';",
        'const rl = readline.createInterface({ input: process.stdin });',
        "rl.once('line', () => {",
        '  console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "claude-bash-session", cwd: process.cwd(), claude_code_version: "test" }));',
        '  console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_bash_1", name: "Bash", input: { command: "pnpm missing-script", description: "Run missing script" } }] }, session_id: "claude-bash-session" }));',
        '  console.log(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_bash_1", content: "ERR_PNPM_NO_SCRIPT Missing script: missing-script", is_error: true }] }, session_id: "claude-bash-session" }));',
        '  console.log(JSON.stringify({ type: "result", subtype: "success", result: "reported failure", session_id: "claude-bash-session" }));',
        '});',
        '',
      ].join('\n'),
      'utf8',
    );
    await chmod(fakeClaude, 0o755);

    const ctx = await ingestEvent(
      makeSlackEvent({
        channelId: 'D-anima',
        teamId: 'T-demo',
        text: 'Run the failing command.',
        userId: 'U1',
      }),
      { agentId: 'anima', stateDir },
    );

    const runtime = createAgentRuntime({
      env: runtimeTestEnv(stateDir),
      kind: 'claude-code',
    });
    const result = await runtime.run(await runtimeInput(runtime, ctx, await loadState()));

    assert.equal(result.text, 'reported failure');
    const activities = await activitiesForInboxItemWindow('anima', ctx.item.id);
    const started = activities.find((activity) => activity.type === 'tool.call.started' && activity.payload?.['providerToolId'] === 'toolu_bash_1');
    const failed = activities.find((activity) => activity.type === 'tool.call.failed' && activity.payload?.['providerToolId'] === 'toolu_bash_1');
    assert.equal(started?.payload?.['tool'], 'claude.Bash');
    assert.equal(started?.payload?.['command'], 'pnpm missing-script');
    assert.equal(started?.payload?.['target'], 'Run missing script');
    assert.equal(failed?.payload?.['tool'], 'claude.Bash');
    assert.equal(failed?.payload?.['command'], 'pnpm missing-script');
    assert.equal(failed?.payload?.['target'], 'Run missing script');
    assert.match(String(failed?.payload?.['error']), /ERR_PNPM_NO_SCRIPT/);
    await runtime.close?.();
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

interface ClaudeLifecycleFixture {
  activeItemId: string;
  append(text: string): Promise<AgentRuntimeFollowupResult>;
  prepareAppend(text: string): Promise<AgentRuntimeFollowupInput>;
  calls(): Promise<Array<{ uuid: string; message: { content: Array<{ text: string }> } }>>;
  completionPersistenceReached: Promise<void>;
  emit(frames: Array<Record<string, unknown>>, final?: boolean): Promise<void>;
  itemsRead: string[];
  releaseToolPersistence(): void;
  releaseCompletionPersistence(): void;
  traces: Array<Record<string, unknown>>;
  runPromise: Promise<AgentRuntimeResult>;
  runtime: AgentRuntime;
}

async function withClaudeLifecycleFixture(
  body: (fixture: ClaudeLifecycleFixture) => Promise<void>,
  options: { slowToolPersistence?: boolean; slowCompletionPersistence?: boolean;
    tracePersistence?: 'slow' | 'failed'; nativeLifecycle?: false } = {},
): Promise<void> {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-claude-lifecycle-'));
  let runtime: AgentRuntime | undefined;
  const releaseTool = deferredSignal();
  const completionPersistence = deferredSignal();
  const releaseCompletion = deferredSignal();
  const releaseTrace = deferredSignal();
  const traces: Array<Record<string, unknown>> = [];
  const itemsRead: string[] = [];
  const traceWrites: Array<Promise<unknown>> = [];
  try {
    await withAnimaHome(stateDir, async () => {
      const callsPath = join(stateDir, 'inputs.jsonl');
      const controlPath = join(stateDir, 'frames.jsonl');
      const fakeClaude = join(stateDir, 'claude');
      await writeFile(controlPath, '', 'utf8');
      await writeFile(fakeClaude, [
        '#!/usr/bin/env node',
        "import { appendFileSync, readFileSync } from 'node:fs';",
        "import readline from 'node:readline';",
        "const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');",
        'const commands = [];',
        "send({ type: 'system', subtype: 'init', session_id: 'lifecycle-session', claude_code_version: 'test' });",
        "readline.createInterface({ input: process.stdin }).on('line', (line) => {",
        '  const value = JSON.parse(line);',
        '  commands.push(value);',
        "  appendFileSync(process.env.CALLS_PATH, line + '\\n');",
        options.nativeLifecycle === false ? '' : "  send({ type: 'command_lifecycle', command_uuid: value.uuid, state: 'queued' });",
        '  if (commands.length !== 1) return;',
        options.nativeLifecycle === false ? '' : "  send({ type: 'command_lifecycle', command_uuid: value.uuid, state: 'started' });",
        "  for (const id of ['native-tool-a', 'native-tool-b']) {",
        "    send({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: '/tmp/tool-path-sentinel' } }] } });",
        '  }',
        '});',
        'let handled = 0;',
        'setInterval(() => {',
        "  const batches = readFileSync(process.env.CONTROL_PATH, 'utf8').trim().split('\\n').filter(Boolean);",
        '  while (handled < batches.length) {',
        '    for (const raw of JSON.parse(batches[handled++])) {',
        '      if (raw.exit !== undefined) process.exit(raw.exit);',
        '      const frame = { ...raw };',
        '      if (frame.commandIndex !== undefined) {',
        '        frame.command_uuid = commands[frame.commandIndex].uuid;',
        '        delete frame.commandIndex;',
        '      }',
        '      send(frame);',
        '    }',
        '  }',
        '}, 5);',
        '',
      ].join('\n'), 'utf8');
      await chmod(fakeClaude, 0o755);
      const ctx = await ingestEvent(makeSlackEvent({
        channelId: 'D-anima', teamId: 'T-demo', text: 'initial native work', userId: 'U1',
      }), { agentId: 'anima', stateDir });
      runtime = createAgentRuntime({
        env: runtimeTestEnv(stateDir, { CALLS_PATH: callsPath, CONTROL_PATH: controlPath, TRACE_SECRET: 'trace-env-secret-sentinel' }),
        kind: 'claude-code',
      });
      const input = await runtimeInput(runtime, ctx, await loadState());
      const firstTool = deferredSignal();
      const bothTools = deferredSignal();
      const markers = new Map<string, ReturnType<typeof deferredSignal>>();
      const effects = input.effects;
      input.effects = {
        ...effects,
        async recordItemsRead(itemIds) {
          itemsRead.push(...itemIds);
          throw new Error('the queue file is locked');
        },
        recordEvent(payload) {
          if (payload['eventType'] !== 'runtime.input.trace') return effects.recordEvent(payload);
          traces.push(payload);
          const write = (async () => {
            if (options.tracePersistence === 'failed') throw new Error('trace-error-secret-sentinel');
            if (options.tracePersistence === 'slow') await releaseTrace.promise;
            await effects.recordEvent(payload);
          })();
          traceWrites.push(write);
          return write;
        },
        async recordRuntime(type, payload) {
          if (type === 'runtime.completed' && options.slowCompletionPersistence) {
            completionPersistence.resolve();
            await releaseCompletion.promise;
          }
          await effects.recordRuntime(type, payload);
        },
        async recordToolStarted(payload) {
          await effects.recordToolStarted(payload);
          if (payload['providerToolId'] === 'native-tool-a') {
            firstTool.resolve();
            if (options.slowToolPersistence) await releaseTool.promise;
          }
          if (payload['providerToolId'] === 'native-tool-b') bothTools.resolve();
        },
        async recordAgentText(text, payload) {
          await effects.recordAgentText(text, payload);
          if (text) markers.get(text)?.resolve();
        },
      };
      const runPromise = runtime.run(input);
      void runPromise.catch(() => {});
      await withTimeout((options.slowToolPersistence ? firstTool : bothTools).promise, 2_000);
      let messageNumber = 0;
      let markerNumber = 0;
      async function prepareAppend(text: string): Promise<AgentRuntimeFollowupInput> {
        const next = await ingestEvent(makeSlackEvent({
          channelId: 'D-anima', teamId: 'T-demo', text, userId: 'U1',
          ts: `1770000000.${String(++messageNumber).padStart(6, '0')}`,
        }), { agentId: 'anima', stateDir });
        return runtimeFollowupInput(runtime!, ctx, next);
      }
      try {
        await body({
          traces,
          itemsRead,
          activeItemId: ctx.item.id,
          completionPersistenceReached: completionPersistence.promise,
          async append(text) {
            return runtime!.appendToActiveRun(await prepareAppend(text));
          },
          prepareAppend,
          async calls() {
            return (await readFile(callsPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
          },
          async emit(frames, final = false) {
            const commandCount = frames.reduce((count, frame) => Math.max(count,
              typeof frame['commandIndex'] === 'number' ? frame['commandIndex'] + 1 : 0,
            ), traces.filter((trace) => trace['phase'] === 'input.written').length);
            if (commandCount > 0) {
              // Native lifecycle frames can only refer to input the CLI received,
              // and the CLI must read every line the runtime wrote before it acts
              // on new frames, or an exit frame can win the race with a follow-up.
              // Use the real event loop while confirmation tests mock setTimeout.
              const deadline = Date.now() + 1_000;
              while ((await readFile(callsPath, 'utf8')).trim().split('\n').filter(Boolean).length < commandCount) {
                assert.ok(Date.now() < deadline, 'mock CLI must consume input before its lifecycle frame');
                await nextImmediate();
              }
            }
            const marker = `lifecycle-fixture-barrier-${++markerNumber}`;
            const signal = deferredSignal();
            if (!final) {
              markers.set(marker, signal);
              frames = [...frames, { type: 'assistant', message: { content: [{ type: 'text', text: marker }] } }];
            }
            await appendFile(controlPath, `${JSON.stringify(frames)}\n`, 'utf8');
            if (!final) await withTimeout(signal.promise, 2_000);
          },
          releaseToolPersistence: releaseTool.resolve,
          releaseCompletionPersistence: releaseCompletion.resolve,
          runPromise,
          runtime: runtime!,
        });
      } finally {
        // Detached observations must finish inside this fixture's home, including
        // exit observations created by close. Never leak writes into the next test.
        releaseTrace.resolve();
        releaseTool.resolve();
        releaseCompletion.resolve();
        await runtime?.close?.();
        await Promise.allSettled(traceWrites);
      }
    });
  } finally {
    // Setup can fail before the inner finally is reached; settle trace writes
    // here too so a timeout is reported instead of rm's ENOTEMPTY.
    releaseTrace.resolve();
    releaseTool.resolve();
    releaseCompletion.resolve();
    await runtime?.close?.();
    await Promise.allSettled(traceWrites);
    await rm(stateDir, { force: true, recursive: true });
  }
}

function nativeCommand(commandIndex: number, state: string): Record<string, unknown> {
  return { type: 'command_lifecycle', commandIndex, state };
}

function nativeToolReturns(): Record<string, unknown> {
  return { type: 'user', message: { content: ['native-tool-b', 'native-tool-a'].map((tool_use_id) => ({
    type: 'tool_result', tool_use_id, content: 'done',
  })) } };
}

test('claude-code native lifecycle permits burst input during tools and slow persistence without releasing drain', async () => {
  await withClaudeLifecycleFixture(async (fixture) => {
    assert.equal((await withTimeout(fixture.append('first followup'), 5_000)).accepted, true);
    assert.equal((await withTimeout(fixture.append('second followup'), 5_000)).accepted, true);
    await waitFor(async () => (await fixture.calls()).length === 3);
    const uuids = (await fixture.calls()).map((call) => call.uuid);
    assert.equal(new Set(uuids).size, 3);
    assert.ok(uuids.every((uuid) => /^[a-f0-9-]{36}$/.test(uuid)));
    assert.equal(fixture.runtime.isProviderQuiescent?.(), false);
    let drained = false;
    const drain = fixture.runtime.requestDrain!({ activeItemId: fixture.activeItemId }).then(() => { drained = true; });
    await nextImmediate();
    assert.equal(drained, false);
    fixture.releaseToolPersistence();
    await fixture.emit([nativeToolReturns(), nativeCommand(1, 'started'), nativeCommand(2, 'started'),
      nativeCommand(1, 'completed'), nativeCommand(2, 'completed')]);
    assert.equal(drained, false);
    await fixture.emit([{ type: 'result', subtype: 'success', result: 'both followups done' }, nativeCommand(0, 'completed')], true);
    assert.equal((await withTimeout(fixture.runPromise, 2_000)).text, 'both followups done');
    await withTimeout(drain, 5_000);
    assert.equal(fixture.runtime.isProviderQuiescent?.(), true);
  }, { slowToolPersistence: true });
});

test('claude-code reports its first prompt and a followup as read once they start, not when they are written', async () => {
  await withClaudeLifecycleFixture(async (fixture) => {
    const prompt = [fixture.activeItemId];
    const first = await fixture.prepareAppend('first followup');
    const second = await fixture.prepareAppend('second followup');
    await fixture.runtime.appendToActiveRun(first);
    await fixture.runtime.appendToActiveRun(second);
    await fixture.emit([nativeCommand(1, 'queued'), nativeCommand(2, 'queued')]);
    assert.deepEqual(fixture.itemsRead, prompt);
    assert.equal(fixture.runtime.reportsItemsRead?.(), true);
    await fixture.emit([nativeToolReturns(), nativeCommand(1, 'started'), nativeCommand(1, 'started')]);
    assert.deepEqual(fixture.itemsRead, [...prompt, ...first.itemIds]);
    // A read that can't be recorded doesn't end the run.
    await fixture.emit([nativeCommand(2, 'started'), nativeCommand(1, 'completed'), nativeCommand(2, 'completed'),
      { type: 'result', subtype: 'success', result: 'done' }, nativeCommand(0, 'completed')], true);
    assert.equal((await withTimeout(fixture.runPromise, 2_000)).text, 'done');
    assert.deepEqual(fixture.itemsRead, [...prompt, ...first.itemIds, ...second.itemIds]);
  });
});

test('claude-code keeps a written followup active across old result and requires its own result as well as completed', async () => {
  await withClaudeLifecycleFixture(async (fixture) => {
    await fixture.append('followup on a new native turn');
    let settled = false;
    void fixture.runPromise.finally(() => { settled = true; });
    await fixture.emit([nativeToolReturns(), { type: 'result', subtype: 'success', result: 'old result' }, nativeCommand(0, 'completed')]);
    assert.equal(settled, false);
    assert.equal(fixture.runtime.isProviderQuiescent?.(), false);
    await fixture.emit([nativeCommand(1, 'started'), nativeCommand(1, 'completed')]);
    assert.equal(settled, false, 'completed is not a native result');
    await fixture.emit([{ type: 'result', subtype: 'success', result: 'new result' }], true);
    assert.equal((await withTimeout(fixture.runPromise, 2_000)).text, 'new result');
  });
});

test('claude-code waits for a standalone input completed frame after its result', async () => {
  await withClaudeLifecycleFixture(async (fixture) => {
    await fixture.append('standalone followup');
    await fixture.emit([nativeToolReturns(), { type: 'result', subtype: 'success', result: 'old result' }, nativeCommand(0, 'completed'), nativeCommand(1, 'started')]);
    let settled = false;
    void fixture.runPromise.finally(() => { settled = true; });
    await fixture.emit([{ type: 'result', subtype: 'success', result: 'standalone result' }]);
    assert.equal(settled, false);
    await fixture.emit([nativeCommand(1, 'completed')], true);
    assert.equal((await withTimeout(fixture.runPromise, 2_000)).text, 'standalone result');
  });
});

for (const boundary of [
  { type: 'system', subtype: 'compact_boundary' },
  { type: 'system', subtype: 'status', compact_result: 'failed' },
]) {
  test(`claude-code native input retains FIFO compression waiting until ${boundary.subtype}`, async () => {
    await withClaudeLifecycleFixture(async (fixture) => {
      await fixture.emit([{ type: 'system', subtype: 'status', status: 'compacting' }]);
      const firstInput = await fixture.prepareAppend('compressed followup one');
      const secondInput = await fixture.prepareAppend('compressed followup two');
      let written = 0;
      const first = fixture.runtime.appendToActiveRun(firstInput).then((value) => { written += 1; return value; });
      const second = fixture.runtime.appendToActiveRun(secondInput).then((value) => { written += 1; return value; });
      await sleep(20);
      assert.equal(written, 0);
      assert.equal((await fixture.calls()).length, 1);
      assert.equal(fixture.traces.filter((trace) => trace['phase'] === 'input.written').length, 1);
      await fixture.emit([boundary]);
      assert.equal((await withTimeout(first, 5_000)).accepted, true);
      assert.equal((await withTimeout(second, 5_000)).accepted, true);
      await waitFor(async () => (await fixture.calls()).length === 3);
      const calls = await fixture.calls();
      const writtenTraces = fixture.traces.filter((trace) => trace['phase'] === 'input.written');
      assert.deepEqual(writtenTraces.map((trace) => trace['nativeInputId']), calls.map((call) => call.uuid));
      assert.deepEqual(writtenTraces.slice(1).map((trace) => trace['batchId']), [firstInput.batchId, secondInput.batchId]);
      assert.match(calls[1]!.message.content[0]!.text, /compressed followup one/);
      assert.match(calls[2]!.message.content[0]!.text, /compressed followup two/);
      await fixture.emit([nativeToolReturns(), nativeCommand(1, 'started'), nativeCommand(2, 'started'),
        nativeCommand(1, 'completed'), nativeCommand(2, 'completed'),
        { type: 'result', subtype: 'success', result: 'compressed followups done' }, nativeCommand(0, 'completed')], true);
      assert.equal((await withTimeout(fixture.runPromise, 2_000)).text, 'compressed followups done');
    });
  });
}

for (const state of ['cancelled', 'discarded', 'refused']) {
  test(`claude-code fails ${state} sent input without replaying it`, async () => {
    await withClaudeLifecycleFixture(async (fixture) => {
      await fixture.append('already sent followup');
      await fixture.emit([nativeCommand(1, state)], true);
      await assert.rejects(fixture.runPromise, new RegExp(`input ${state}`));
      assert.equal((await fixture.calls()).length, 2);
    });
  });
}

test('claude-code rejects sent input on a clean child exit before lifecycle completion', async () => {
  await withClaudeLifecycleFixture(async (fixture) => {
    const accepted = await fixture.append('unconfirmed sent followup');
    await fixture.emit([nativeToolReturns(), { type: 'result', subtype: 'success', result: 'old result' }, nativeCommand(0, 'completed'), { exit: 0 }], true);
    await assert.rejects(fixture.runPromise, /exited before sent input completion was confirmed/);
    const gaps = fixture.traces.filter((trace) => trace['phase'] === 'input.unconfirmed_on_exit');
    assert.ok(gaps.some((trace) => trace['nativeInputId'] === accepted.inputReceipt?.nativeInputId));
    assert.equal((await fixture.calls()).length, 2);
  });
});

test('claude-code does not retry a transient native result after writing a followup', async () => {
  await withClaudeLifecycleFixture(async (fixture) => {
    await fixture.append('sent before provider error');
    await fixture.emit([nativeToolReturns(), {
      type: 'result', subtype: 'error_during_execution', is_error: true, result: 'network connection timeout',
    }], true);
    await assert.rejects(fixture.runPromise, (error) => {
      assert.equal(classifyProviderRetry(error), 'terminal');
      assert.match(String(error), /failed after followup input was sent/);
      return true;
    });
    assert.equal((await fixture.calls()).length, 2);
  });
});

test('claude-code does not replay written followups after a native process crash', async () => {
  await withClaudeLifecycleFixture(async (fixture) => {
    await fixture.append('sent before process crash');
    await fixture.emit([{ exit: 7 }], true);
    await assert.rejects(fixture.runPromise, (error) => {
      assert.equal(classifyProviderRetry(error), 'terminal');
      assert.match(String(error), /runtime exited with code 7/);
      return true;
    });
    assert.equal((await fixture.calls()).length, 2);
  });
});

test('claude-code rejects unwritten compressed input on exit and does not claim append success', async () => {
  await withClaudeLifecycleFixture(async (fixture) => {
    await fixture.emit([{ type: 'system', subtype: 'status', status: 'compacting' }]);
    const input = await fixture.prepareAppend('not written yet');
    const append = fixture.runtime.appendToActiveRun(input);
    void append.catch(() => {});
    await fixture.emit([{ exit: 0 }], true);
    await assert.rejects(append, /before queued input reached stdin/);
    await assert.rejects(fixture.runPromise, /before sent input completion was confirmed/);
    const rejected = fixture.traces.find((trace) => trace['batchId'] === input.batchId);
    assert.equal(rejected?.['phase'], 'input.rejected_before_write');
    assert.equal(rejected?.['nativeInputId'], undefined);
    assert.equal((await fixture.calls()).length, 1);
  });
});

test('claude-code bounds missing input confirmation after a result', async (t) => {
  await withClaudeLifecycleFixture(async (fixture) => {
    await fixture.append('followup missing completed frame');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      await fixture.emit([nativeToolReturns(), nativeCommand(1, 'started'), nativeCommand(1, 'completed'),
        { type: 'result', subtype: 'success', result: 'missing initial completed' }]);
      t.mock.timers.tick(30_000);
      await assert.rejects(fixture.runPromise, /did not confirm sent input completion/);
    } finally {
      t.mock.timers.reset();
    }
  });
});

function holdClaudeFramePersistence(runtime: AgentRuntime, matches: (frame: Record<string, unknown>) => boolean) {
  // Some control frames currently produce no persisted activity. Pause the
  // mapper itself to exercise the control-state/persistence boundary equally.
  const controller = (runtime as unknown as {
    slot: { get(): { currentTurn: { jsonlMapper: { accept(chunk: string): Promise<void> } } } };
  }).slot.get();
  const mapper = controller.currentTurn.jsonlMapper;
  const originalAccept = mapper.accept;
  const entered = deferredSignal();
  const release = deferredSignal();
  mapper.accept = async (chunk) => {
    if (matches(JSON.parse(chunk) as Record<string, unknown>)) {
      entered.resolve();
      await release.promise;
    }
    await originalAccept.call(mapper, chunk);
  };
  return { entered: entered.promise, release: release.resolve };
}

for (const [label, frame, finish] of [
  ['new turn', { type: 'system', subtype: 'turn_starting', mode: 'prompt' }, []],
  ['new tool', { type: 'assistant', message: { content: [{
    type: 'tool_use', id: 'slow-new-tool', name: 'Read', input: { file_path: '/tmp/probe' },
  }] } }, [{ type: 'user', message: { content: [{
    type: 'tool_result', tool_use_id: 'slow-new-tool', content: 'done',
  }] } }]],
  ['compression', { type: 'system', subtype: 'status', status: 'compacting' }, [{ type: 'system', subtype: 'compact_boundary' }]],
] as const) {
  test(`claude-code cancels confirmation grace before slow ${label} persistence`, async (t) => {
    await withClaudeLifecycleFixture(async (fixture) => {
      await fixture.append('followup after old result');
      t.mock.timers.enable({ apis: ['setTimeout'] });
      let hold: ReturnType<typeof holdClaudeFramePersistence> | undefined;
      try {
        await fixture.emit([nativeToolReturns(), { type: 'result', subtype: 'success', result: 'old result' }, nativeCommand(0, 'completed')]);
        hold = holdClaudeFramePersistence(fixture.runtime, (value) => value['type'] === frame.type);
        let settled = false;
        void fixture.runPromise.then(() => { settled = true; }, () => { settled = true; });
        await fixture.emit([frame], true);
        await withTimeout(hold.entered, 5_000);
        assert.equal(fixture.runtime.isProviderQuiescent?.(), false);
        t.mock.timers.tick(30_000);
        await nextImmediate();
        assert.equal(settled, false, 'new native work cancels the old idle deadline before persistence');
        assert.equal(fixture.runtime.health?.().child?.alive, true);
        hold.release();
        await fixture.emit([...finish, nativeCommand(1, 'started'), nativeCommand(1, 'completed'),
          { type: 'result', subtype: 'success', result: 'followup done' }], true);
        assert.equal((await withTimeout(fixture.runPromise, 2_000)).text, 'followup done');
      } finally {
        hold?.release();
        t.mock.timers.reset();
      }
    });
  });
}

test('claude-code cancels confirmation grace when completion arrives before slow persistence', async (t) => {
  await withClaudeLifecycleFixture(async (fixture) => {
    await fixture.append('followup awaiting confirmation');
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let hold: ReturnType<typeof holdClaudeFramePersistence> | undefined;
    try {
      await fixture.emit([nativeToolReturns(), nativeCommand(1, 'started'), nativeCommand(1, 'completed'),
        { type: 'result', subtype: 'success', result: 'followup result' }]);
      hold = holdClaudeFramePersistence(fixture.runtime, (value) => value['type'] === 'command_lifecycle');
      let settled = false;
      void fixture.runPromise.then(() => { settled = true; }, () => { settled = true; });
      await fixture.emit([nativeCommand(0, 'completed')], true);
      await withTimeout(hold.entered, 5_000);
      t.mock.timers.tick(30_000);
      await nextImmediate();
      assert.equal(settled, false, 'confirmed input must not fail while its persistence is pending');
      assert.equal(fixture.runtime.health?.().child?.alive, true);
      hold.release();
      assert.equal((await withTimeout(fixture.runPromise, 2_000)).text, 'followup result');
    } finally {
      hold?.release();
      t.mock.timers.reset();
    }
  });
});

test('claude-code background results cannot satisfy pending native user input', async () => {
  await withClaudeLifecycleFixture(async (fixture) => {
    await fixture.append('human followup');
    await fixture.emit([nativeToolReturns(), nativeCommand(1, 'started'), nativeCommand(1, 'completed'), nativeCommand(0, 'completed'),
      { type: 'system', subtype: 'turn_starting', mode: 'task-notification' },
      { type: 'result', subtype: 'success', result: 'background result' }]);
    assert.equal(fixture.runtime.isProviderQuiescent?.(), false);
    await fixture.emit([{ type: 'system', subtype: 'turn_starting', mode: 'prompt' },
      { type: 'result', subtype: 'success', result: 'human result' }], true);
    assert.equal((await withTimeout(fixture.runPromise, 2_000)).text, 'human result');
  });
});

test('claude-code declines input after native completion while Anima completion persistence is pending', async () => {
  await withClaudeLifecycleFixture(async (fixture) => {
    await fixture.emit([nativeToolReturns(), { type: 'result', subtype: 'success', result: 'finished' }, nativeCommand(0, 'completed')], true);
    await withTimeout(fixture.completionPersistenceReached, 5_000);
    assert.deepEqual(await fixture.append('arrived during runtime.completed persistence'), { accepted: false });
    assert.equal((await fixture.calls()).length, 1);
    fixture.releaseCompletionPersistence();
    assert.equal((await withTimeout(fixture.runPromise, 5_000)).text, 'finished');
  }, { slowCompletionPersistence: true });
});

test('claude-code rejects unwritten compressed followups when the native turn fails', async () => {
  await withClaudeLifecycleFixture(async (fixture) => {
    await fixture.emit([{ type: 'system', subtype: 'status', status: 'compacting' }]);
    const input = await fixture.prepareAppend('unwritten input before error');
    const append = fixture.runtime.appendToActiveRun(input);
    void append.catch(() => {});
    await fixture.emit([{ type: 'result', subtype: 'error_max_turns', is_error: true, result: 'Max turns exceeded' }], true);
    await assert.rejects(append, /Max turns exceeded/);
    await assert.rejects(fixture.runPromise, /Max turns exceeded/);
    assert.equal((await fixture.calls()).length, 1);
  });
});

for (const tracePersistence of ['slow', 'failed'] as const) {
  test(`claude-code correlates multi-item burst input despite ${tracePersistence} trace persistence`, async (t) => {
    t.mock.method(console, 'warn', () => {});
    await withClaudeLifecycleFixture(async (fixture) => {
      const first = await fixture.prepareAppend('trace-private-body-sentinel');
      const second = await fixture.prepareAppend('trace-second-body-sentinel');
      first.itemIds.push(...second.itemIds);
      const firstReceipt = (await withTimeout(fixture.runtime.appendToActiveRun(first), 5_000)).inputReceipt;
      const secondReceipt = (await withTimeout(fixture.runtime.appendToActiveRun(second), 5_000)).inputReceipt;
      assert.ok(firstReceipt && secondReceipt);
      await waitFor(async () => (await fixture.calls()).length === 3);
      const calls = await fixture.calls();
      assert.equal(firstReceipt.nativeInputId, calls[1]!.uuid);
      assert.equal(secondReceipt.nativeInputId, calls[2]!.uuid);
      assert.equal(firstReceipt.controllerInstanceId, secondReceipt.controllerInstanceId);
      assert.notEqual(firstReceipt.nativeInputId, secondReceipt.nativeInputId);
      const firstWritten = fixture.traces.find((row) => row['phase'] === 'input.written' && row['batchId'] === first.batchId);
      assert.deepEqual(firstWritten?.['itemIds'], first.itemIds);
      assert.equal(firstWritten?.['activeItemId'], fixture.activeItemId);
      assert.equal(firstWritten?.['nativeInputId'], firstReceipt.nativeInputId);
      fixture.releaseToolPersistence();
      await fixture.emit([]);
      const beforeUnknown = fixture.traces.length;
      await fixture.emit([{ type: 'command_lifecycle', command_uuid: randomUUID(), state: 'started' }]);
      assert.equal(fixture.traces.length, beforeUnknown, 'unknown UUID cannot claim a batch');
      await fixture.emit([nativeToolReturns(), nativeCommand(1, 'started'), nativeCommand(2, 'started'),
        nativeCommand(1, 'completed'), nativeCommand(2, 'completed'), nativeCommand(0, 'completed'),
        { type: 'result', subtype: 'success', result: 'trace burst done' }], true);
      assert.equal((await withTimeout(fixture.runPromise, 2_000)).text, 'trace burst done');
      assert.equal((await fixture.calls()).length, 3, 'observation cannot replay accepted input');
      const firstStarted = fixture.traces.filter((row) => row['nativeInputId'] === firstReceipt.nativeInputId
        && row['nativeState'] === 'started');
      assert.equal(firstStarted.length, 1, 'multiple items share one native consumption');
      assert.deepEqual(firstStarted[0]?.['itemIds'], first.itemIds);
      const serialized = JSON.stringify(fixture.traces);
      for (const sentinel of ['trace-private-body-sentinel', 'trace-second-body-sentinel',
        'trace-env-secret-sentinel', 'trace-error-secret-sentinel', '/tmp/tool-path-sentinel']) {
        assert.equal(serialized.includes(sentinel), false);
      }
    }, { tracePersistence, slowToolPersistence: true });
  });
}

test('claude-code trace keeps old and background results separate from pending input under slow mapping', async () => {
  await withClaudeLifecycleFixture(async (fixture) => {
    const followup = await fixture.append('new human input');
    await fixture.emit([nativeToolReturns(), { type: 'result', subtype: 'success', result: 'old' }, nativeCommand(0, 'completed')]);
    const hold = holdClaudeFramePersistence(fixture.runtime, (value) => value['type'] === 'command_lifecycle' && value['state'] === 'started');
    try {
      await fixture.emit([nativeCommand(1, 'started')], true);
      await withTimeout(hold.entered, 5_000);
      const started = fixture.traces.find((row) => row['nativeInputId'] === followup.inputReceipt?.nativeInputId
        && row['nativeState'] === 'started');
      assert.ok(started, 'control and observation run before the blocked mapper');
      assert.equal(fixture.runtime.isProviderQuiescent?.(), false);
    } finally {
      hold.release();
    }
    await fixture.emit([{ type: 'system', subtype: 'turn_starting', mode: 'task-notification' },
      { type: 'result', subtype: 'success', result: 'background' }]);
    const results = fixture.traces.filter((row) => row['phase'] === 'result.observed');
    assert.deepEqual(results.map((row) => row['owner']), ['current', 'background']);
    assert.deepEqual(results.map((row) => row['resultOrdinal']), [1, 1]);
    assert.ok(results.every((row) => row['nativeInputId'] === undefined && row['batchId'] === undefined));
    assert.equal(fixture.runtime.isProviderQuiescent?.(), false);
    await fixture.emit([{ type: 'system', subtype: 'turn_starting', mode: 'prompt' }, nativeCommand(1, 'completed'),
      { type: 'result', subtype: 'success', result: 'human' }], true);
    assert.equal((await withTimeout(fixture.runPromise, 2_000)).text, 'human');
    assert.deepEqual(fixture.traces.filter((row) => row['phase'] === 'result.observed')
      .map((row) => row['resultOrdinal']), [1, 1, 2]);
  }, { tracePersistence: 'slow' });
});

test('claude-code legacy capability trace preserves written evidence without inventing consumption', async () => {
  await withClaudeLifecycleFixture(async (fixture) => {
    const input = await fixture.prepareAppend('legacy followup');
    let accepted = false;
    const append = fixture.runtime.appendToActiveRun(input).then((value) => { accepted = true; return value; });
    await fixture.emit([{ type: 'command_lifecycle', command_uuid: randomUUID(), state: 'queued' }]);
    assert.equal(accepted, false, 'unknown lifecycle cannot open the legacy tool gate');
    assert.equal(fixture.traces.filter((row) => row['phase'] === 'input.native_lifecycle').length, 0);
    await fixture.emit([nativeToolReturns()]);
    const receipt = (await withTimeout(append, 5_000)).inputReceipt;
    assert.ok(receipt);
    await waitFor(async () => (await fixture.calls()).length === 2);
    assert.equal(receipt.nativeInputId, (await fixture.calls())[1]!.uuid);
    await fixture.emit([{ type: 'result', subtype: 'success', result: 'legacy done' }], true);
    assert.equal((await withTimeout(fixture.runPromise, 2_000)).text, 'legacy done');
    assert.equal(fixture.traces.filter((row) => row['phase'] === 'input.written').length, 2);
    assert.equal(fixture.traces.filter((row) => row['phase'] === 'input.native_lifecycle').length, 0);
  }, { nativeLifecycle: false });
});

for (const tracePersistence of [undefined, 'slow', 'failed'] as const) {
  test(`claude-code preserves every written input at run failure with ${tracePersistence ?? 'normal'} trace persistence`, async (t) => {
    t.mock.method(console, 'warn', () => {});
    await withClaudeLifecycleFixture(async (fixture) => {
      const firstInput = await fixture.prepareAppend('failure-private-body-sentinel');
      const secondInput = await fixture.prepareAppend('another pending input');
      const first = await fixture.runtime.appendToActiveRun(firstInput);
      const second = await fixture.runtime.appendToActiveRun(secondInput);
      await waitFor(async () => (await fixture.calls()).length === 3);
      await fixture.emit([{ type: 'result', subtype: 'error_max_turns', is_error: true,
        result: 'Max turns exceeded failure-error-secret-sentinel' }], true);
      await assert.rejects(fixture.runPromise, /Max turns exceeded/);
      await fixture.runtime.close?.();
      const calls = await fixture.calls();
      assert.equal(calls.length, 3, 'failed trace cannot replay written inputs');
      const failed = fixture.traces.filter((trace) => trace['phase'] === 'input.run_failed');
      assert.deepEqual(failed.map((trace) => trace['nativeInputId']), calls.map((call) => call.uuid),
        'parent run failure must retain all written input identities even after currentTurn is cleared');
      assert.equal(failed[1]?.['nativeInputId'], first.inputReceipt?.nativeInputId);
      assert.equal(failed[2]?.['nativeInputId'], second.inputReceipt?.nativeInputId);
      assert.deepEqual(failed[1]?.['itemIds'], firstInput.itemIds);
      assert.deepEqual(failed[2]?.['itemIds'], secondInput.itemIds);
      assert.equal(new Set(failed.map((trace) => trace['controllerInstanceId'])).size, 1);
      assert.equal(/failure-private-body-sentinel|failure-error-secret-sentinel/.test(JSON.stringify(failed)), false);
    }, { tracePersistence });
  });
}

test('claude-code exposes separate background list and terminal evidence without guessing that work is idle', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-background-evidence-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(stateDir, async () => {
      const releasePath = join(stateDir, 'release');
      const fakeClaude = join(stateDir, 'claude');
      await writeFile(
        fakeClaude,
        [
          '#!/usr/bin/env node',
          "import {existsSync} from 'node:fs'; import readline from 'node:readline';",
          "const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');",
          "readline.createInterface({input:process.stdin}).once('line',()=>{",
          "send({type:'system',subtype:'background_tasks_changed',tasks:[{task_id:'one',task_type:'local_agent'},{task_id:'two',task_type:'local_agent'}]});",
          "send({type:'result',subtype:'success',result:'done'});",
          "send({type:'system',subtype:'task_notification',task_id:'one',status:'completed',summary:'PRIVATE_COMPLETION_SENTINEL'});",
          "send({type:'system',subtype:'task_notification',task_id:'two',status:'failed',output_file:'PRIVATE_PATH_SENTINEL'});",
          'const timer=setInterval(()=>{if(!existsSync(process.env.RELEASE_PATH))return;clearInterval(timer);',
          "send({type:'system',subtype:'background_tasks_changed',tasks:[]});",
          "send({type:'system',subtype:'task_notification',task_id:'one',status:'stopped'});},5);});",
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeClaude, 0o755);
      const ctx = await ingestEvent(
        makeSlackEvent({
          channelId: 'D-anima',
          teamId: 'T-demo',
          text: 'check background evidence',
          userId: 'U1',
        }),
        { agentId: 'anima', stateDir },
      );
      runtime = createAgentRuntime({
        env: runtimeTestEnv(stateDir, { RELEASE_PATH: releasePath }),
        kind: 'claude-code',
        providerChildIdleTimeoutMs: 50,
      });
      assert.equal(
        (await runtime.run(await runtimeInput(runtime, ctx, await loadState()))).text,
        'done',
      );
      await waitFor(
        () =>
          runtime?.health?.().providerWork?.backgroundEvidence?.terminalNotifications.length === 2,
        { timeoutMs: 1000, description: 'terminal evidence' },
      );
      const work = runtime.health?.().providerWork;
      assert.equal(work?.state, 'background');
      assert.equal(work?.backgroundTaskCount, 2);
      assert.deepEqual(work?.backgroundEvidence?.listedTaskIds, ['one', 'two']);
      assert.deepEqual(
        work?.backgroundEvidence?.terminalNotifications.map((x) => [x.taskId, x.status]),
        [
          ['one', 'completed'],
          ['two', 'failed'],
        ],
      );
      assert.ok(work?.backgroundEvidence?.snapshotReceivedAt);
      assert.match(work.backgroundEvidence.snapshotReceivedAt, /^\d{4}-/);
      assert.equal(JSON.stringify(work).includes('PRIVATE_'), false);
      await sleep(100);
      assert.ok(
        runtime.health?.().child?.alive,
        'terminal edges must not make the native list quiescent',
      );
      await writeFile(releasePath, '1', 'utf8');
      await waitFor(() => runtime?.health?.().providerWork === undefined, {
        timeoutMs: 1000,
        description: 'authoritative empty background list',
      });
      await waitFor(() => runtime?.health?.().child === undefined, {
        timeoutMs: 1000,
        description: 'normal idle child retirement',
      });
    });
  } finally {
    await runtime?.close?.();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('claude-code exposes terminal evidence before a list and clears it for a new child', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-terminal-first-'));
  let runtime: AgentRuntime | undefined;
  const runs: Array<Promise<unknown>> = [];
  try {
    await withAnimaHome(stateDir, async () => {
      const listPath = join(stateDir, 'list');
      const releasePath = join(stateDir, 'release');
      const bootPath = join(stateDir, 'boots');
      const fakeClaude = join(stateDir, 'claude');
      await writeFile(
        fakeClaude,
        [
          '#!/usr/bin/env node',
          "import {existsSync,readFileSync,writeFileSync} from 'node:fs'; import readline from 'node:readline';",
          "const boot=(existsSync(process.env.BOOT_PATH)?Number(readFileSync(process.env.BOOT_PATH,'utf8')):0)+1;writeFileSync(process.env.BOOT_PATH,String(boot));",
          "const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');",
          "readline.createInterface({input:process.stdin}).once('line',()=>{",
          "if(boot===1)send({type:'system',subtype:'task_notification',task_id:'early-task',status:'completed',summary:'PRIVATE_SENTINEL'});",
          "send({type:'system',subtype:'hook_started',hook_id:'keep-working'});let listed=false;",
          "const timer=setInterval(()=>{if(boot===1&&!listed&&existsSync(process.env.LIST_PATH)){listed=true;send({type:'system',subtype:'background_tasks_changed',tasks:[]});}",
          "if(!existsSync(process.env.RELEASE_PATH)||Number(readFileSync(process.env.RELEASE_PATH,'utf8'))<boot)return;clearInterval(timer);",
          "send({type:'system',subtype:'hook_response',hook_id:'keep-working',exit_code:0});send({type:'result',subtype:'success',result:'done-'+boot});},5);});",
        ].join('\n'),
        'utf8',
      );
      await chmod(fakeClaude, 0o755);
      const ctx = await ingestEvent(
        makeSlackEvent({
          channelId: 'D-anima',
          teamId: 'T-demo',
          text: 'terminal first',
          userId: 'U1',
        }),
        { agentId: 'anima', stateDir },
      );
      runtime = createAgentRuntime({
        kind: 'claude-code',
        providerChildIdleTimeoutMs: 50,
        env: runtimeTestEnv(stateDir, {
          BOOT_PATH: bootPath,
          LIST_PATH: listPath,
          RELEASE_PATH: releasePath,
        }),
      });
      const first = runtime.run(await runtimeInput(runtime, ctx, await loadState()));
      runs.push(first);
      first.catch(() => {});
      await waitFor(
        () => !!runtime?.health?.().providerWork?.backgroundHookIds?.includes('keep-working'),
        { timeoutMs: 1000, description: 'terminal-first hook control frame' },
      );
      const work = runtime.health?.().providerWork;
      assert.equal(work?.state, 'working');
      assert.equal(work?.backgroundTaskCount, 1);
      assert.ok(runtime.health?.().child?.alive);
      assert.deepEqual(
        work?.backgroundEvidence?.terminalNotifications.map((x) => [x.taskId, x.status]),
        [['early-task', 'completed']],
      );
      assert.ok(work?.backgroundEvidence);
      for (const field of [
        'snapshotReceivedAt',
        'listedTaskIds',
        'ambientTaskIds',
        'listedTaskIdsTruncated',
      ]) {
        assert.equal(
          Object.hasOwn(work.backgroundEvidence, field),
          false,
          'unobserved list fields stay absent',
        );
      }
      assert.equal(JSON.stringify(work).includes('PRIVATE_SENTINEL'), false);
      await writeFile(listPath, '1', 'utf8');
      await waitFor(
        () => !!runtime?.health?.().providerWork?.backgroundEvidence?.snapshotReceivedAt,
        { timeoutMs: 1000, description: 'observed empty list' },
      );
      const observed = runtime.health?.().providerWork;
      assert.deepEqual(observed?.backgroundEvidence?.listedTaskIds, []);
      assert.deepEqual(
        observed?.backgroundEvidence?.terminalNotifications,
        work.backgroundEvidence.terminalNotifications,
      );
      assert.equal(
        observed?.backgroundTaskCount,
        1,
        'an empty list does not clear the active hook',
      );
      await writeFile(releasePath, '1', 'utf8');
      assert.equal((await first).text, 'done-1');
      await waitFor(() => runtime?.health?.().child === undefined, {
        timeoutMs: 1000,
        description: 'first child retirement',
      });
      const second = runtime.run(await runtimeInput(runtime, ctx, await loadState()));
      runs.push(second);
      second.catch(() => {});
      await waitFor(
        () => !!runtime?.health?.().providerWork?.backgroundHookIds?.includes('keep-working'),
        { timeoutMs: 1000, description: 'new child hook' },
      );
      const fresh = runtime.health?.().providerWork;
      assert.equal(fresh?.backgroundTaskCount, 1);
      assert.equal(
        fresh?.backgroundEvidence,
        undefined,
        'a new child cannot inherit either stream',
      );
      assert.equal(await readFile(bootPath, 'utf8'), '2');
      await writeFile(releasePath, '2', 'utf8');
      assert.equal((await second).text, 'done-2');
    });
  } finally {
    await runtime?.close?.();
    await Promise.allSettled(runs);
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('claude task names survive a controller restart and enrich an ID-only terminal update', async () => {
  const home = await mkdtemp(join(tmpdir(), 'anima-claude-task-restart-'));
  let runtime: AgentRuntime | undefined;
  try {
    await withAnimaHome(home, async () => {
      const fakeClaude = join(home, 'claude');
      await writeFile(fakeClaude, [
        '#!/usr/bin/env node',
        "import readline from 'node:readline';",
        "const send = (value) => process.stdout.write(JSON.stringify({ session_id: 'task-session', parent_tool_use_id: null, ...value }) + '\\n');",
        "send({ type: 'system', subtype: 'init' });",
        "readline.createInterface({ input: process.stdin }).once('line', () => {",
        "  if (process.argv.includes('--resume')) {",
        "    send({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'complete', name: 'TaskUpdate', input: { taskId: '7', status: 'completed' } }] } });",
        "  } else {",
        "    send({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'create', name: 'TaskCreate', input: { subject: 'Trace login failure' } }] } });",
        "    send({ type: 'user', tool_use_result: { task: { id: '7', subject: 'Trace login failure' } }, message: { content: [{ type: 'tool_result', tool_use_id: 'create', is_error: false, content: 'Task #7 created successfully: Trace login failure' }] } });",
        "  }",
        "  send({ type: 'result', subtype: 'success', result: 'done' });",
        '});',
      ].join('\n'));
      await chmod(fakeClaude, 0o755);
      const config = { env: runtimeTestEnv(home), kind: 'claude-code' as const };
      runtime = createAgentRuntime(config, { command: fakeClaude });
      const first = await ingestEvent(makeSlackEvent({ channelId: 'D-task', teamId: 'T-test', text: 'start', userId: 'U1' }), { agentId: 'anima', stateDir: home });
      await runtime.run(await runtimeInput(runtime, first, await loadState()));
      await runtime.close?.();
      runtime = createAgentRuntime(config, { command: fakeClaude });
      const second = await ingestEvent(makeSlackEvent({ channelId: 'D-task', teamId: 'T-test', text: 'finish', userId: 'U1' }), { agentId: 'anima', stateDir: home });
      await runtime.run(await runtimeInput(runtime, second, await loadState()));
      const rows = await activitiesForInboxItemWindow('anima', second.item.id);
      const completed = rows.find((row) => row.payload?.['providerToolId'] === 'complete');
      assert.equal(completed?.payload?.['taskSubject'], 'Trace login failure');
      assert.equal(completed?.payload?.['taskStatus'], 'completed');
      assert.equal(completed?.payload?.['taskId'], '7');
    });
  } finally {
    await runtime?.close?.();
    await rm(home, { recursive: true, force: true });
  }
});
