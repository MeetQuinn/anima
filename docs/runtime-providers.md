# Provider Layer

This document explains the layer where Anima talks to an underlying provider such as Codex, Claude Code, Kimi Code, Grok Build, OpenCode, pi, or Antigravity CLI.

It intentionally does not re-explain chat routing, reminder scheduling, inbox ingestion, or the web app. For the system map, start with [Architecture overview](architecture/overview.md).

## Mental Model

Anima has one durable primary session per agent. Provider sessions are lower-level execution details under that primary session.

The runtime worker owns Anima inbox item execution:

1. claim a queued item;
2. build its `RuntimeItemContext`;
3. use `AgentRuntimeBridge` to turn Anima context into provider-facing input;
4. call the configured provider adapter through `AgentRuntime.run`;
5. append same-session follow-up messages through `AgentRuntime.appendToActiveRun`;
6. complete, fail, or requeue the items;
7. close provider resources when the worker shuts down.

Provider adapters own only the protocol to the underlying CLI process. They do not receive inbox items, Slack or Feishu conversation objects, or agent state. They do not decide chat eligibility, queue priority, reaction policy, prompt construction, or whether visible output should be posted. Visible chat output still has to go through Anima tools from inside the spawned provider process.

The adapter boundary is:

```text
Anima context/state -> AgentRuntimeBridge -> provider-facing prompt/env/sinks -> provider adapter -> CLI process
```

## The Provider Contract

The contract lives in `server/providers/contract.ts`.

```ts
export interface AgentRuntime {
  readonly env?: Record<string, string>;
  readonly kind: string;
  close?(options?: AgentRuntimeCloseOptions): Promise<void>;
  health?(): AgentRuntimeHealth;
  isProviderQuiescent?(): boolean | undefined;
  reportsItemsRead?(): boolean;
  run(input: AgentRuntimeInput): Promise<AgentRuntimeResult>;
  appendToActiveRun(
    input: AgentRuntimeFollowupInput,
  ): Promise<AgentRuntimeFollowupResult>;
  requestDrain?(input: AgentRuntimeDrainInput): Promise<void>;
  waitForProviderQuiescent?(signal?: AbortSignal): Promise<void>;
}
```

`kind` identifies the provider and is also the key used for provider-session storage.

`run` is required. It starts or resumes provider work for one Anima inbox item and resolves when the
provider's main turn is done. A controller may still own provider-native background work after that
point; live background work is exposed through health and keeps the controller non-quiescent.

`appendToActiveRun` is required. It lets the worker send a newly queued same-session item into the active provider context instead of waiting for the active item to finish.

`close` is optional. It is for provider adapters that keep resources alive across items, such as a persistent child process. `AgentRuntimeCloseOptions` lets the caller choose the kill signal and a force-kill deadline.

When a controller starts terminating its child, it sends `SIGTERM` and schedules `SIGKILL` after five seconds by default. A caller can supply a shorter or longer deadline; a concurrent close cannot postpone an already scheduled kill. The terminating child remains visible to health and later close calls until completion, and a new turn waits for that teardown before starting. This covers a Claude child that ignores stop or idle-timeout cancellation; it does not diagnose why the native process stopped making progress.

Controller-style adapters (Codex app-server, Claude stream-json, Kimi ACP, Grok ACP, OpenCode ACP, Antigravity ACP, and pi RPC) may keep a provider child warm after a turn so the next item can reuse the session. Once no item is active, `providerChildIdleTimeoutMs` bounds that warm child before Anima terminates it. Claude, Codex, and Antigravity become fully idle only after their provider-native background work is empty, so a main-turn result cannot terminate live background tasks, terminals, or subagents.

`health` is optional. It returns a snapshot of the adapter's child-process state (whether a child is expected, how the live one looks, and any provider-native background work) for the runtime health service. `providerWork` distinguishes a main turn that also has background work (`working` plus a count) from a completed main turn whose background work remains (`background` plus a count).

`requestDrain` is optional. It asks the adapter to bring the active item to a clean stop; the graceful service restart path uses it so in-flight work finishes or saves its place instead of being dropped.

`isProviderQuiescent` and `waitForProviderQuiescent` are optional. They tell the service host whether the provider still has background work of its own, so that a config reload waits for it. `undefined` means the adapter doesn't know, and only the active item holds a reload back.

`reportsItemsRead` is optional. It says whether the active run reports which items the provider has given to the model (`recordItemsRead` below).

### Runtime Input

`AgentRuntimeInput` contains:

- `itemId`: the Anima inbox item id, used as an Anima-side correlation key;
- `cwd`: the agent home directory for the child process;
- `env`: the complete child environment, already built by Anima;
- `prompt`: the text to send into the provider for this item;
- `systemPrompt`: optional runtime-profile text for providers that accept a separate system prompt;
- `systemPromptFilePath`: where the bridge materializes `systemPrompt` on disk for providers that
  take a file instead of inline text (Claude's `--system-prompt-file`);
- `providerSession`: the provider-native session id, if one exists;
- `signal`: an abort signal controlled by the worker for stop, idle timeout, and shutdown;
- `onActivity`: a heartbeat callback the provider calls when stdout/stderr activity arrives;
- `effects`: a sink for recording activities and persisting provider session ids;
- `suppressFailureRecord`: when true, the adapter skips writing its own `runtime.failed` record;
  the worker sets this because it owns failure recording for the item and wants exactly one final
  record.

The important boundary: `AgentRuntimeInput` does not contain inbox items, Slack or Feishu conversation objects, or the full agent record. Its fields are the provider-facing prompt, system prompt and optional prompt-file path, working directory, environment, current provider-session record, item id, abort signal, activity callback, failure-recording flag, and effect sink.

The worker uses `onActivity` to reset the idle watchdog. If the provider produces no activity for the configured idle timeout, the worker aborts the item. Messages that arrive during the run do not count as activity. When a message is waiting on the run (appended after the provider's last activity, or queued behind it) and the provider has produced no activity for 10 minutes, the worker stops the run early with reason `stalled`, so a provider wedged inside one tool call cannot hold the waiting message until the idle timeout.

When Anima itself goes down during an item, the item and the follow-ups that joined it stay in the queue. After the next start the item continues in the same provider session, behind a note that the runtime restarted, and its follow-ups join it again, oldest first. This holds for `restart`, an upgrade, `stop`, a reboot, and a process that was killed. An item that Anima has gone down on more than three times, planned restarts aside, fails instead, because its own work may be the cause, and the person who asked gets a failure notice.

One run can go on for days and take in hundreds of follow-ups, so most of them are not delivered again when the run ends early. Claude Code reports when it gives a follow-up to the model, and Anima records that as `readAt`. After a failure, a usage limit, a restart, a stop, or a crash:

- a follow-up the agent hasn't read is delivered as usual;
- the last one it read, and the ones it read in the ten minutes before that, are delivered once more behind a note that they are repeated, because the agent may not have finished them. One that was already repeated and isn't the last is left out;
- all others are settled. The session the next run resumes still has them.

The prompt a run begins with can show more than its item: other messages that were waiting, and messages without a wake of their own. The agent may read it minutes later, when it has to compact first. Until it has, the waiting messages stay in the queue as follow-ups of the run, and the item keeps where the conversation cursors stood (`shownAfter`), so a run that ends before that gives all of it back. It counts as read at the agent's first answer or tool call, for Claude Code only after its report. Then those messages are settled.

So a run that fails every time has fewer messages each time. Three cases deliver every follow-up again: a provider that doesn't report reading (all except Claude Code), a session that was replaced because it was corrupt or too large, and a Linear request, which stays open until it is answered.

When a user stop, an agent restart, or a timeout aborts an item, follow-ups handed to the provider after its last activity are requeued rather than failed with the run, since the provider never reached them. A follow-up counts from the moment the worker hands it to the provider, so activity that arrives while the hand-off is still being recorded keeps it with the run. After a `stalled` or idle-timeout stop, the first requeued follow-up carries a note telling the agent its previous run was stopped. A user stop still ends everything appended to the run. A requeued Linear request stays open: the ended run's failure notice does not close it, and the run that picks it up answers it.

### Effects Sink

`AgentRuntimeEffects` is how provider adapters report provider events back to Anima:

- `recordRuntime`: runtime start/completion/failure;
- `recordOutput`: raw stdout/stderr chunks;
- `recordAgentText`: provider assistant text;
- `recordEvent`: provider lifecycle events such as compact or session stats;
- `recordItemsRead`: optional, the items the provider has given to the model. An adapter that calls it says so in `reportsItemsRead()`;
- `recordToolStarted` / `recordToolFailed`: provider-side tool activity;
- `recordUsage`: the tokens a turn used;
- `persistProviderSession`: provider-native session id updates.

The sink is Anima-aware; the adapter is not. `AgentRuntimeBridge` binds the sink to the current agent id, state dir, session, and runtime kind before calling the adapter.

### Runtime Result

`AgentRuntimeResult.text` is internal runtime output. It is useful for logs and inspection, but Anima does not post it to chat automatically. The spawned code agent must call `anima message send` or `anima message update` for visible chat side effects.

## How the Worker Uses Providers

`AgentRuntimeWorker` is the only caller of the provider contract in normal service execution.

For a claimed item:

1. `takeNextRunnable` marks the oldest item that can run as `running` and writes the worker id.
2. `runtimeContextForItemId` rebuilds the full runtime context.
3. The worker starts a parallel follow-up loop (`server/runtime/followup-appender.ts`). When the prompt is built from a conversation's read position, the loop waits until the run has started and that position is saved.
4. `AgentRuntimeBridge` in `server/runtime/runtime-bridge.ts` builds provider-facing `prompt`, `env`, `providerSession`, and `effects`.
5. `runProviderWithCrashRetries` in `server/runtime/provider-runner.ts` calls `agentRuntime.run(providerInput)`, and calls it again after a failure that is worth a retry.
6. On success, the item and its follow-ups are completed.
7. On an error, a user stop, or a timeout, the item fails. When Anima itself stops, the item goes back to the queue and continues after the next start. At a rate limit it goes back until the limit resets, up to six times.
8. `onItemSettled` runs for the active item however the run ended, and for the follow-ups that ended with it; the agent service uses it to remove their processing reactions. It doesn't run for a follow-up that went back to the queue, or when the item's context could not be built.

The agent service adds and removes processing reactions in the background, so neither the provider nor the next item waits on Slack or Feishu. Removes happen one at a time, newest first, and each waits for its add. After a long run with hundreds of appended messages, Slack's rate limit can keep 👀 on old messages for some minutes while the agent is already on new work. When the agent service stops, reactions still waiting for the rate limit stay on.

Only one normal item can be `running` for an agent at a time. Follow-up items are temporarily claimed by the same worker while the active item is still running.

## Active-Run Follow-Up Protocol

Active-run follow-up append is Anima's way to preserve the "one teammate, one primary session" behavior while a provider is busy.

When messages arrive during an active item:

1. ingestion creates a normal queued item for each message;
2. in the follow-up loop, `takeFollowupBatch` claims up to 16 waiting items for the same worker. After a batch goes in, the loop looks for the next one at once; when there is nothing to take, it looks again after 100 ms;
3. the batch goes to the provider as one input. Within it, each item has its own envelope, except that Slack messages from the same channel or DM share one when they were prepared from the conversation's read position (the default; `cursorDelivery.enabled: false` turns it off);
4. `AgentRuntimeBridge` builds one provider-facing follow-up input with `batchId`, `activeItemId`, `itemIds`, and `prompt`. The first item or merged group always goes in, whatever its size. The first later one that would take the prompt past 64 KiB goes back to the queue for the next batch, with everything after it;
5. the loop calls `agentRuntime.appendToActiveRun`;
6. if accepted, the items stay `running`, are marked as appended to the active item, and the batch gets one `runtime.followup_appended` activity;
7. if rejected, the items are requeued. The loop tries again when the adapter says the rejection is `retryable`; otherwise they run after the active item.

A Dreaming item never joins a run this way. It waits for its own.

Accepted follow-up append means the provider adapter has taken responsibility for injecting that message into the active provider context. The follow-up item does not get its own independent provider execution. Settlement depends on the parent outcome:

- normal completion settles the active item and its accepted prompts together;
- final provider failure requeues appended follow-ups;
- restart drain and user stop settle them under the worker's corresponding requeue or failure policy;
- Grok process-crash recovery retains accepted prompts through child replacement and delivers them to the fresh child before their durable rows complete;
- Codex session-corruption recovery requeues appended follow-ups before retrying with a fresh session.

This is why reaction cleanup runs for both the active item and accepted follow-up items: the human sees multiple chat messages being worked on, but the provider sees one active execution context.

## Prompt Boundary

The shared prompt helpers live in `server/runtime/delivery-prompt.ts` and `server/runtime/standing-prompt.ts`. Provider adapters do not call them directly; `server/runtime/runtime-bridge.ts` calls them before invoking the adapter.

The Anima runtime profile tells the provider-side agent how chat side effects work, which `anima` tools exist, and which environment variables are available. This is platform behavior, not provider-specific behavior.

The runtime profile is delivered through provider-native standing-prompt mechanisms. The per-item prompt contains only the current chat or reminder event. It may include "Recovery context" when Anima does not have a persistent provider session yet. Recovery context is a safety net, not the product session model.

## Environment Boundary

`runtimeEnv` builds the child process environment. `AgentRuntimeBridge` calls it and passes the completed env to the adapter.

The important pieces are:

- `ANIMA_AGENT_ID` and `ANIMA_HOME`, so agent-facing CLI tools can locate config and state;
- configured provider env from the agent config;
- a `PATH` that includes Anima's agent-facing CLI.

`runtimeEnv` also sets `ANIMA_INBOX_ITEM_ID` to the item that started the provider child. The child outlives that item, so the value can be stale, and Codex tool shells don't receive it at all. Chat-visible tools therefore resolve the audited item at call time: `--item` first, then the agent's running primary item in the wake queue, then the env value.

Provider code should not read chat credentials directly. It should call `anima message`, `anima reminder`, or `anima subscription` so the side effect is audited against the current item.

Kimi and Grok context caps are server-level provider settings, not agent environment variables.
Before starting a new child, the adapter holds the same machine advisory lease used by provider
launches and applies the persisted cap to the provider's official user-level TOML configuration.
Kimi receives a model-scoped `max_context_size`. Grok receives a session-wide
`auto_compact_threshold_percent` calculated from the largest native context window among configured
Grok models, so the provider's auto-compaction threshold is at or below the selected token count for
every model. An explicit save adopts an existing value for the setting Anima manages by marking and
replacing only that key. After adoption, only Anima-marked keys are updated or removed. Running
provider children are unchanged.

OpenCode authentication follows the same machine-level rule. Provider API keys live in
OpenCode's own credential store after `opencode auth login` (for example
`opencode auth login --provider deepseek`). The OpenCode
adapter pins the auth/config location (`HOME`, XDG, and custom config paths) to the Anima service
environment and removes inline credential/config overrides from each child launch environment, so
an agent-specific Launch env cannot silently replace the shared OpenCode identity.

## Provider Sessions

Provider session ids are stored on Anima's primary session record by provider kind. `AgentRuntimeBridge` reads the current provider session and passes it to the adapter as `providerSession`.

They are used to resume the underlying tool's native context:

- Codex: the stored id is the Codex thread id;
- Claude: the stored id is the Claude Code session id;
- Kimi: the stored id is the Kimi ACP session id;
- Grok: the stored id is the Grok ACP session id;
- OpenCode: the stored id is the OpenCode ACP session id;
- Antigravity: the stored id is the Antigravity ACP session id;
- pi: the stored id is the uuid Anima passes as `--session-id`, which resumes that session or creates it.

When a provider emits a new session id, the adapter calls `effects.persistProviderSession`. The sink updates Anima's primary session record.

Provider sessions are not the Anima product session. If a provider session is compacted, rotated, restarted, or replaced, Anima still has the durable primary session, inbox history, instructions, and activity log.

If a resumed provider session is identified as structurally corrupt, the worker can archive that exact provider session and retry the current inbox item once with a fresh provider session. Any follow-ups already appended to the failed run are requeued before the retry. The recovery writes an automatic `anima.session.rotate` activity. This is separate from ordinary provider-process crash retry: adapters must raise a typed corruption error for a condition they can identify precisely rather than treating every provider failure as damaged session state. Codex currently does this for resumed-session turn desynchronization, the exact missing-tool-output transcript diagnostic, and a resumed session whose request the model endpoint refuses as too large (HTTP 413). Codex compacts on tokens, not bytes, so a history heavy with images can pass an endpoint's size limit before any compaction, and every later turn would fail the same way. An endpoint can also refuse a request it accepts a moment later, so the worker first asks again on the same session after a short wait, recorded as `provider.transient.retry` with attempt 1 of 1, and moves to a fresh session only when the refusal repeats. It moves only when no attempt of the item ran a tool, because a fresh session does not know what an earlier attempt did. A refusal that comes after the turn ran a tool, after an earlier attempt failed another way, or on an item that an earlier run already started before a restart or a dead worker cut it short, fails the item in the ordinary way; the next item meets the refusal on its first request and recovers then. The worker also archives an Antigravity session whose context has reached its limit before the next item starts (see Antigravity CLI below); that rotation records `reason: "context_limit"`.

An item that a restart interrupted resumes with a short note asking the agent to continue it in its provider session, without the item text, because that session already has it. Anima sends the short note only when the activity log shows the provider answered or called a tool for the item since the provider session it resumes became the current one. Otherwise the session may not have the item: the recovery above replaced it, another item's run replaced it or opened a new session id before this one resumed, none is stored for the provider, or the restart came before the prompt arrived. Anima then delivers the item in full under a note that says the task is being sent again.

## Codex Adapter

Implementation: `server/providers/codex.ts`.

Current process model:

- Anima starts one persistent `codex app-server --listen stdio://` process for the runtime worker.
- The Codex thread id is persisted and resumed on later items.
- By default Anima does **not** set `model_auto_compact_token_limit`; Codex uses its own
  context window and auto-compact behavior. Agent config
  `provider.env.ANIMA_CODEX_AUTO_COMPACT_TOKEN_LIMIT` can opt into an Anima-managed limit with a
  positive integer (invalid values fail the run instead of silently falling back). When set,
  Anima also sends `model_auto_compact_token_limit_scope=total`.
- The process stays alive across Anima items until abort or worker shutdown.
- Anima sends the runtime standing prompt through Codex `developerInstructions`; each item input contains only the bridge-built delivery prompt.
- A Codex thread keeps the `developerInstructions` it started with. Resuming it with other ones changes
  nothing the model sees until the thread compacts. So when the agent's role or Anima's standing prompt has
  changed since the thread last got them, Anima adds the current ones to the thread as a developer message
  (`thread/inject_items`) right after it resumes. The stored provider session keeps a hash of the
  instructions the thread has, so they are added once. If Codex refuses the message, Anima logs a warning,
  runs the turn anyway, and tries again the next time it resumes the thread.
- Thread start/resume explicitly sets `approvalPolicy: "never"`, `sandbox: "danger-full-access"`, optional `model`, optional auto-compact config above, and optional `config.model_reasoning_effort`.

Protocol:

1. send JSON-RPC `initialize`;
2. send `thread/start`, or `thread/resume` with `excludeTurns: true` so Codex leaves the thread's turn history out of the response;
3. on a resumed thread whose instructions have changed, send `thread/inject_items` with the current ones;
4. persist the returned thread id as the `codex-cli` provider session;
5. send `turn/start` with the bridge-built delivery prompt;
6. collect `item/agentMessage/delta` notifications as internal text;
7. map provider tool notifications to Anima activities;
8. resolve when `turn/completed` arrives.

After a command execution item or turn completes, Anima calls Codex's
`thread/backgroundTerminals/list` for the current thread. The list is paginated; while it remains
non-empty, Anima polls it every two seconds. A live main turn with terminals reports
`working` plus the terminal count; terminals left after the main turn report `background` plus the
count. Each listed terminal also becomes a `providerWork.backgroundTasks` entry (up to 32) of
type `shell`: its process id, its command as one line of at most 200 characters, the command
item id as the launching tool call, and the time and Anima item at which Anima first listed it;
Codex reports no start time. Listing does not count as meaningful provider activity, and pending list refreshes or live
terminals keep the controller non-quiescent so idle cleanup and configuration reload cannot tear
them down. Older Codex versions that do not implement the method continue without background-
terminal reporting instead of failing the turn.

Model menu:

- The dashboard's Codex model and effort menus come from a short-lived `codex app-server`
  that the server starts for each availability check: `initialize`, then `model/list` (following
  `nextCursor` to the last page), then exit. It runs from `$ANIMA_HOME/cache/codex-model-probe` and
  starts no thread. Hidden models are left out, and each model's `supportedReasoningEfforts` is its
  effort menu. A list still paging after 100 pages counts as a failed read. The probe does not read
  stderr, so it is not piped; the agy and Grok probes do the same. The app-server runs in a process
  group of its own, and the whole group ends with the probe, so a `codex` wrapper script cannot
  leave the native binary running.
- The catalog entry's `liveModels` flag marks this. Unlike `dynamicModels`, the provider never
  waits on the live read: when it fails, the built-in Codex list and menus are used.
- The menu keeps Anima's default model when the live list has it, else Codex's `isDefault`.
- The effort menu shows the live levels the built-in catalog also accepts for that model (the
  full Codex list for a model the catalog does not name). Saves are validated against the
  built-in catalog as before, so the menu never offers a level a save would reject.
- When the dashboard switches an agent to a model with no effort menu, it sends
  `reasoningEffort: null`, which clears the saved level, and the next thread starts (or resumes)
  without `model_reasoning_effort`. A save that keeps the model and does not touch the level
  leaves the saved level alone.
- The live read can answer after the operator picks a model. A level for a newly picked model,
  or one picked by hand, follows the model's latest menu in what the dashboard shows and sends;
  when that menu is empty, the modal sends `null`. The Runtime modal builds the update again when
  the restart confirm is accepted.
- A model picked in the Runtime modal that the latest list no longer has blocks Save until another
  model is picked; if the list drops it while the restart confirm is open, the modal returns to the
  editor. The agent's saved model stays when the list lacks it and only other fields change.

Active-run follow-up:

- Once `turn/start` returns a turn id, the adapter exposes that id as ready.
- `appendToActiveRun` sends `turn/steer` with `expectedTurnId`.
- If Codex accepts the request, the worker marks the new queued item completed as part of the active item.

Activity mapping:

- `item/started` can become `tool.call.started`;
- failed command/file/MCP/web-search items can become `tool.call.failed`;
- `contextCompaction` items become `runtime.event` `codex.compact.started` / `codex.compact.completed` / `codex.compact.failed`;
- `turn/completed` usage/model/status data becomes `runtime.event` `codex.session.stats`;
- assistant text deltas are accumulated and returned as internal `AgentRuntimeResult.text`.

## Claude Adapter

Implementation: `server/providers/claude.ts`.

Claude Code uses the stream-json transport over stdio. (A tmux transport existed until 2026-07;
it was removed as unused; git history has it if ever needed.) The launch pieces live in
`server/providers/claude-launch.ts`: the common CLI flags, the provider env defaults, and the
system-prompt file written from `systemPromptFilePath`.

Current process model:

- Anima starts one persistent `claude` process for the runtime worker.
- It uses stream-json input/output over stdio.
- It intentionally does not use `claude -p`.
- If Anima has a stored Claude session id, startup includes `--resume <session_id>`.
- Anima passes one `--settings` JSON to every child, unless Runtime Arguments set
  `--settings` themselves: Claude Code uses only the last one it is given.
- That JSON has a `PreCompact` hook whose output Claude Code adds to its own
  instructions for the summary, for automatic compaction and `/compact` alike. It asks
  for a short summary that is written new each time and keeps what is still open, the
  standing limits and what the agent has learned (`CLAUDE_COMPACT_INSTRUCTIONS` in
  `server/providers/claude-launch.ts`). Without it, each summary carries the earlier
  ones over. In a session that lives for weeks it keeps growing, and the agent can't
  answer while it is written. `disableAllHooks` in the user's own Claude settings
  turns this off too.
- Agent config `provider.fastMode: true` requests Claude Code fast mode for that
  child with `"fastMode":true` in the same JSON.
  It is an opt-in request, not an availability claim: Team and Enterprise owners
  must enable fast mode and usage credits, and Claude can fall back to standard
  speed. Provider result events remain the authority for the observed
  `fast_mode_state`.
- The adapter sets `CLAUDE_CODE_AUTO_COMPACT_WINDOW=272000` by default to match Codex's current `gpt-5.5` context-window budget; agent config `provider.env` can override it.
- The adapter sets `CLAUDE_AUTO_BACKGROUND_TASKS=1` by default. Claude Code then moves a subagent or MCP tool call that runs longer than about 2 minutes to the background, which it otherwise does only in interactive sessions. The agent can finish its turn and handle other items; when the call ends, Claude Code reports it as a task notification and starts a turn for the result, which Anima attaches to the originating item. Agent config `provider.env` can set it to `0` to keep these calls in the foreground.
- The adapter sets `MCP_TOOL_TIMEOUT=600000` (10 minutes) by default. Claude Code's own default is about 28 hours. A stdio server that stops answering is aborted only by Claude Code's 30-minute idle check, and a call that moved to the background keeps the agent's Claude process from going idle until it ends. With the limit, the call fails after 10 minutes and Claude gets the error. For HTTP and SSE servers the value also raises Claude Code's per-request limit from 60 seconds to 10 minutes; their 5-minute idle check still applies. Agent config `provider.env` can override it, and an MCP server's own `timeout` setting takes precedence for that server.
- The adapter sets `CLAUDE_CODE_TRANSCRIPT_LOCAL_GC=1` by default. Claude Code otherwise keeps every line of a session transcript under `~/.claude/projects/`, and a long-lived agent session can grow to gigabytes. With it set, after each compaction Claude Code removes the history from before that compaction once the file is larger than 5 MB (from 2.1.296 it skips a rewrite that would shrink the file by less than 10%); resuming restores the same conversation. The variable needs Claude Code 2.1.287 or later; use 2.1.304 or later, which fixes two cases where a trim dropped a message from the saved transcript. Anima's fallback scan of the parent transcript for subagent results then reads a smaller file. If a trim removes a subagent's result line before that scan, the subagent events Anima already received on stdout stay unlinked, and events that exist only in the subagent's own transcript may not be read back, so they can be missing from activity. Agent config `provider.env` can set it to `0`.
- The process stays alive across Anima items until abort or worker shutdown.

Claude Code remains responsible for its native background tasks and async-hook auto-rewake. Anima
consumes the replace-all `background_tasks_changed` signal and hook lifecycle events to publish
`providerWork`: an active or auto-rewoken provider turn reports `working`, while tasks or hooks that
outlive the main turn report `background`. A background observer keeps later task notifications and
auto-rewake output attached to the originating Anima item, including when a newer inbox item is in
flight. Anima does not create a second scheduler or synthetic `currentItemId` for that work. Live
tasks, hooks, provider turns, and a pending native auto-rewake all keep the controller
non-quiescent, so graceful close waits for the provider lifecycle to settle.

For diagnosis, `providerWork.backgroundEvidence` keeps the most recently received
live-list time and up to 32 task IDs, including which are ambient, separately from
the latest 16 terminal notifications. `backgroundHookIds` lists up to 32 active
hook IDs. Truncation flags also cover omitted invalid identifiers. No descriptions,
output paths, task results, or prompts enter these fields. Times describe when
Anima received a signal, not when the native task actually finished.

Terminal notifications are visible even before the first live list arrives.
Until then, list fields and `snapshotReceivedAt` are absent. An observed empty
list contains empty ID arrays and its actual receipt time. This distinction
survives health persistence; no list time is inferred from a terminal notification.

For the dashboard, `providerWork.backgroundTasks` lists up to 32 running non-ambient tasks and
active hooks, then up to 8 tasks whose terminal notification arrived while they were still
listed; `backgroundTasksTruncated` marks a longer running list. Each entry keeps the task id,
a type (`subagent`, `shell`, `mcp`, `workflow`, `hook` or `other`, from `task_type`), the
description as one line of at most 200 characters, the subagent type, the start time
(`start_time` when Claude Code sends it, otherwise when Anima first received the task), the
end time and status, the launching `tool_use_id` from `task_started`, and the Anima item whose
output carried `task_started` (or, without one, the first list). Prompts, summaries, results and
output paths are not kept. The ended entries clear when the live list becomes empty. Copy
diagnostics leaves `backgroundTasks` out.

The displayed count includes non-ambient tasks and active hooks. A terminal
notification does not subtract from the live list: the two streams can arrive in
either order. If completed IDs still appear in the last list, this evidence shows
what Anima received; it does not prove the task is still running or authorize
killing it. Only native lifecycle signals change quiescence. A new provider child
starts with empty diagnostic state; elapsed time alone never clears it.

Model menu:

- The dashboard's Claude Code model and effort menus come from Claude Code's answer to a stream-json
  `initialize` request: `claude -p --input-format stream-json --output-format stream-json
--verbose`, with hooks off (`--settings '{"disableAllHooks":true}'`) and no MCP servers
  (`--strict-mcp-config`), run for each availability check from
  `$ANIMA_HOME/cache/claude-model-probe` on the runtime `PATH`. The probe sends that one request and
  closes stdin, so no prompt runs. Only `models` is read from the answer, which also names the
  signed-in account: each `value` is a model id `--model` takes, its `displayName` the menu label,
  and its `supportedEffortLevels` the effort menu when `supportsEffort` is true. The `default` entry
  is left out. A label without a version gets the one its `resolvedModel` names, and `· 1M` for a
  `[1m]` id: Claude Code names both `fable` and an older `claude-fable-5-1[1m]` "Fable", which the
  menu shows as "Fable 5.2" and "Fable 5.1 · 1M".
- The list names the model the process runs on, the one in the settings, but a Fable only as an
  option the server sends, which can be an older one. So a second probe, the same command on
  `--model fable`, runs alongside, and only its `fable` entry is added. On `fable` the list loses
  the settings' model, and it lists no `fable` where the settings' `availableModels` leave Fable
  out: Claude Code then runs another model for `--model fable`, or lists no model at all, so the
  menu does not offer it. Both run in the same separate probe process as the Kimi and OpenCode
  lists, so only ids, labels and effort menus reach the server.
- The catalog entry is `liveModels`, as for Codex, and accepts unlisted models: when the read fails,
  the built-in list is used, and any full model id saves, such as `claude-fable-5-1[1m]`, which the
  live list offers and the built-in list lacks. A model the built-in list lacks takes `low` through
  `max`. `haiku` has an effort menu, since Haiku 5.5 takes effort; a CLI whose `haiku` is an older
  model says so in its live list, which then shows none.
- A provider's own built-in model label wins over its CLI's, and its CLI's over another provider's
  built-in label, so Kimi's name for an alias `opus` is not Claude's Opus. A CLI label that is the
  built-in name plus a version (and `· 1M`), such as "Opus 5.5" for `opus`, replaces it. A CLI label is one line
  of at most 80 characters (whitespace runs become one space), and one that only repeats the id is
  dropped. When two models in one menu show the same name (OpenCode models of two providers, say),
  each shows its id after the name, and if that text is still another model's, the id alone; no two
  models in a menu show the same text. Kimi and OpenCode labels follow the same rules.

### Claude subagent activity attribution

Child transcripts supply tool ownership and model information when streamed
activity lacks enough linkage. Explicit root or child ownership takes precedence.
Fallback lookup matches structured tool IDs, so an ID mentioned in text does not
claim ownership. The reader lives in `server/providers/claude-subagent-transcript.ts`;
`claude-events.ts` emits the resulting activities.

The fallback index is shared by every activity mapper in the process. There is one
index per native session's `subagents` directory, so projects and native sessions
stay separate. The process keeps the 8 most recently used directories; a dropped
directory rebuilds from its files on next use. Uses of one cached index run one at
a time, because a refresh updates the index in place. The first ambiguous lookup for
a directory reads retained child history once, and later runs reuse that index.
Later lookups list and stat files, but unchanged transcripts require no body reads.
New files and appends make previously missing IDs discoverable; incomplete JSON or
UTF-8 tails and failed reads remain retryable.

A growing file can also have been truncated and rewritten at the same inode.
Anima verifies the complete cached prefix before retaining its ownership, model
and offset. A changed prefix rebuilds that file; a valid append parses only the
new tail. This verification reads and hashes the old prefix of growing files,
while unchanged historical files keep their cached index. Activity mapping is
awaited in the stdout pipeline, so filesystem work here can delay activity and
completion recording even after the native provider has progressed.

### Claude credentials

Anima uses the host user's native `~/.claude` credential store for runtime and usage reads.
The **Providers** panel can run the native `claude auth login` for that one store (see
`shared/provider-login.ts`); the CLI writes the credential, Anima does not.
It does not maintain an in-product account registry, add/switch UI, or per-agent credential isolation.
Several Claude accounts are managed outside Anima (your own switcher).

Command shape:

```text
claude
  --settings '{"hooks":{"PreCompact":[…]}[,"fastMode":true]}'
  --output-format stream-json
  --verbose
  --input-format stream-json
  --permission-mode bypassPermissions
  --disallowedTools AskUserQuestion,CronCreate,CronDelete,CronList,ScheduleWakeup,RemoteTrigger,PushNotification
  [--resume <session_id>]
  [--model <model>]
  [--effort <reasoningEffort>]
  --system-prompt-file <runtime prompt file>
```

### Provider Tool Policy

Anima uses provider tools for observability only; chat side effects, reminders, subscriptions, inbox routing, and scheduling must stay Anima-owned. Claude Code currently receives a small strategic denylist through `--disallowedTools`:

| Tool                                                       | Current CLI presence      | Runtime behavior                                                                                                                        | Side effect                                                                                     | Decision      |
| ---------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------- |
| `AskUserQuestion`                                          | Claude Code built-in      | Fails in the non-interactive runtime.                                                                                                   | Attempts to ask the operator outside Anima.                                                     | Deny          |
| `CronCreate` / `CronDelete` / `CronList`                   | Claude Code built-ins     | Works as Claude-native session cron management.                                                                                         | Creates or manages recurring scheduled prompts outside Anima inbox/reminder/activity ownership. | Deny          |
| `ScheduleWakeup`                                           | Claude Code built-in      | Works as Claude-native one-off delayed wake.                                                                                            | Creates future wakeups outside Anima reminders and audit.                                       | Deny          |
| `RemoteTrigger`                                            | Claude Code built-in      | Not needed by Anima runtime.                                                                                                            | Establishes provider-native remote triggers outside Anima routing.                              | Deny          |
| `PushNotification`                                         | Claude Code built-in      | Not needed by Anima runtime.                                                                                                            | Sends provider-native notifications outside Anima-visible messaging.                            | Deny          |
| `SlashCommand`                                             | Claude Code built-in      | Observe. Some commands are internal and may be valid in stream-json.                                                                    | Can affect Claude session state, but not proven broken in Anima.                                | Allow/observe |
| File, shell, search, task, todo, notebook, and skill tools | Claude Code built-ins     | Required for normal agent work.                                                                                                         | Provider work, surfaced through Anima activity mapping.                                         | Allow         |
| Codex tools                                                | Codex app-server protocol | No equivalent user-question/scheduler controls found in the current adapter surface.                                                    | Tool activity is mapped by Anima.                                                               | Allow/observe |
| Grok Build tools                                           | Grok ACP                  | Launched with `--always-approve`; ACP permission requests are approved for the session and unsupported client methods are rejected.     | Tool activity is mapped by Anima.                                                               | Allow/observe |
| Kimi Code tools                                            | Kimi ACP                  | Anima initializes with empty client capabilities; interactive prompts are not exposed through the adapter.                              | Tool activity is mapped by Anima.                                                               | Allow/observe |
| OpenCode tools                                             | OpenCode ACP              | Launched with `--pure`; ACP permission requests prefer the provider's allow-always option, and unsupported client methods are rejected. | Tool activity is mapped by Anima.                                                               | Allow/observe |
| pi tools                                                   | pi RPC                    | Launched with `--no-extensions`, so extension UI requests can't block a headless run; Anima aborts a hung shell tool.                   | Tool activity is mapped by Anima.                                                               | Allow/observe |

The denylist is global for now. Per-agent tool policy should be added only when there is a concrete operator need; the default policy should keep provider-native scheduling and notifications out of the runtime.

Provider `run` protocol:

1. ensure the persistent Claude process exists;
2. mark the Anima item as active;
3. create a current provider controller;
4. write one bridge-built delivery prompt as a JSONL user message to Claude stdin:

   ```json
   {
     "type": "user",
     "message": {
       "role": "user",
       "content": [{ "type": "text", "text": "..." }]
     }
   }
   ```

5. stream Claude stdout through the JSONL activity mapper;
6. resolve the item on Claude `type: "result"`;
7. leave the Claude process open for the next Anima item.

Active-run follow-up:

- `appendToActiveRun` is accepted only when the requested active item id matches the adapter's current active item.
- Accepted follow-up input either writes another JSONL user message to the same Claude stdin or queues it behind the adapter's input gate.
- The input gate closes while Claude is compacting or while provider tool calls have not emitted matching `tool_result` items.
- Queued follow-up input is flushed only after compacting is done and outstanding provider tool calls are closed.

Compact and stats:

- `system/status` with `status: "compacting"` becomes `runtime.event` `claude.compact.started`.
- `system/compact_boundary` becomes `runtime.event` `claude.compact.completed`.
- `system/status` with `compact_result: "failed"` becomes `runtime.event` `claude.compact.failed`.
- `result` usage/model data becomes `runtime.event` `claude.session.stats`.

The web app reads the latest `claude.session.stats` activity to show model, context window, cache-read tokens, cache-create tokens, output tokens, terminal reason, and update time.

Abort behavior:

- Worker stop, idle timeout, a stalled run with a message waiting, or shutdown aborts the active item's signal.
- The Claude adapter responds by killing the persistent child process.
- The next item starts a fresh Claude process and resumes from the stored provider session id when possible.

Why stdout is not buffered:

- Persistent Claude sessions can run for a long time and produce large JSONL streams.
- `child-process.ts` supports `bufferOutput: false` so stream callbacks still run but stdout/stderr are not accumulated in memory.

## Kimi Adapter

Implementation: `server/providers/kimi.ts`.

Current process model:

- Anima starts one persistent `kimi --yolo acp` process for the runtime worker and speaks ACP
  (Agent Client Protocol) with it over stdio.
- Like the Codex and Claude adapters, it extends `ControllerAgentRuntime`, so the controller slot,
  health, drain, close, and the runtime activity envelope are shared machinery.
- The process stays alive across Anima items until abort or worker shutdown.

Session handling:

1. initialization sends empty client capabilities, so interactive prompts are not exposed through
   the non-interactive runtime;
2. with a stored provider session id, the adapter sends `session/resume`; if the resume fails, it
   records `kimi.session.resume_missing` and falls back to `session/new`;
3. a configured model is applied with `session/set_model`;
4. for K3, configured `reasoningEffort` is applied before the first prompt with
   `session/set_config_option` using `configId: "thinking"`; the managed always-thinking models do
   not expose a graded effort;
5. the ACP session id is persisted as the `kimi-cli` provider session.

Model menu:

- The dashboard's Kimi model and effort menus come from `kimi provider list --json`, run for each
  availability check from `$ANIMA_HOME/cache/kimi-model-probe` on the runtime `PATH`. It starts no
  session. Only `models` is read: each key is a model alias `session/set_model` takes, its
  `displayName` the menu label, and its `supportEfforts` the effort menu (a model without it has
  none). The output's `providers` part holds credentials, so the output never reaches the server: a
  separate probe process (`model-list-probe.js`) runs the command, parses it, and sends back only
  the model ids, labels and effort menus, or an error that never includes the output (output past 8
  MiB is an error). Once the probe has written its reply, or finds it cannot (the server is gone),
  it ends itself and everything it started. When no reply comes within 10 seconds, the server ends
  them: TERM, then KILL 2 seconds later for whatever is left, even if the server was stalled past
  that point. The web service waits for that before it exits, and a probe the server never ends (the
  server crashed) ends its own group shortly after its deadline. The reply names each model once, so
  any list that fits in 8 MiB of output arrives whole.
- The catalog entry is `liveModels`, as for Codex: when the read fails, the built-in Kimi list and
  menus are used, and any model alias saves. A model the built-in list lacks takes `low`, `high` or
  `max`.

Provider `run` protocol:

- each item sends one `session/prompt` with the bridge-built delivery prompt;
- ACP updates stream through the activity mapper: thinking deltas, tool-call notifications, plan
  display, hooks, and usage/context telemetry become `kimi.*` runtime events, and assistant text
  accumulates as internal `AgentRuntimeResult.text`.

Active-run follow-up:

- `appendToActiveRun` is accepted only when the requested active item matches the adapter's
  current active item;
- compatible follow-ups are accepted on the same ACP session; if a prompt is already in flight,
  Anima sends `session/cancel` first so the follow-up starts immediately (not after the prior
  prompt's natural `end_turn`). Cancelled-prompt assistant chunks are rolled back so they do not
  join the final reply. Operator stop still cancels and drops any not-yet-run follow-ups.
  Shared policy: `server/providers/acp-midturn-followup.ts`.

## Grok Build Adapter

Implementation: `server/providers/grok.ts`.

Current process model:

- Anima starts one persistent `grok --no-auto-update agent --no-leader --always-approve ... stdio`
  process and speaks ACP over stdio.
- Fresh work uses `session/new`; a stored provider session uses Grok's supported `session/load`.
  A confirmed missing session falls back to `session/new`. Anima does not emulate unsupported fork
  or resume-prompt operations.
- Each item uses `session/prompt`. Compatible follow-ups use the shared ACP mid-turn interrupt
  policy (`server/providers/acp-midturn-followup.ts`): if a prompt is already in flight, Anima
  sends `session/cancel` first so the follow-up starts immediately (not after the prior prompt's
  natural `end_turn`). Cancelled-prompt assistant chunks are rolled back. Operator stop still
  cancels and drops any not-yet-run follow-ups.
  Full stop also sends `session/cancel` before Anima tears down the child.
- If the provider API fails transiently (5xx/529 overload, network or mid-stream stalls, local TLS
  errors, or an Anthropic safeguard refusal, which the provider itself describes as a frequent
  false positive), the worker records `provider.transient.retry` and re-sends the same inbox item on
  the same provider session with backoff (5s, 30s, 2min; three attempts). The retry prompt carries
  the previous error and the standard "do not repeat completed side effects" note. Adapters may
  also perform one immediate in-turn retry first (Claude Code does); the worker-level retries sit
  above that.
- If the provider is rate limited or a session/usage quota is exhausted, the item is not failed:
  the worker records `provider.rate_limit.defer`, parks the item in the wake queue with
  `handling.notBefore` set to the provider's reported reset (bounded to 30s–6h, default 5min when
  no reset is reported), marks health `provider_rate_limited`, and the regular poll reclaims it once
  due. A single item may be deferred up to six times before it is failed.
- When an item fails for good (terminal error, retries exhausted, deferral budget spent), the worker
  records `runtime.failed` with `retryClass`, and (for DMs and direct mentions only) replies in the
  originating conversation so the requester knows to resend (`runtime.failure_notice`). Passive
  channel/thread follows never get a notice.
- If the child exits mid-turn, the worker records `provider.crash.retry` and retries the same inbox
  item. The persisted session is loaded again; the interrupted prompt is not assumed durable.
  Follow-ups already accepted for that item are retained across child replacement and reach the
  fresh child before their durable rows complete. Cancellation closes the in-memory queue before
  `session/cancel`, so no later prompt begins after a stop.

Command shape:

```text
grok
  --no-auto-update
  agent
  --no-leader
  --always-approve
  [-m <model>]
  stdio
```

Model and context authority:

- The configured and reported model is the actual ID returned by Grok's model catalog or prompt
  result. `grok-build` is a marketing alias and is not accepted as stored model identity. Live
  catalog examples include `grok-4.5` and `grok-composer-2.5-fast` (dynamic; not a static enum).
- Optional `reasoningEffort` is **model-scoped** in Grok Build (ACP
  `supportsReasoningEffort` / `reasoningEfforts` per catalog entry), and is knowable only from the
  live ACP catalog: never inferred from the model name. Launch argv never carries `--effort`.
  The Profile UI offers the live per-model menu. Config writes accept the write vocabulary
  (`low` / `medium` / `high` / `xhigh`), not the live menu: the catalog describes the program
  the probe ran, and a version manager can run another version for an agent (per directory, or
  after a switch that changes no file), so a save cannot tell which menu the agent's Grok
  offers. The probe runs the default command by name on the launch `PATH` an agent gets when it
  sets none, so shims and `PATH` fallbacks behave as they do for a turn. After
  session init (new or loaded) and before the first prompt, the runtime sends at most one same-model
  `session/set_model` with `_meta.reasoningEffort`, and only when the exact live current model
  advertises that effort. Unknown current model, missing capability for that exact model, or an
  unadvertised effort fails closed: no setter is sent and the model's own default stands.
- A configured effort on a model that does not advertise it (for example
  `grok-composer-2.5-fast`) is therefore **stored and silently not applied**, not rejected at config
  time.
- Operator effort menus come from the live `modelReasoningEfforts` snapshot. Without that data the
  menu is empty rather than guessed.
- Model availability and context-window size are read at runtime and carry a check timestamp. If
  the CLI cannot provide the catalog, operator surfaces say **not checked** instead of using a static
  provider enum.
- Grok Build account credits are read from the same private grok.com billing endpoint Raycast Agent
  Usage uses (`GetGrokCreditsConfig`), authenticated with `~/.grok/auth.json` (and optional OIDC
  refresh). The CLI itself has no usage subcommand; Anima does not invent quota numbers.

Install and credential boundaries:

- Automated probes pass `--no-auto-update`; only an explicit Providers-panel update invokes the
  recognized native install's own updater.
- Unknown or shadowed installs remain manual. Anima does not log out, copy credentials, edit PATH,
  migrate `GROK_HOME`, or install Grok Build automatically.

Evaluation boundary: earlier research made Grok Build look strongest on long terminal tasks, but it
did not establish that Grok Build beats Claude Code or Codex on Anima repository accuracy or
documentation work. Adding the adapter does not move an existing agent or recommend a provider
switch.

## OpenCode Adapter

Implementation: `server/providers/opencode.ts`.

Current process model:

- Anima starts one persistent `opencode acp --pure` process and speaks ACP over stdio.
  `--pure` disables external OpenCode plugins for a deterministic runtime boundary; OpenCode's
  built-in tools and first-party providers remain available.
- Fresh work uses `session/new`. A stored provider session uses `session/resume`; only a confirmed
  missing session falls back to `session/new`.
- The selected model (`provider/id`) is applied after session creation or resume and before the
  first prompt with `session/set_config_option` using `configId: "model"`.
- Optional `reasoningEffort` (one of the model's variants) is then applied before the first prompt
  with `session/set_config_option` using `configId: "effort"`.
- Each item uses `session/prompt`. Compatible follow-ups use the shared ACP mid-turn interrupt
  policy (`server/providers/acp-midturn-followup.ts`): if a prompt is already in flight, Anima
  sends `session/cancel` first so the follow-up starts immediately. Cancelled-prompt assistant
  chunks are rolled back. Operator cancellation sends `session/cancel` before Anima tears down
  the child.
- ACP thinking, assistant text, usage, tool calls, tool failures, and permission requests are mapped
  into the same Anima activity and health surfaces as the other providers.

Model menu:

- The dashboard's OpenCode model and effort menus come from `opencode models --verbose --pure`, run
  for each availability check from `$ANIMA_HOME/cache/opencode-model-probe` with the runtime's
  launch environment, so it sees the providers an agent's turn sees and no project's
  `opencode.json`. It starts no session. A model is a record whose `providerID` and `id` spell the
  name OpenCode printed just before it (any characters, newlines included); other output, such as a
  wrapper script's notice or JSON log, is not a model. Lines may end in LF or CRLF (a wrapper that
  runs OpenCode on a terminal prints CRLF). A model's `name` is its menu label and its `variants`
  its effort menu (a model without any has none), and deprecated models are left out. The per-model
  JSON also carries provider headers and options, so the command runs in the same separate probe
  process as Kimi's list, and only ids, labels and effort menus come back to the server.
- The list is every model OpenCode can run, OpenCode Zen's free models included, not only DeepSeek.
- The catalog entry is `liveModels`, as for Codex. When the read fails, the built-in list is used:
  `deepseek/deepseek-v4-pro` and `deepseek/deepseek-flash` (DeepSeek V4.1 Flash; DeepSeek retired the
  `deepseek-v4-flash` id), both with `high` and `max`. Any `provider/id` saves. For the built-in
  models the effort menu is the live variants that the built-in menu also has; a model only the live
  list has takes its live variants (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`).
- A failed model selection or credential error names `opencode auth login --provider <provider>`
  for the model's provider.

OpenCode, Kimi, Grok, and Antigravity all use ACP, but most of their session and event contracts are
provider-specific. Shared pieces:

- `server/providers/acp-json-rpc.ts`: newline framing, JSON-RPC request correlation, and
  request/notification routing;
- `server/providers/acp-midturn-followup.ts`: mid-turn follow-up interrupt via `session/cancel`
  and cancelled-prompt text isolation.
  Session methods, permission policy, model selection, and activity mapping remain in each adapter.

## pi Adapter

Implementation: `server/providers/pi.ts`.

pi ([`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent))
is a multi-provider coding agent. Anima uses it as a bridge to model providers it has no
first-party adapter for (Google Gemini, DeepSeek, OpenRouter, ...).

Current process model:

- Anima starts one persistent `pi --mode rpc --no-extensions` process per runtime and speaks
  pi's JSONL RPC protocol over stdio. stdin stays open for the child's lifetime; closing it
  would abort the active run.
- The model is selected at launch with `--model <provider/id>` and the optional
  `reasoningEffort` maps to `--thinking <level>`. The model menu is live: the dashboard
  availability probe runs a short `pi --mode rpc --no-session` child, sends
  `get_available_models` + `get_state`, and offers exactly the `provider/id` values pi can reach
  with the machine-level credentials (pi's current model is the default). An empty list is
  reported as a model-check error with credential guidance rather than a guessed menu.
- The Anima runtime profile is passed with `--system-prompt <file>`, which replaces pi's own
  coding prompt entirely. pi still appends project context files (`AGENTS.md`/`CLAUDE.md`), the
  skills list, and one `Current working directory:` line. `--no-extensions` keeps extension UI
  requests, which would block a headless run, out of the loop; pi's built-in tools remain.
- Session continuity uses `--session-id <uuid>`: Anima generates the id for a fresh session and
  persists it as the provider session. On resume pi reopens the session with that id under the
  agent's working directory; when the file is gone pi recreates it with the same id and Anima
  records `pi.session.resume_missing`.
- Each item is one `prompt` command; `agent_settled` ends the turn. Compatible follow-ups are sent
  as `steer`, which pi delivers at the next tool boundary of the active turn. Operator
  cancellation sends `abort` before Anima tears down the child.
- Assistant text, thinking deltas, `tool_execution_*` events, per-message usage and cost
  (`pi.session.stats`, `pi.context.stats`), auto-retry, and compaction events are mapped into
  the same Anima activity and health surfaces as the other providers. A message that ends with
  `stopReason: "error"` fails the item; a leading HTTP status in pi's error text drives the
  failure classification.

Credential policy matches OpenCode: provider credentials are machine-level. Anima pins `HOME`
and `PI_CODING_AGENT_DIR` to the service environment and replaces every `*_API_KEY` in the
agent's Launch env with the machine value (or removes it). Operators configure pi once per host
with `pi` → `/login`, `~/.pi/agent/auth.json`, or a provider API key in the service environment.

## Antigravity Adapter

Implementation: `server/providers/antigravity.ts` (the ACP session), with launch arguments, the custom
agent, hooks and environment in `server/providers/antigravity-launch.ts`.

Antigravity CLI (`agy`) is Google's agent CLI. Anima uses its official ACP server, the same entry
point editors use.

Current process model:

- Anima starts one persistent `agy acp --dangerously-skip-permissions` process and speaks ACP over
  stdio. Operator **Arguments** go after `acp`. Anima refuses the Antigravity desktop app's `agy`
  editor launcher, which would open an editor window instead of an ACP server.
- `agy acp` compacts a conversation on its own at about half the model's window, keeping a summary:
  a Gemini conversation went from 518K tokens of context to 20K and carried on. It does not take a
  set point: 1.5.18 ignores `AGY_CLI_AUTO_COMPACT_OVERRIDE` in ACP, and only its TUI reads it. So
  Anima sets none by default and leaves compaction to `agy`. As a fallback, when an item is about to
  start and the session's last turn left 700K tokens of context or more (`agy` did not compact),
  Anima archives the session and the item starts a new one, without a summary; the agent carries
  on from its memory files and inbox. A session `agy` is still working in, in the background, is
  kept until a later item, and so is one where `agy` takes up work of its own while Anima archives
  it. Work `agy` starts on its own after that, such as a subagent's report, finishes on its item
  before the next item moves to a new session; the same holds after an operator reset. A loop `agy` starts on its own counts as
  work from its first model call, before it says anything. Usage `agy` reports for a session
  Anima has left stays on its item, out of the new session's gauge and limit. An item a worker
  had already started, one resumed after a restart or taken over from a worker that exited,
  stays in its session. An agent can set its own limit as
  `AGY_CLI_AUTO_COMPACT_OVERRIDE` in its Launch env: a token count, a `K` or `M` shorthand, or a
  percentage of the model's window. Anima then starts a new session at that limit instead of the
  fallback. `0` sets no limit, so no new session either; the profile form does not save an empty
  value. Anima passes the value to `agy` too, so an `agy` that honors it in ACP compacts before
  Anima would start over. A model whose window is under the limit (GPT-OSS 120B has 131K) never
  reaches it. With a limit set, the profile's context gauge measures against it and reads "to new
  session"; without one, it measures against the model's window.
- The Anima runtime profile replaces Antigravity's own system prompt. Before it starts the
  process, Anima writes the profile as a custom agent, `.agents/agents/anima-runtime.md` under
  `~/.anima/run/agents/<id>/antigravity-cli-agent/`, with `excludeDefaultComponents: true` and a
  short tool list, and adds `--add-dir <that directory> --agent anima-runtime` to the launch. The
  agent keeps `read_file`, `write_file`, `edit_file`, `run_command`, `search_web`, the subagent
  tools (`define_subagent`, `invoke_subagent`, `manage_subagents`, `send_message`), and
  `manage_task`, which `agy` always adds and which manages commands sent to the background.
  Questions and reminders go through Anima, so Antigravity's question and schedule tools are left
  out, and so are swarm and workflow. Without the default prompt the model is not told its working
  directory, so the agent file states it.
- An agent's own MCP servers go in `<agent home>/.agents/mcp_config.json`, `agy`'s project file
  (`lcu setup --agent antigravity --scope project --project <agent home>` registers LCU there, and its
  turn hooks in `.agents/hooks.json` beside it). Under `agy acp` a server from that file starts, but
  its tools never reach the model. So at launch Anima reads the file's enabled stdio servers and
  passes them on `session/new` and `session/resume`; their tools reach the custom agent as they are,
  and `agy` then does not start the file's entry of the same name. The agent file does not name
  them: an agent with an `mcpServers` line is left out of `agy agents`, and the session would run
  without it. ACP carries only the command, arguments and environment,
  so a server's `timeoutSeconds` and per-tool settings in the file do not apply. An unreadable file
  is recorded as `antigravity.mcp.unavailable` and the agent runs without its servers.
- Antigravity subagents always run in the background, and `run_command` can send a command there.
  Their results arrive in a turn `agy` starts on its own after the prompt has ended, with no
  prompt and no end marker. To see where such a turn ends, the same directory holds
  `.agents/hooks.json`, which registers a `Stop` hook and a `PreInvocation` hook. `agy` runs the
  `Stop` hook at the end of every execution loop: a prompt, a self-started turn, or a subagent's
  run; it runs the `PreInvocation` hook before every model call, in the session and in each
  subagent. The hook appends the conversation id, the hook's name, `fullyIdle` and the termination
  reason (for a Stop), the steps the conversation had before the call (for a model call), and a
  keyed digest of the payload's last user input to a per-launch file under
  `events/`, named in the child's environment and removed when the child exits. The text is never
  written; the key is random per launch. The session's own Stops end its loops; a subagent's Stop
  ends that subagent's run. A Stop of the session with
  `fullyIdle: false` keeps the controller non-quiescent and reports `providerWork` (`working` or
  `background`, without a count), so the idle reset and a restart drain wait for the background
  work as they do for Claude.
- Output belongs to a prompt from the moment Anima writes the prompt until it reads `agy`'s answer;
  everything else belongs to a self-started turn. Before writing a prompt, Anima sends `agy` a
  request for a method it does not know (`_anima/barrier`). `agy` answers it with an error, written
  after everything it wrote before, so once Anima has read that answer and handled the output before
  it, what `agy` said before the prompt stays with the turn it was part of, however late Anima reads
  it. Output `agy` writes after that answer and before it reads the prompt goes to the new item: the
  prompt joins that loop. If no answer comes within 10 seconds, the prompt goes out anyway, and
  later prompts go out without the request until that request is answered; the answer to an earlier
  one, such as a request sent for a run that was stopped, does not count. A self-started turn goes
  to the item whose turn left the background work, or else to the last item. Its thinking, tool
  calls, and context stats are recorded on that item as they arrive, its permission requests are
  approved as in a prompt, and its text is recorded there when the turn ends. That text is a record,
  not a reply; a reply still goes through Anima. A tool call's later updates and its result go to
  the item the call started on, also when they come during a later prompt or turn. The turn ends at its Stop, when Anima writes a
  prompt (the prompt joins it, so the output from then on goes to the new item), or after two
  minutes of silence, which also covers an `agy` that runs no hooks.
- `agy` runs a prompt's Stop just before it answers, so that Stop is on disk, after the send, when
  Anima reads the answer. The last user input in a Stop is the prompt the loop ran for, or for a
  self-started turn the prompt before it. A Stop that was still being written when the prompt went
  out lands after the send too, but with the earlier input. So the prompt's Stop is the first Stop
  of the session's own conversation after the send whose digest matches the prompt (the first one
  after the send if none matches). Reading the answer applies that Stop and any earlier ones; later
  ones end later loops, however late the answer is read. When the prompt before had the same text, a
  Stop still being written for an earlier loop matches too, so Anima takes the last matching Stop
  read with the answer instead. Then an answer read only after a self-started turn that followed it
  has ended takes that turn's Stop: the state it reports is the later one, and that turn's output,
  read after the answer, is recorded once `agy` has been silent for two minutes. Nothing follows the
  Stop of a self-started turn, so Anima applies that one once it is two seconds old and the output
  read before it has been handled; a Stop written after a prompt was sent waits until that prompt's
  answer is read. Stops are applied one at a time: once one says the background work is done, its
  reports are over, and the next turn that leaves work owns the next ones.
- A subagent hands its report to the session before its own run ends, so the session can end the
  loop that reads the report with `fullyIdle: false` and then run no further loop: no Stop of the
  session says the work is done. Anima therefore tracks, from the hook file, which conversations
  are running since the session was last idle. Each subagent has a conversation of its own, however
  many one `invoke_subagent` call starts, and calls the model as soon as it starts; a subagent that
  stopped and is woken by a message (`send_message`) calls the model again. So a model call marks
  its conversation running until that conversation's next Stop. For the session's own
  conversation, this covers a loop that starts before the last subagent stops (the report arrives
  before the subagent's run ends) and whose first output takes longer than the silence below.
- A Stop with `fullyIdle: false` says that subagents the conversation started are still running,
  or that work Anima cannot see is (a command sent to the background). A subagent that started
  subagents of its own can end that way, just like the session: in real nested runs, `agy` ran a
  coordinator again when its leaf ended without messaging it, but never ran the session again after
  its coordinator ended. The hook events do not say which conversation started which. A new
  subagent's first model call shows no earlier steps and comes while the call that starts it runs,
  inside the loop of the conversation that made it, so a new subagent first seen while the session
  runs no loop of its own and exactly one subagent runs was started by that one. What Anima knows of
  a subagent lasts as long as the child: one a message wakes, in this background period or a later
  one, is the same subagent, never one the subagent running then started. A subagent with earlier
  steps that Anima has not seen (from before a restart) has no known parent. Such a Stop of the session counts on every subagent; a
  subagent's counts on the subagents known to be its own, and theirs. With none of those running
  or waiting, the work is out of Anima's sight (a subagent running beside it may be the session's),
  and it stays until that subagent runs again and stops. A subagent first seen while the session's
  loop runs, or while several subagents run, could be anyone's, so the Stop of the subagent that
  started it keeps the work open until that one runs again and stops.
- Hooks run one at a time and hold up `agy`'s loop, so the file has every event in the order `agy`
  got to it, whenever Anima reads `agy`'s output: a Stop that says the session is idle comes after
  everything it covers, and clears which conversations are running. Once nothing is running (the last subagent having
  stopped after the session's last model call and Stop), no tool call is still open, every event
  written has been applied (new ones wait out the two seconds above, and a model call among them
  means work goes on), and `agy` has then been silent for 10 seconds, the background work counts
  as done. A prompt that fails or is cancelled takes only the tool calls it started with it; a
  command an earlier prompt or a self-started turn sent to the background stays open until an
  update says it ended. A model call whose hook could not write its event leaves that conversation
  out (and a subagent started in that loop may be taken for another's), so the work can count as
  done while it runs; a missing Stop only keeps the work open. A subagent whose Stop says work goes
  on while one known to be its own runs is taken to wait for that one, so a command it also sent to
  the background can still be running when the work counts as done.
- Nothing on the wire separates two self-started turns, so when both end within those two
  seconds, their text is recorded as one.
- Stopping a run while `agy` starts the session for it, or works on one of its prompts, shuts the
  child down, after a `session/cancel` for a prompt. Stopping it once the session is running but
  before its prompt is written ends the wait for earlier output, the prompt is never sent, and the
  child keeps running: `agy` may be running a self-started turn for an earlier item, and a cancel
  or a shutdown would stop that turn and lose its report. A run that has not ended 2 seconds
  later is held up in Anima's own writes; Anima ends it then, and the child keeps running.
- The controller is not quiescent while output it has read is still being handled or a
  self-started turn's text is still being written, and it reports the child as finished only
  after that write, so a drain or `close` does not return before the report is stored.
- `agy` runs an unknown `--agent` as its default agent without an error, which would drop the
  profile. Anima therefore checks that `agy --add-dir <directory> agents` lists `anima-runtime`
  before using it. The check runs while the provider launch permit is held, so it gets 15 seconds.
  It runs in its own process group, so on a timeout or a Stop, Anima terminates the whole group (a
  wrapper script and the CLI it started; SIGKILL after a 2-second grace) and waits for it to be
  gone. When the check does not list the agent, Anima records `antigravity.agent.unavailable` and
  falls back: if `initialize` advertises `agentCapabilities._meta.antigravity.systemPrompt.append`,
  the profile is appended to Antigravity's system prompt on `session/new`; an older CLI without
  that capability gets the profile prepended to the first prompt.
- Fresh work uses `session/new`. `agy` stores a session's agent and system prompt with the
  session, so they persist across process restarts and a resumed session keeps them. A profile
  edit reaches an Antigravity agent when it next starts a fresh provider session.
- A stored provider session uses `session/resume`. `agy` reports an unknown session as
  `-32603 Failed to read session …`. Only that code with that message of its own falls back to
  `session/new` (`antigravity.session.resume_missing`); any other resume error, including one
  whose `data` quotes that text, keeps the saved session.
- The model and thinking level are ACP session config options. After session creation or resume
  Anima applies the configured model with `session/set_config_option` (`model`) and the optional
  `reasoningEffort` with `thought_level`. A model the signed-in account does not offer fails the
  turn with the available list; a thinking level the model does not offer is skipped and recorded
  as `antigravity.effort.unavailable`.
- The model menu is live. The dashboard availability probe starts `agy acp`, opens one session in
  a fixed directory under the Anima home, reads the `model` and `thought_level` options, and
  closes it. Every probe session is a conversation in Antigravity's history, so the catalog is
  cached for 15 minutes per command; a change to any file the command could resolve to on that
  `PATH` (a relink or reinstall) probes again. Thinking levels are model-scoped: `agy` reports them only
  for the session's current model. So the probe switches its own session to each other model
  with `session/set_config_option` and reads the levels that come back; the account's default
  model stays as it was. A model with no levels gets an empty menu. A model whose switch fails,
  or that the switches do not reach within two thirds of the probe timeout, gets no live menu.
  Once the session has reported its models, an `agy` that exits or a probe that times out keeps
  the models and menus read so far. As for Grok, the menus are for the Profile UI: saves accept
  the provider vocabulary, and the live session gates the level at run time.
- Each item uses `session/prompt`, with the shared ACP mid-turn follow-up policy and
  `session/cancel` on operator cancellation, as for OpenCode.
- ACP thinking, assistant text, usage, tool calls (named from the ACP tool `kind`: `Shell`,
  `ReadFile`, `EditFile`, `Search`, `Fetch`, …), tool failures, and permission requests are mapped
  into the same Anima activity and health surfaces as the other providers.
- An ACP error is classified from its code and its own message. Its `data` can quote other text,
  such as an earlier error, so it stays in the error for diagnostics and never decides the retry.
  JSON-RPC request errors, such as invalid params, fail at once whatever their message quotes.
  `Authentication required` (-32000, or a message that starts with it) becomes sign-in guidance:
  run `agy` once on the host and sign in; a message that only mentions it is a provider error. A
  message that is exactly the quota notice below waits for its reset, and any other error is
  retried or failed by its own message.
- When the account runs out of quota, `agy` ends the turn normally with a notice as the reply,
  as a step of its own: `⚠ Individual quota reached. Please upgrade your subscription to increase
your limits. Resets in 3h20m5s.` Anima does not deliver that notice as the agent's answer. The
  turn fails as quota exhausted, and the item waits until the reset time the notice gives, within
  the usual rate-limit bounds (`provider.rate_limit.defer`); usage the prompt reported is still
  recorded. Only that exact notice counts: a model reply that mentions a quota is delivered as
  usual. The notice is what the prompt said after its own last tool step; a call that an earlier
  prompt or turn started can end in the middle of the reply and is not a step of it.

Sign-in is machine-level (the OS keychain and `~/.gemini`), so Anima pins `HOME` to the service
environment. `agy` has no check-only update mode, so **Settings > Providers** shows the installed
version and the manual `agy update` command rather than a managed update.

**Settings > Providers** shows the account's quota from `agy -p /usage --output-format json`,
which `agy` answers itself, without a turn and without spending quota. Each group of models that
share limits (Gemini; Claude and GPT) gets its 5-hour and weekly windows, as `5h Gemini`,
`Weekly Gemini` and so on. Anima first runs `agy --version` and skips the check below 1.1.11,
where `agy` would send `/usage` to the model as a prompt; the card asks for `agy update`. It also
passes `--settings '{"disableSlashCommands":false}'`, because with slash commands turned off in
`agy`'s settings `/usage` would go to the model too; that setting applies to this run only and is
not saved. An `agy` that does not know `--settings` exits 2 with a flag error, and the card asks for
`agy update`. The check runs from a fixed directory under the Anima home and writes `agy`'s log
to one file there, so repeated checks do not add log files to `~/.gemini`. An API-key sign-in has
no account quota: `agy` exits 2 and the card says so.

## Agent Activities

Provider adapters write activities so the user can inspect what happened without reading raw provider logs.

Common runtime activities:

- `runtime.started`: provider process/transport began work;
- `runtime.completed`: provider work finished normally;
- `runtime.failed`: provider work threw or exited unsuccessfully;
- `runtime.aborted`: worker aborted the item because of `idle_timeout`, `operator_restart`, `restart_drain`, `shutdown`, or `user_stop`;
- `runtime.output`: raw stdout/stderr chunks when they are not parsed into richer records;
- `runtime.event`: provider lifecycle events such as compact and session stats.

Provider tool activities:

- `tool.call.started`: provider-side tool/action started;
- `tool.call.failed`: provider-side tool/action failed.

Agent text:

- `agent.text`: assistant text observed from provider stdout.

Chat tool activities are separate. When the spawned code agent calls `anima message send`, that goes through `server/tools/messages.ts` and records `tool.call.started` / `tool.call.completed` / `tool.call.failed` for the chat side effect. Provider shell/Bash wrapper rows for first-class Anima CLI tools (`anima message read/send/update/react`, `anima file send`) are suppressed so the activity stream shows the semantic chat tool row once.

## Current Boundaries and Tradeoffs

- Codex, Claude, Kimi, Grok, OpenCode, pi, and Antigravity all keep provider continuity through a persisted provider session id and a persistent child process for the lifetime of the worker.
- Auto-compact is provider-owned. Anima observes compact events and records them; it does not perform compaction itself. For Claude Code it adds instructions for the summary.
- Active-run follow-up append is best-effort. If a provider rejects a follow-up, the item is requeued and processed after the active item.
- An accepted follow-up item is considered absorbed by the active item. It will not have a separate provider result.
- A Claude item can span more than one provider `result` boundary when queued follow-up input is flushed at the boundary; Anima waits for the final provider result before completing the active item.
- Provider sessions are execution-layer state. The durable product session is still Anima's primary session plus inbox/activity history and home instructions.

## Adding Another Provider

A new provider should:

1. implement `AgentRuntime`;
2. set `kind` and optional `env`;
3. consume the bridge-provided `prompt`, `cwd`, `env`, `providerSession`, `signal`, and `effects`;
4. map provider stdout/stderr into `effects`;
5. persist provider session ids through `effects.persistProviderSession`;
6. implement `appendToActiveRun` using the provider's real in-flight input protocol;
7. implement `close` if it keeps a process or connection alive beyond a single item.

Adapters that keep one long-lived child-process controller per runtime (the Claude stream-json, Codex, Kimi, Grok, OpenCode, pi, and Antigravity shape) should extend `ControllerAgentRuntime` in `server/providers/provider-runtime.ts`. It owns the controller slot, active-run tracking, `close`/`health`/`requestDrain`, child spawning, and the `runtime.started`/`runtime.completed`/`runtime.failed` activity envelope; the adapter supplies only the provider protocol.

The worker should not need provider-specific changes for a new adapter.
