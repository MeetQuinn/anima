# Activity Tab: Events & Display Reference

How the Activity tab presents what an agent did. The activity log (`activity.jsonl`)
is an append-only curated audit: it keeps user-visible and diagnostic events, while
raw provider protocol frames are dropped before storage. This doc explains the
display layer on top of that log: **which persisted events surface, in which view,
and what each row shows**.

It describes current behavior, not a wishlist. Where a field genuinely isn't
available yet, it's called out under [Known gaps](#known-gaps).

## Sources

Seventeen modules import the activity service. Thirteen write to the log, four only
read it. **These two tables are the claim**, and `server/tests/activity-emitters.test.ts`
parses them out of this file and compares them against a set re-derived from the
sources. There is no third list: edit a table, or the test reds.

#### Emitters

| module                                          | writes                                                   |
| ----------------------------------------------- | -------------------------------------------------------- |
| `server/agents/agent.service.ts`                | agent lifecycle                                          |
| `server/asks/interactive-ask.service.ts`        | `anima ask` prompts and answers                          |
| `server/inbox/attention-suggestion-activity.ts` | attention suggestions                                    |
| `server/inbox/reminder-subscriber.ts`           | preflight error/recovery attention                       |
| `server/inbox/slack-subscriber.ts`              | subscription changes from Slack                          |
| `server/inbox/subscription.service.ts`          | subscription changes from the CLI                        |
| `server/memory/memory-coherence-outcome.ts`     | Dreaming outcomes                                        |
| `server/reminders/reminder.activity.ts`         | reminder schedule, fire, cancel                          |
| `server/runtime/activity.ts`                    | turns, messages, provider events                         |
| `server/runtime/send-hold.ts`                   | send-hold HELD local completed                           |
| `server/messages/contact-policy.service.ts`     | do-not-contact send refusal                              |
| `server/linear/contact-policy.ts`               | Linear do-not-contact refusal                            |
| `server/linear/runtime-posts.ts`                | Linear session activities the runtime posted itself      |
| `server/slack-interactions/shortcut.service.ts` | Slack shortcut invocations                               |
| `server/tools/linear-api.ts`                    | Linear API request metadata and bounded result summaries |
| `server/tools/tool-context.ts`                  | tool steps                                               |

#### Readers

| module                                            | reads                          |
| ------------------------------------------------- | ------------------------------ |
| `server/diagnostics/agent-diagnostics.service.ts` | `readLastN` for health output  |
| `server/memory/memory-coherence-scheduler.ts`     | `readNewestUntil` to find work |
| `server/runtime/item-activities.ts`               | `readAll` to rebuild an item   |
| `server/web/agent-routes.ts`                      | `listActivityFeed` for the tab |
| `server/zoom/current-step.ts`                     | `readLastN` for the Zoom voice |

`server/inbox/subscription.service.ts` writes and does not read; its `.list()` call
belongs to `SubscriptionStore`. Display: `web/src/lib/activities.ts`,
`web/src/lib/activity-feed.ts`, `web/src/views/agents/activity/*`.

**Re-derive the emitter table yourself:**

```sh
# modules importing the activity service, by SPECIFIER, that also write
grep -rlE "from ['\"][^'\"]*activities/activity\.service\.js['\"]" --include='*.ts' server \
  | grep -v '/tests/' | grep -v 'activities/activity.service.ts' \
  | xargs grep -lE 'activityServiceForAgent\([^)]*\)[[:space:]]*\.[[:space:]]*record\(|: (ActivityRecorder|ActivityService)' \
  | sort
```

Three traps this encodes, each of which produced a wrong answer before it was written
down.

**Match the module specifier, never the imported name.** `server/reminders/` records
through a `ReminderActivityRecorder` and never mentions `activityServiceForAgent`, so
a symbol grep silently misses it.

**Bind a call to its receiver.** A bare `.record(` or `.list(` matches any object in
the file: `SubscriptionStore.list()` reads as an activity read, and
`saveAsk(record: InteractiveAskRecord)` reads as a write.

**The service arrives three ways** - called directly, injected as an `ActivityService`,
or injected as an `ActivityRecorder`. A check that knows only the first two reports
`server/asks/interactive-ask.service.ts` as neither reader nor writer.

A new emitter turns the test red. Add it to the table in the same commit.

## What the Activity tab is

The Activity tab is our **audited boundary made legible**: it turns the
conversational subset of persisted chat side effects, tool calls, provider
events, and runtime transitions into something a human can actually read. The
activity log is the source of truth for the curated audit; the tab is a readable
projection of it.

## Display principles

**1. Three tiers decide whether an event shows, and where.**

| Tier             | Where it shows                                   | What lives here                                                                                                                                                                                                                                                                                             |
| ---------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Conversation** | The timeline (messages + per-message step folds) | What a human reads to follow what the agent _did_: its output, the files/commands/searches it touched, the messages it sent, reminders, subscriptions, failures.                                                                                                                                            |
| **Audit**        | Persisted only (no UI surface today)             | Diagnostics worth having when inspecting but noise in the narrative: session/usage stats, rate limits, retries, model reroutes, provider warnings, low-level lifecycle. Kept in `activity.jsonl`; the feed builder can expose them (`showHidden`), but since the single-timeline rework no UI control does. |
| **Hidden**       | Never rendered                                   | Raw streaming/protocol frames, per-token deltas, `*.system.init`, `*.context.stats`, sanitized reasoning, legacy duplicate event names. Most of these are dropped before storage by design; if an old row exists, the UI never draws it.                                                                    |

Slack, Feishu, Linear and Zoom are sorted by one rule. Words from someone to someone are a
**message**: a Linear comment, mention or delegation, a question asked in a Zoom meeting (under the
name of whoever asked, with what was said before it folded underneath), and the agent's answers.
What the agent looks up or changes is a **step**: every Linear API request joins the steps around
it. Something that happened without words is one **small line**: an issue's status changed, the
agent was unassigned, it joined or left a meeting. The line leads to the issue or to the meeting in
Channels, where the transcript and live captions are.

A Linear step carries its result from recorded metadata, with the operation and outcome on expand.
Only an explicit successful mutation result confirms a change; a completed request alone remains
unconfirmed. Session activities the runtime posted itself (acknowledgements, status updates, Stop and
failure notices) are `external.effect.completed:linear.activity.create` rows with
`postedBy: runtime`. The timeline shows only the failure notices, under **Anima**, never as the
agent; Channels shows all of them. The agent's own `anima history`, `anima inbox`, `anima outbox` and
`anima message search` leave these rows out. So do `anima places` and the check for new messages
before Dreaming.

The former "Show all steps" and "Failed only" controls were retired with the single-timeline
rework: Conversation steps now fold behind a per-message `▸ N steps` disclosure, and failure rows
render in place with failure styling instead of behind a filter.

**2. Each row is headline + the params that make it specific + the rest on expand.**

Every shown row is a one-line **headline** anyone can scan, the **1–2 params that
make it meaningful** inline (the query, the path, the command, not just the verb),
and, when the inline text is truncated or overflows, a **chevron to expand** the
full untruncated text. The expand reveals the full _content of that field_ (the
whole command, the whole output), not a raw payload dump. Rows whose params fit
don't get a chevron; message/file rows show their full body inline already.

**3. Categories are by function; tier is orthogonal.**

The catalog below is grouped into five functional categories so it's navigable.
A category answers "what kind of thing is this event about"; the tier answers
"should it show by default". The two are independent: a category mixes
Conversation, Audit, and Hidden rows.

## Event catalog

1. [Run lifecycle & agent output](#_1-run-lifecycle-agent-output)
2. [Provider tool calls](#_2-provider-tool-calls)
3. [Chat actions](#_3-chat-actions)
4. [Reminders, subscriptions & session](#_4-reminders-subscriptions-session)
5. [Provider internals & diagnostics](#_5-provider-internals-diagnostics)

### 1. Run lifecycle & agent output

The agent's text output and the start/finish/fail/abort of a run.

| Event                                                                | When it fires                                                                                                                                                                                                                    | Tier                  | Shown inline                                                                                                                                                      | On expand          |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `agent.text`                                                         | Provider emits final assistant text.                                                                                                                                                                                             | Conversation          | `Output` + message text (truncated at 280 chars).                                                                                                                 | Full text.         |
| `runtime.completed`                                                  | Runtime finishes an item successfully.                                                                                                                                                                                           | Conversation (subtle) | `Idle` (turn-end marker).                                                                                                                                         | —                  |
| `runtime.failed`                                                     | Runtime throws or exits with an error.                                                                                                                                                                                           | Conversation          | `Run failed` + first line of the error.                                                                                                                           | Full error.        |
| `runtime.aborted`                                                    | Item aborted by restart drain, operator restart, shutdown, user stop, idle timeout, or a stalled run with a message waiting (`stalled`). `requeuedFollowups` counts follow-ups requeued because the provider never reached them. | Conversation          | Reason-mapped title: `Stopped when Anima shut down` / `Stopped by user` / `Restarted by operator` / `Timed out` / `Stopped to answer messages` / `Agent stopped`. | —                  |
| `runtime.followup_failed`                                            | Appending a follow-up to an active run failed.                                                                                                                                                                                   | Conversation          | `Follow-up failed` + reason.                                                                                                                                      | Full reason/error. |
| `runtime.started`                                                    | Runtime starts processing an item.                                                                                                                                                                                               | Audit                 | `Working` / `Message received`.                                                                                                                                   | —                  |
| `runtime.pending`                                                    | Item arrived while another was active and couldn't be appended.                                                                                                                                                                  | Audit                 | `Queued behind current task`.                                                                                                                                     | —                  |
| `runtime.followup_appended`                                          | Follow-up appended into an active run.                                                                                                                                                                                           | Audit                 | `Follow-up added to current run` + text snippet.                                                                                                                  | Full text.         |
| `runtime.output`                                                     | Raw stdout/stderr from a provider child process.                                                                                                                                                                                 | Audit                 | `Process output` + `[stream]` + first line.                                                                                                                       | Full text.         |
| `runtime.steered`, `runtime.steer_failed`, `runtime.provider_silent` | Legacy names predating the follow-up rename / watchdog diagnostic.                                                                                                                                                               | Hidden                | —                                                                                                                                                                 | —                  |

### 2. Provider tool calls

Files, shell, search, web, and planning/subagent helpers the provider invokes.
Provider tools currently emit a `started` row (used as the visible row) plus
failures; successful completion rows aren't emitted yet (see [Known gaps](#known-gaps)).

| Event                                                                                                                                                                | When it fires                                       | Tier         | Shown inline                                                                                                                                                                                | On expand                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| File/code tools: `Read`, `ReadFile`, `ReadMediaFile`, `Write`, `WriteFile`, `Edit`, `Grep`, `Glob`, `WebFetch`, `FetchURL`, `fileChange`, `StrReplaceFile` (started) | Provider starts a file/read/edit/list/fetch tool.   | Conversation | Verb (`Read` / `Wrote` / `Edited` / `Listed` / `Fetched`) + `target` (path / pattern). Edit rows can carry a diff on expand.                                                                | Full target/diff if truncated. |
| Shell: `Bash` / `shell` (started)                                                                                                                                    | Provider runs a shell command.                      | Conversation | `Ran` + command (shell wrapper stripped, truncated at 120 chars). Anima CLI wrapper commands dedupe against the first-class `anima.*` row.                                                  | Full command.                  |
| Web search / research: `WebSearch`, `SearchWeb`, Codex `webSearch` (started)                                                                                         | Provider runs a web search.                         | Conversation | `Searched` + **the query** inline (reads `query`/`target`).                                                                                                                                 | Full query.                    |
| Planning / delegation: `Agent`, `Skill`, `TaskCreate`, `TaskUpdate`, `TodoWrite`, `SetTodoList` (started)                                                            | Provider starts a helper tool.                      | Conversation | Mapped verbs: `Delegated to subagent` / `Ran skill` / `Created task` / task-status verb / `Updated todos`. Claude task rows include the available subject/active form, task ID, and status. | Full target if truncated.      |
| `runtime.event:codex.plan.updated`                                                                                                                                   | Codex publishes a structured plan update.           | Conversation | `Updated plan` + completed count + current step.                                                                                                                                            | Full step/status list.         |
| `ToolSearch` (started)                                                                                                                                               | Provider searches its deferred tools.               | Audit        | `Searched tools`.                                                                                                                                                                           | —                              |
| `tool.call.failed` (provider tools)                                                                                                                                  | A provider tool errors or a command exits non-zero. | Conversation | `<verb> failed` + target/command + terse error. Failed shell leads with the command.                                                                                                        | Full error.                    |
| `(missing)` legacy Kimi tool-calls without `payload.tool`                                                                                                            | Pre-rename Kimi logs.                               | Hidden       | —                                                                                                                                                                                           | —                              |

For Claude `TaskCreate` and `TaskUpdate`, the task summary copies only `subject`,
`activeForm` (or `active_form`), `taskId` (or `id` / `task_id`), and `status` from tool
input. These become `taskSubject`, `taskActiveForm`, `taskId`, and `taskStatus`;
`target` is derived from the same fields. It excludes `description` and arbitrary
`metadata`, including nested values. This restriction applies to the task summary,
not to the provider's own transcript.

For root Claude tasks, a successful structured create result associates its assigned
ID with the input subject. Successful renames update that association; deletion
removes it after the activity is recorded. The per-agent display cache survives
turns and runtime restarts, isolates native session IDs, and retains up to 1,000
names. Updates with only an ID and status can then show the name. Unknown or
evicted IDs, unscoped/subagent events, and unreadable cache files fall back to the
provider summary. Existing activity history is not rewritten. Description and
metadata never enter this cache.

### 3. Chat actions

Messages, files, reactions, and reads the agent performs in Slack or Feishu, plus
the side-effect wrappers around the actual platform write. `started` rows are
dropped: the `completed`/`effect` row is the visible action, and the audited
`external.effect.*` row dedupes against the `anima.*` one.

| Event                                                                                                         | When it fires                                                                                                                                                                                                                            | Tier                       | Shown inline                                                                                                                                                                                                        | On expand                                  |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `external.effect.completed:slack.ask.post` / `tool=anima.ask`                                                 | Agent posts a bounded Slack question with buttons.                                                                                                                                                                                       | Conversation               | `Asked <person>` / `Asked anyone` + question + `[option / option]`; the plain raw `anima ask ...` shell row is deduped.                                                                                             | Full question/options target if truncated. |
| `choice_response` inbox item                                                                                  | A human clicks a Slack ask option.                                                                                                                                                                                                       | Conversation (inbound)     | Inbound row from the answerer: `Selected: <option>` + original question; surface chip points to the original channel/thread/DM.                                                                                     | Full body shown inline.                    |
| `anima.ask.answer`                                                                                            | A human clicks a Slack ask option. Anima marks the ask answered and queues the `choice_response` item, then records this event. Rejected clicks (already answered, forbidden, not found, invalid option) are recorded with that outcome. | Audit                      | —                                                                                                                                                                                                                   | —                                          |
| `anima.shortcut.handoff`                                                                                      | A human hands a Slack message to the agent with the message shortcut. The message itself arrives as an inbox item.                                                                                                                       | Audit                      | —                                                                                                                                                                                                                   | —                                          |
| Slack or Feishu inbox item                                                                                    | A message, mention, DM, thread, or topic reply wakes the agent.                                                                                                                                                                          | Conversation (inbound)     | Actor + rendered message body + platform-appropriate surface chip. Slack mention and formatting forms are normalized before display.                                                                                | Full body shown inline.                    |
| `anima.message.send` / `update` (completed), `external.effect.completed:slack.message.*` / `feishu.message.*` | Agent posts or edits a chat message.                                                                                                                                                                                                     | Conversation (message row) | `Replied` / `Replied in thread` / `Replied to <person>` / `Edited message` / `Edited message in thread` / `Edited DM to <person>` + surface chip + full message body. Subtle warning badge when `warnings` present. | Full body shown inline.                    |
| `anima.file.send` (completed), `external.effect.completed:slack.file.send` / `feishu.file.send`               | Agent sends one or more files.                                                                                                                                                                                                           | Conversation (message row) | File row + caption + attachment cards.                                                                                                                                                                              | Full body shown inline.                    |
| `anima.message.react` (completed), `external.effect.completed:slack.reaction` / `feishu.reaction`             | Agent adds/removes a reaction.                                                                                                                                                                                                           | Conversation (light)       | `Reacted` / `Removed reaction` + reaction glyph/name + surface chip; subtle `noop` ("already present" / "not present").                                                                                             | —                                          |
| `anima.message.read` (completed)                                                                              | Agent reads Slack or Feishu history.                                                                                                                                                                                                     | Conversation               | `Read messages` + conversation · slice (`thread` / `around <time>` / `last N`) · message count.                                                                                                                     | Full target if truncated.                  |
| `anima.message.*` (failed), `external.effect.failed:slack.*` / `feishu.*`                                     | A chat message/file/react/read action fails.                                                                                                                                                                                             | Conversation               | Product title (`Message failed` / `Edit failed` / `File upload failed` / `Reaction failed` / `Read failed`) + error, matched by tool or `effect`.                                                                   | Full error.                                |
| `tool.call.started:anima.*`, `external.effect.started:slack.*` / `feishu.*`                                   | The pre-write/started phase of an Anima chat action.                                                                                                                                                                                     | Hidden (dropped)           | —                                                                                                                                                                                                                   | —                                          |

### 4. Reminders, subscriptions & session

Agent-owned schedules, channel/thread subscriptions, and provider-session rotation.

| Event                                                  | When it fires                                                                                                                                               | Tier                                          | Shown inline                                                                                                       | On expand   |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------- |
| `anima.reminder.schedule` (completed)                  | Agent schedules a reminder.                                                                                                                                 | Conversation                                  | `Scheduled reminder` + title · `at <nextDueAt>`.                                                                   | —           |
| `anima.reminder.cancel` (completed)                    | Reminder canceled.                                                                                                                                          | Conversation                                  | `Canceled reminder` + title.                                                                                       | —           |
| `anima.reminder.snooze` (completed)                    | Reminder snoozed.                                                                                                                                           | Conversation                                  | `Snoozed reminder` + `until <time>`.                                                                               | —           |
| `anima.reminder.fire` (completed)                      | Reminder wake fires and is enqueued.                                                                                                                        | Conversation                                  | Consumed into the inbound row: `Reminder` / `Reminder · fire #N`.                                                  | —           |
| `anima.reminder.preflight` (completed)                 | Hosted preflight result applied (succeeded/declined/errored). Best-effort audit after commit; no command or streams.                                        | Conversation                                  | `Reminder check passed` / `Reminder skipped: condition not met` / `Reminder check failed` + title · duration/exit. | —           |
| `anima.reminder.list` (completed)                      | Legacy: no longer recorded. Old rows remain.                                                                                                                | Audit                                         | `Listed reminders`.                                                                                                | —           |
| `anima.reminder.*` (failed)                            | A reminder action fails.                                                                                                                                    | Conversation                                  | `Reminder <action> failed` + error.                                                                                | Full error. |
| `anima.subscription.add`                               | A Slack mention creates a channel/thread subscription.                                                                                                      | Conversation                                  | `Subscribed to` + `#channel` · kind (`channel`/`thread`).                                                          | —           |
| `anima.subscription.remove`                            | Legacy: replaced by mute/unmute. Old rows still render.                                                                                                     | Conversation                                  | `Unsubscribed from` + `#channel`.                                                                                  | —           |
| `anima.subscription.mute`, `anima.subscription.unmute` | Agent mutes or unmutes a followed channel or thread (`anima subscription mute` / `unmute`).                                                                 | Audit                                         | None yet: no renderer                                                                                              | —           |
| `anima.session.rotate`                                 | User rotates a provider session, or the runtime archives one during automatic corruption recovery or when an Antigravity session reaches its context limit. | Conversation                                  | `Session reset` + `Archived N previous sessions` · note.                                                           | —           |
| `memory_coherence.outcome`                             | A scheduled Dreaming wake finishes.                                                                                                                         | Conversation (failure styling when it failed) | `Dreaming updated memory` / `Dreaming changed nothing` / `Dreaming failed`.                                        | —           |
| `anima.attention.suggestion`                           | Anima attaches an attention suggestion to an incoming item, such as a reminder preflight error or recovery.                                                 | Conversation                                  | `Attention` system event with the suggestion and its channel/thread.                                               | —           |
| `tool.call.started:anima.reminder.schedule`            | The started phase of a schedule.                                                                                                                            | Hidden (dropped)                              | —                                                                                                                  | —           |

### 5. Provider internals & diagnostics

Compaction, usage/rate-limit stats, retries, and raw streaming frames. Mostly
Audit or Hidden: these explain _how_ the provider ran, not what the agent did.

| Event                                                                                                                                                                                    | When it fires                                                                                                                                                                                 | Tier                  | Shown inline                                                 | On expand     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------ | ------------- |
| `*.compact.completed`                                                                                                                                                                    | Provider finishes context compaction.                                                                                                                                                         | Conversation (subtle) | `Context compacted` (a memory/continuity beat).              | —             |
| `*.compact.failed`                                                                                                                                                                       | Context compaction fails.                                                                                                                                                                     | Conversation          | `Context compaction failed` + error.                         | Full error.   |
| `*.compact.started`                                                                                                                                                                      | Provider begins compaction.                                                                                                                                                                   | Conversation (subtle) | `Compacting context`, once while it repeats.                 | —             |
| `*.session.stats`                                                                                                                                                                        | Provider reports turn/session usage.                                                                                                                                                          | Audit                 | `Session stats` + model · context · cached · output.         | —             |
| `claude.rate_limit`                                                                                                                                                                      | Claude reports rate-limit status.                                                                                                                                                             | Audit                 | `Rate limit updated` + status / type / reset when available. | —             |
| `codex.rate_limits.updated`                                                                                                                                                              | Codex reports updated rate-limit windows.                                                                                                                                                     | Audit                 | `Rate limit updated` + limit label + reset.                  | —             |
| `codex.model.rerouted`                                                                                                                                                                   | Codex switches model mid-run.                                                                                                                                                                 | Audit                 | `Model rerouted` + `from → to` + reason.                     | —             |
| `codex.warning` (and warning variants)                                                                                                                                                   | Codex emits a warning/config/deprecation notice.                                                                                                                                              | Audit                 | `Provider warning` + message/summary.                        | Full details. |
| `codex.protocol.invalid_json`                                                                                                                                                            | Codex writes a non-JSON line where JSON-RPC was expected.                                                                                                                                     | Audit                 | Surfaces generically when flagged warning/failed.            | Full error.   |
| `claude.provider.retry`                                                                                                                                                                  | Side-effect-free transient error; Anima retries the turn.                                                                                                                                     | Audit                 | `Provider retry` + reason.                                   | Full error.   |
| `claude.provider.resume_retry`                                                                                                                                                           | Transient error after partial progress; Anima resumes instead of repeating side effects.                                                                                                      | Audit                 | `Retrying session resume` + reason.                          | Full error.   |
| `provider.crash.retry`                                                                                                                                                                   | Provider child crashes; Anima retries the same inbox item with a recovery notice.                                                                                                             | Audit                 | `Provider retry` + attempt/max + error.                      | Full error.   |
| `provider.transient.retry`                                                                                                                                                               | Transient provider API error (5xx/overload, network or stream stall, safeguard false positive); Anima re-sends the same item on the same session after backoff (5s / 30s / 2min, 3 attempts). | Audit                 | `Provider retry` + attempt/max + error.                      | Full error.   |
| `provider.rate_limit.defer`                                                                                                                                                              | Provider rate limit or session quota; Anima parks the item until the reported reset (30s–6h, default 5min) instead of failing it. Bounded to 6 deferrals per item.                            | Audit                 | `Rate limit` + resume time.                                  | Full error.   |
| `runtime.failure_notice`                                                                                                                                                                 | Item failed for good (retries exhausted or terminal error); Anima replied in the originating DM/mention so the requester knows to resend.                                                     | Audit                 | `Failure notice` + reason.                                   | —             |
| `claude.session.resume_missing`                                                                                                                                                          | Stored provider session can't resume; a fresh one starts.                                                                                                                                     | Audit                 | `Provider session expired` / `Started a fresh session`.      | —             |
| `grok.session.load_missing`, `kimi.session.resume_missing`, `pi.session.resume_missing`, `antigravity.session.resume_missing`                                                            | Stored ACP or pi session can't resume; the adapter starts a fresh one.                                                                                                                        | Hidden                | —                                                            | —             |
| `antigravity.agent.unavailable`                                                                                                                                                          | Antigravity CLI does not list Anima's custom agent; the profile is appended instead.                                                                                                          | Hidden                | —                                                            | —             |
| `grok.model.catalog`                                                                                                                                                                     | Grok records the model authority it reported.                                                                                                                                                 | Hidden                | —                                                            | —             |
| `*.turn.started`, `*.turn.completed` (Grok, Kimi, pi, Antigravity)                                                                                                                       | Per-prompt lifecycle telemetry. Dropped before storage (`shared/runtime-event-noise.ts`); only old rows exist.                                                                                | Hidden                | —                                                            | —             |
| `runtime.restart_resumed`                                                                                                                                                                | A restart-drained inbox item resumes after service restart.                                                                                                                                   | Hidden                | —                                                            | —             |
| `kimi.approval.response`                                                                                                                                                                 | Legacy: no longer recorded. Old rows still render.                                                                                                                                            | Audit                 | `Approval answered` + response.                              | —             |
| `*.context.stats`                                                                                                                                                                        | Continuous mid-run context-window telemetry.                                                                                                                                                  | Hidden                | —                                                            | —             |
| `provider.reasoning`                                                                                                                                                                     | Sanitized reasoning snippet (not persisted).                                                                                                                                                  | Hidden                | —                                                            | —             |
| `*.system.init`                                                                                                                                                                          | Provider session initialization.                                                                                                                                                              | Hidden                | —                                                            | —             |
| `codex.model.verification`, `claude.system.status`                                                                                                                                       | Low-signal provider status.                                                                                                                                                                   | Hidden                | —                                                            | —             |
| Streaming frames: `*.stream.*`, `*outputDelta`, `*.thinking.delta`, `*.content.part`, `*.tool.call.part`, `*.tool_result`, hooks, plan display / non-Codex plan updates, diff, turn/step | Raw provider protocol and per-token telemetry.                                                                                                                                                | Hidden                | —                                                            | —             |
| `runtime.event:assistant`, `runtime.event:system.api_retry`                                                                                                                              | Legacy diagnostics, superseded.                                                                                                                                                               | Hidden                | —                                                            | —             |

## Known gaps

A few rows can't yet show everything because the field isn't emitted. These are
emission-side (backend), not rendering:

1. **Provider tool success carries no result.** Provider adapters emit
   `tool.call.started` + failures, but no `tool.call.completed` for _success_, so
   there's no result summary to attach to a tool row (search → N results, read →
   bytes/lines, fetch → status). Surfacing those needs a completed row (or a
   result attached to the started row).
2. **Some historical/unknown provider tools still lack a `target`.** Known
   file/shell/search tools now derive `target`/`command` where the provider gives
   enough input, but old rows and provider-specific tools outside the catalog can
   still fall back to a bare verb until their input shape is mapped.

> The Codex `webSearch` query (previously missing from the log) is now emitted,
> so the search query shows inline (the original "Research shows only Research"
> defect). Logged here as resolved for context.
