# Codebase Internals

This document is for contributors who need to change Anima itself. It names the code paths that move a message from Slack or Feishu into a provider runtime, and the files that persist state along the way.

It does not repeat the provider adapter details from [Provider layer](../runtime-providers.md). Start there when the change is inside `server/providers/`.

## Repo Layout

| Path                | What lives there                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server/`           | The Node runtime, local web API, operator CLI, agent-facing CLI tools, platform transports, provider adapters, services, and persistence stores. It builds to `dist/server/`.                                 |
| `shared/`           | Zod schemas and TypeScript types shared by `server/` and `web/`, including inbox items, agent config, activities, diagnostics, and URL helpers. It builds to `dist/shared/`.                                  |
| `web/`              | The dashboard UI package. It is Vite + React + TanStack Query, with its own `web/package.json`, tests, and ESLint config. Its production build is copied to `dist/web/`.                                      |
| `packages/animactl` | The published npm package shell for `anima` and `animactl`. The root build refreshes its package output from `dist/server`, `dist/shared`, and `dist/web`.                                                    |
| `scripts/`          | Build, packaging, install, docs, and test orchestration scripts. `scripts/prepare-animactl-package.mjs` copies the built server, shared, and web output, `templates/`, and `docs/` into `packages/animactl/`. |
| `docs/`             | The VitePress docs source, public docs assets, and architecture/user guides. `docs/.vitepress/config.ts` owns the public site navigation and sidebar.                                                         |

The import direction is simple: `server/` imports `shared/`; `web/` imports `shared/` through its alias; `shared/` does not import either side. The npm package under `packages/animactl` is packaging output, not an independent source tree.

The root `package.json` scripts reflect that split. `pnpm build` runs the server TypeScript build, the web build, then `scripts/prepare-animactl-package.mjs`. `pnpm build:server` compiles server and shared output without Vite.

## Inbound Pipeline

This section walks a Slack message through code. Feishu follows the same shape through its own transport and normalizers.

### 1. Slack Socket Mode

The Slack Socket Mode subscriber is `server/inbox/slack-subscriber.ts`.

`SlackInboxSubscriber` constructs a Bolt `App` with `socketMode: true`, registers `app.message`, `app.event('app_mention')`, shortcut handlers, interactive ask handlers, and Slack workspace-directory events, then starts and stops the Bolt app from `start()` and `stop()`.

`server/slack/resilient-socket-mode-receiver.ts` owns the connection and decides when Slack hears that an event arrived. Bolt acknowledges an event before its handler runs; the receiver acknowledges it once the handler has finished, so a message is in the wake queue first. When the handler fails, the event stays unacknowledged and Slack sends it again. Slack also sends another copy when an acknowledgement takes more than a few seconds: a copy that arrives while the first is still being handled waits for it, and a later one is recognized by its item id. Button clicks and shortcuts are acknowledged by their own handlers.

`server/transports/slack-message-transport.ts` wraps `SlackInboxSubscriber` in the transport interface from `server/transports/message-transport.ts`. `server/inbox/subscriber.ts` chooses the Slack transport when an agent has Slack tokens and adds Feishu when that transport is connected.

The runtime host wires the pieces together through `server/runtime/host.ts` and `server/runtime/agent-runner.ts`: runnable agent config becomes an inbox subscriber, wake queue, runtime worker, and provider runtime.

### 2. Slack event normalization

Slack event filtering and normalization live in `server/inbox/slack-events.ts`.

`server/inbox/slack-subscriber.ts` calls `isRoutableSlackMessage` before doing any queue work. For routable events, it derives a stable item id with `slackMessageEventId` from `server/ids.ts`.

Before that, `withCanonicalSlackVisibleText` in `server/slack/message-text.ts` settles the text everything else uses: the blocks when there are any, otherwise `text`, followed by the cards an app attached. Alert tools often put the whole post in a card, the mention included. Previews that Slack attaches for a link aren't part of the text. `anima message read` uses the same function.

`server/inbox/slack-ingest.ts` turns the Slack event into a `SlackInboxItem` from `shared/inbox.ts`. `buildSlackInboxItem` adds sender profile data, channel profile data, readable mention text, permalink, file metadata, and Slack unfurl previews. Messages containing Slack permalinks wait for preview enrichment before enqueue: an immediate read and retries around 2 and 7 seconds share an 8-second total preview budget. Existing previews and ordinary messages skip that wait. Reads target only the containing message, never the linked channel or DM. The preview client disables SDK retries and rate-limit backoff, bounds each request, and aborts at the budget boundary. If no preview is obtained, the original wake proceeds with `previewStatus=unavailable`; both delivery paths explain that this is not evidence of an absent preview or permission to read the linked target. No post-enqueue callback mutates a claimed item or starts a second wake.

### 3. Ingest decision pipeline

The shared decision skeleton is `server/inbox/ingest-pipeline.ts`.

`runIngestPipeline` executes the same ordered hooks for Slack and Feishu:

1. `hasSeenRecently` dedupe check against the wake queue and the newest 10,000 message ledger rows, the window `enqueue` dedupes against;
2. `decide`, which returns a reason and whether to start the runtime;
3. `enrich`, which builds the final inbox item;
4. tag the item with `attentionSuggestion` and parsed `wakeReason`;
5. `enqueue` through `WakeQueueService`;
6. optional post-enqueue effects such as subscription activity;
7. optional attention-suggestion activity;
8. structured ingest log output.

Slack-specific decisions live in `server/inbox/slack-subscription.service.ts`. DMs wake immediately. `app_mention` wakes immediately and follows the relevant thread when there is a channel/thread context. Human and bot/app thread replies wake through an existing unmuted thread follow; an unmentioned bot/app reply cannot create or revive one. When the agent's post or a mention lifts a thread mute, the follow records `botRepliesMutedAt`: human replies wake again, unmentioned bot/app replies stay suppressed until an explicit unmute. The 30-day lapse still ends the follow for human replies, but store cleanup keeps a record that holds `botRepliesMutedAt`, so a later post or mention does not bring bot replies back. Top-level bot/app posts stop unless directly mentioned, and broadcast mentions are not direct mentions. Human-authored channel messages wake when a channel subscription exists and is not muted.

The subscription primitives are in `server/inbox/subscription.service.ts`. That file owns channel/thread subscription ids, follow/mute state, activity timestamps, wake counters, and attention suggestions. Slack and Feishu each have a thin decision adapter: `server/inbox/slack-subscription.service.ts` and `server/inbox/feishu-subscription.service.ts`.

### 4. Subscription records

Persisted subscriptions are `SubscriptionRecord` values from `server/storage/schema/subscription.store.ts`, managed by `server/inbox/subscription.service.ts`.

A subscription is the durable "this agent is listening here" record. It can be `kind: 'channel'` or `kind: 'thread'`, has an `agentId`, `channelId`, `lastActivityAt`, `updatedAt`, optional `mutedAt`, and a `platform` field of `'slack'` or `'feishu'`.

The current persisted id strings are compatibility surface:

- channel: `slack-subscription:${agentId}:${channelId}:channel`
- thread: `slack-subscription:${agentId}:${channelId}:thread:${threadTs}`

The prefix is still `slack-subscription` for both platforms. Feishu is distinguished by the `platform` field and, for legacy records, by `legacyPlatformForChannelId` in `server/inbox/subscription.service.ts`.

### 5. Wake queue

`server/inbox/wake-queue.service.ts` is the business service around the wake queue. `server/storage/schema/wake-queue.store.ts` is the direct persistence store.

`WakeQueueService.enqueue` inserts the item into `wake-queue.json`, records the inbox item in the message ledger through `server/messages/message.service.ts`, and calls `signalWake` from `server/inbox/wake-signal.ts`.

The wake queue file is v2:

```text
agents/<agentId>/wake-queue.json
  items: active queued/running work
  seen: settled dedupe markers
  unreadable: rows this version can't read, only when there are any
```

`server/storage/schema/wake-queue.store.ts` reads older flat queue files and migrates them in memory to v2 shape. It does not write a downgrade path back to the flat format.

A row this version can't read, usually a kind that a newer Anima added before a downgrade, doesn't stop the queue. It moves to `unreadable` unchanged, with one warning in the agent log, and still counts as seen. Every read tries it again, so it runs once a version that knows it is installed.

The active statuses come from `shared/inbox.ts`: `queued`, `running`, `completed`, and `failed`. The v2 file keeps only active `queued` and unsettled `running` items in `items`. Settled ids move to `seen`, with retention bounded by `WAKE_SEEN_RETENTION_MS` and `WAKE_SEEN_MAX_ENTRIES`.

`WakeQueueService.takeNextRunnable` claims work for a worker. It recovers stale running work when the previous worker is no longer alive or the item is older than the stale-running threshold. `WakeQueueService.takeNextFollowup` claims same-session queued items for the currently active worker.

`enqueue(item, { holdUntilRun: true })` is for context that must not wake the agent. When no agent work is running, the item is stored with `handling.heldAt`: it never starts a run, does not count as pending work or a restart blocker, and claiming agent work releases every held item, in the same update, into that run as follow-ups. That includes real work appended to a scheduled Dreaming wake; Dreaming alone releases nothing. While agent work is running the item is queued normally. `releaseHeld(id, replacement)` atomically replaces a held item with the request that now addresses it (for example, a later mention of the same comment) and wakes the agent; delivered items are left alone. `withdrawHeld(id)` removes a held item and keeps its dedupe marker, for when another request supersedes it.

With `cursorDelivery` on, a queued Slack wake receives the newest bounded context of its conversation. The envelope labels the original wake as a trigger, with received, queued, and (when claimed) start timestamps. If newer messages are included, it marks the trigger as earlier and asks the agent to reconcile later completion, cancellation, or reassignment before acting. Nothing decides that an older request is obsolete. Only queued wakes whose messages were actually shown on the same surface are coalesced. For the first prompt of a run they are attached to the run at provider start and settled once the agent has read that prompt. A context cursor alone cannot acknowledge an omitted request, and merged follow-ups leave unshown requests queued. A crash after provider delivery but before queue acknowledgement can repeat a request, never lose it. Wakes from other conversations stay queued.

`signalWake` wakes a local worker for the same Anima home and agent immediately. If there is no local listener, the writer updates one byte in `run/wake.<agentId>`. The runtime host already watches that directory and forwards the notification to the matching worker. The file contains no message content. Only the queue can hand out work, so repeated notifications are safe.

This works for any transport, including web requests such as owner onboarding, Retry now, and Zoom. Held and staged items wait for release or publication. Deferred and quiet requeues stay silent. The worker still polls every 15 seconds by default to pick up due work, recover from missed notifications, and reclaim stale running items.

### 6. Runtime worker

The runtime executor is `server/runtime/runtime-worker.ts`.

`AgentRuntimeWorker.start` subscribes to wake signals, starts the fallback poll timer, and calls `drainOnce`. The drain loop claims one runnable item at a time with `queue.takeNextRunnable`, rebuilds context through `server/runtime/context.ts`, and builds provider input through `server/runtime/runtime-bridge.ts`.

While the provider is running, `server/runtime/followup-appender.ts` watches for queued follow-up items. Accepted follow-ups call `AgentRuntime.appendToActiveRun`, are marked appended to the active item, and are settled as part of the active run.

The worker also owns abort and drain behavior. `server/runtime/active-run-control.ts` handles idle timeout, stalled runs with a message waiting, stop, and restart-drain requests. `server/runtime/active-item.ts` records the current audited item so agent-facing tools can resolve the item at call time.

[Dreaming](../concepts.md#memory) uses the same queue and worker (its modules keep the historical `memory-coherence` name). `server/memory/memory-coherence-scheduler.ts` enqueues Dreaming items, and `server/runtime/runtime-worker.ts` records before/after digests with `server/memory/memory-coherence-outcome.ts`.

### 7. Provider runtimes

Provider adapters live in `server/providers/`.

The adapter contract is `AgentRuntime` in `server/providers/contract.ts`. It requires `run` and `appendToActiveRun`, and may expose `close`, `health`, and `requestDrain`.

`server/providers/factory.ts` chooses the adapter by provider kind:

- `server/providers/claude.ts` for `claude-code`;
- `server/providers/codex.ts` for `codex-cli`;
- `server/providers/grok.ts` for `grok-cli`;
- `server/providers/kimi.ts` for `kimi-cli`.

Provider adapters own the protocol to the underlying CLI process. They do not decide chat attention, queue priority, prompt construction, or visible chat output. See [Provider layer](../runtime-providers.md) for adapter details.

Provider config is validated in `shared/agent-config.ts` and `shared/provider-catalog.ts`. The Claude transport enum intentionally contains only `stream-json`; stale removed values fail loudly during validation.

### 8. Outbox boundary

Plain provider output is internal runtime output. It is recorded for inspection, but it is not a Slack or Feishu reply.

Visible outbound actions go through the agent-facing `anima` CLI entry in `server/cli/anima.ts` and tool implementations under `server/tools/`. Message sending, message updates, file send/fetch, reactions, asks, subscriptions, and environment tools all resolve the audited runtime item and write activity.

The operator CLI entry is `server/cli/animactl.ts`; it starts the server/web processes and service supervisor commands. The shared CLI registration helpers live in `server/cli/service.ts` and `server/cli/shared.ts`.

### 9. Activity trail

Activities are append-only per-agent records.

`server/activities/activity.service.ts` is the service layer. `server/storage/schema/activity.store.ts` writes `agents/<agentId>/activity.jsonl` and rotates old segments under `agents/<agentId>/activity.archive/` through `server/storage/jsonl-log.ts`.

Runtime events, provider output/tool rows, platform tool rows, reminders, subscriptions, and attention suggestions all record through this path. The web Activity view reads the feed through server web routes under `server/web/` and renders it in `web/src/views/agents/activity/`.

`ActivityStore.record` stamps `activityId` and `createdAt` while it holds the log's file lock (`JsonlAppendLog.appendBuilt`). Append order across processes is therefore `createdAt` order, provided the wall clock does not step backwards. Readers that stop early on `createdAt`, such as the settle-time usage read in `server/runtime/item-activities.ts`, rely on this and keep only a finite ten-minute margin for rows out of order.

## State And Storage

The selected Anima home comes from `server/anima-home.ts`: `ANIMA_HOME`, then a local `./.anima` directory if present, then `~/.anima`. An explicit async home scope takes priority over the environment. The default local-vs-user-home choice is made once per working directory in each process; creating or deleting a local directory does not retarget an existing process. Explicit environment and scope selections remain dynamic.

The home contains runtime config and state together:

```text
config.json
agents/<agentId>/config.json
agents/<agentId>/wake-queue.json
agents/<agentId>/messages.jsonl
agents/<agentId>/activity.jsonl
agents/<agentId>/sessions.json
agents/<agentId>/subscription.json
agents/<agentId>/reminders.json
agents/<agentId>/asks.json
cache/
logs/
run/
```

Agent config files are managed by `server/storage/schema/agent.store.ts`. The default agent home path helper is in `shared/agent-home.ts`, but the runtime state directory above is the Anima home, not the provider working directory.

The storage layer starts with `server/storage/json-file.ts`, which provides atomic JSON writes, file locks, and a small process-local cache. `JsonFile.update` leaves the file untouched when the new value serializes to the bytes already on disk, so a no-op update keeps the file's mtime and every process's cached copy. A new value for a missing file is always written, and files with a mode (the 0600 Linear stores) always rewrite a new value, to reapply the mode. `server/storage/json-store.ts` adds schema parsing and validation. JSONL append/read/rotation is in `server/storage/jsonl-log.ts`.

Typed stores live in `server/storage/schema/`. Examples:

- `server/storage/schema/agent.store.ts` for `agents/<agentId>/config.json`;
- `server/storage/schema/wake-queue.store.ts` for `agents/<agentId>/wake-queue.json`;
- `server/storage/schema/message.store.ts` for message ledger persistence;
- `server/storage/schema/activity.store.ts` for activity JSONL;
- `server/storage/schema/session.store.ts` for provider session ids and latest provider stats;
- `server/storage/schema/subscription.store.ts` for listening state;
- `server/storage/schema/cache.ts` for reconstructable platform caches.

Session state is not one provider session per chat thread. `server/storage/schema/session.store.ts` stores the provider-native session id under the agent's primary session record. Provider adapters update it through the effects sink in `server/runtime/runtime-bridge.ts`.

### Slack workspace directory

The Slack workspace directory replica is stored at:

```text
cache/slack/teams/<teamId>/directory-v2.json
```

The schema is in `server/storage/schema/cache.ts`, and the service is `server/slack/workspace-directory.service.ts`.

Entries have per-entry `syncedAt` timestamps. Full user and channel refreshes have `usersFullSyncAt` and `channelsFullSyncAt`; channel refreshes also record `channelsFullSyncTypes`.

The freshness rule is in `server/slack/workspace-directory.service.ts`: fresh cached entries are returned immediately; stale cached entries are also returned immediately, while a single-flight background refresh updates the cache. Channel collection hits are honored only if the cached `channelsFullSyncTypes` covers the requested Slack conversation types.

### Linear user directory

Linear people seen in webhooks are stored at:

```text
cache/linear/users.json
```

Entries are keyed by Linear user id and hold the name, an https avatar URL and `updatedAt`. Every delivered webhook names its sender, so the directory needs no Linear API calls. An entry is rewritten when the name or avatar changes, and otherwise at most once a day, so `updatedAt` tracks when the person was last seen. The transport (`server/transports/linear-message-transport.ts`) records the sender through `server/linear/user-directory.ts` after the request is persisted, in the background: a slow or failing directory write never delays or fails the delivery. The file keeps the 1,000 people seen most recently.

Linear rows in the message ledger carry the sender's Linear user id but never an avatar. When history is read, `server/web/message-profiles.ts` adds the current name and avatar from the directory.

### File caches

Platform file caches are reconstructable and live under `ANIMA_HOME/cache`.

The schema comments in `server/storage/schema/cache.ts` list the current layout:

- `cache/slack/files/<teamId>/<fileId>/meta.json`;
- `cache/slack/files/<teamId>/<fileId>/<safe original filename>`;
- `cache/feishu/files/<safe resource id>/meta.json`;
- `cache/feishu/files/<safe resource id>/<safe filename>`;
- `cache/feishu/tenants/<tenant or app id>/directory.json`;
- `cache/linear/users.json`.

Slack file download/cache code is in `server/slack/slack-file.service.ts`. Feishu file download/cache code is in `server/feishu/feishu-file.service.ts`.

Eviction is in `server/storage/file-cache-eviction.ts`. Each platform cache has a 1 GiB cap, entries newer than 24 hours are pinned, and sweeps are throttled to avoid repeatedly scanning the same root.

## Web Dashboard

The dashboard is the `web/` package. Routes are in `web/src/router.tsx`: agent tabs include Activity, Channels, Profile, and Reminders under `web/src/views/agents/`; the knowledge-base browser is under `web/src/views/kb/`. Data fetching uses TanStack Query with keys centralized in `web/src/lib/query-keys.ts`; polling intervals are centralized there as `refetchIntervals`. Agent list/status hooks are in `web/src/hooks/useAgentDirectory.ts`. The app-level query client in `web/src/query-client.ts` sets `retry: 1` by default because the server is local. `web/vite.config.ts` uses the standard Vite React plugin and does not currently configure React Compiler, so do not assume compiler-driven memoization behavior.

## Feishu

Feishu is a parallel transport that plugs into the same ingest pipeline.

`server/transports/feishu-message-transport.ts` starts the Feishu websocket client from `server/feishu/client.ts`, normalizes receive-message and reaction events with `server/feishu/events.ts`, enriches directory data through `server/feishu/directory.service.ts`, and calls `runIngestPipeline` from `server/inbox/ingest-pipeline.ts`.

Feishu attention decisions live in `server/inbox/feishu-subscription.service.ts`. Feishu message content conversion and attachment extraction live in `server/feishu/message-content.ts`. Feishu markdown/post output helpers live in `server/feishu/markdown-to-feishu-post.ts`.

For operator-facing setup and scopes, see [Feishu runbook](../agent/feishu.md).

## Linear

Linear arrives through signed webhooks rather than a socket. The dashboard forwards `/webhooks/linear` (and the legacy `/webhook`) on the public address byte for byte to a loopback listener owned by the agent service, which mounts only `/webhook` and runs only while an enabled agent has a complete identity. `server/transports/linear-message-transport.ts` verifies each request's signature, timestamp and installation, persists it, then acknowledges it. Agent-facing behavior is in [Work in Linear](../agent/linear.md); operator setup is in [Connect Linear](../guide/connect-linear.md) and exact behavior in the [Linear reference](../reference/linear.md).

- **Sessions.** `server/linear/session.service.ts` turns session events into inbox items and receipts. The receipt lifecycle is documented on `LinearReceipt` in `server/storage/schema/linear.store.ts`, and every transition goes through `server/linear/receipt-state.ts`. The runtime posts "Received by Anima." without waiting for model capacity, and a queued/executing status only while a request is actually queued or its run is executing. A crashed or interrupted run gets an error notice; a run that ends normally gets nothing, so the agent's own reply closes the request. A response or error must close a request its run owns. A thought or question that covers none may still go to a session whose latest event is an open request or a request the agent answered with a question; Linear accepts both on a session awaiting input. Such a post changes no receipt and is deduplicated on its content and the session's latest request. A Stop, a response, an error or a closed self-delegation ends that.
- **Own sessions.** `anima linear start` records the session it creates, so the matching `created` webhook does not enqueue another run. If no session ID was recorded, that webhook follows normal intake so automation is not lost. Start request IDs are retained, including unknown results, until the identity is removed or reinstalled, so reusing an old ID cannot create duplicate work. A session whose first prompt shows the app delegated the issue to itself gets no wake; its acknowledgement is a response that ends it, because the agent reports on the issue. If that origin cannot be confirmed, it follows normal intake.
- **Notifications.** `server/inbox/linear-notification.service.ts` decides which inbox notifications wake the agent and which are held for its next run; `server/inbox/linear-comment-delivery.ts` links a delivered comment to a session that arrives later.
- **API audit.** `server/tools/linear-api.ts` records a call ID, the agent and run when available, the operation type, up to five top-level schema field names (never aliases), the number of distinct response fields when greater than one, and the request outcome. For a single root field, a key in a known issue argument is recorded as the subject. For one supported field, `server/linear/api-summary.ts` also keeps a bounded projection of selected result fields: issue key/title/URL, mutation success, requested change-field names, returned state/assignee/delegate names, or returned-list count and pagination flag. Aliases and fragments are resolved against the selected operation; requests with several root fields do not acquire one guessed subject or confirmation. No extra lookup runs for display. Full query text, other variables, response bodies, operation names, aliases, error bodies and credentials are omitted. API request failures keep only the failure category and HTTP status when available. A proven credential failure before sending is recorded as `not_sent`, without attributing the token endpoint's status to the API call. If the initial record cannot be written, no request is sent; if the outcome record fails after a response, the command keeps the result and prints a warning. API calls create no outbox entries. A call that may have been sent has an unknown outcome on failure, which does not prove the write had no effect.
- **Credentials.** `server/runtime/host.ts` puts `LINEAR_ACCESS_TOKEN` and `LINEAR_ACCESS_TOKEN_EXPIRES_AT` in a run's environment at start; a running child never sees refreshed values. `anima linear token -- <command>` (`server/tools/linear-cli.ts`) refreshes them and passes them only to the named program's environment; Anima itself never writes the token to stdout or stderr. Anima keeps the refresh token. A refresh failure leaves other connected places working, but Linear commands need a connected, enabled identity.

## Invariants That Matter

- Plain provider output is not a reply; visible chat output begins at the `server/tools/` outbox boundary.
- Supported outbound messaging is recorded by `anima` CLI tools registered from `server/cli/anima.ts`. General Linear API calls record bounded operation and result metadata without message bodies or outbox entries; token retrieval and direct external API calls are outside this audit boundary.
- Wake-queue v2 format in `server/storage/schema/wake-queue.store.ts` has read migration from older files but no downgrade path below its introduction.
- Subscription `subscriptionId` strings from `server/inbox/subscription.service.ts` are compatibility surface; do not change their shapes without a migration.
- Provider transports are enum-validated in `shared/agent-config.ts`, so removed values fail loudly instead of silently falling back.
- Timestamps written by stores use ISO-8601 strings, generally through `nowIso` in `server/ids.ts` or `Date#toISOString`.
- Services return data or throw; HTTP response construction belongs in `server/web/` route modules and CLI formatting belongs in `server/cli/` or `server/tools/`.
- Store modules under `server/storage/schema/` own one persisted file family; cross-store business flow belongs in service modules such as `server/inbox/wake-queue.service.ts`.

## Testing Map

Server tests live in `server/tests/*.test.ts` and run with Node's built-in test runner after TypeScript compilation to `dist/server/tests/*.test.js`.

The tier runner is `scripts/run-tests.mjs`:

- `unit` covers most pure services, stores, parsing, provider helpers, and runtime-host unit behavior;
- `api` covers local web API route behavior;
- `runtime` covers provider adapters, CLI subprocess behavior, runtime worker integration, and service process behavior;
- `runtime-antigravity` and `runtime-others` are its two halves, which CI runs side by side;
- `fast` is `unit + api`;
- `all` is `unit + api + runtime`.

The tier list is self-auditing. `scripts/run-tests.mjs` scans `server/tests/*.test.ts` and fails if a test file is missing from a tier, listed in more than one tier, or left stale after deletion.

Shared test helpers live under `server/tests/helpers/`. Common setup and polling helpers are in `server/tests/helpers/harness.ts`. Runtime worker helpers are in `server/tests/helpers/runtime-worker.ts`; Slack and Feishu helpers are in `server/tests/helpers/slack.ts`, `server/tests/helpers/slack-api.ts`, and `server/tests/helpers/feishu.ts`.

Use `waitFor` from `server/tests/helpers/harness.ts` for asynchronous effects. Fixed sleeps should be rare and commented with the reason; existing deliberate-delay comments are in `server/tests/helpers/runtime-worker.ts` and `server/tests/runtime-upgrade.test.ts`.

Web tests live next to web code, such as `web/src/hooks/useAgentDirectory.test.ts` and `web/src/lib/activity-feed.test.ts`, and run through Vitest with `pnpm --dir web test`.

CI lives in `.github/workflows/ci.yml`. The main `test` job runs on Ubuntu and executes typecheck, lint, build, package smoke, fast server tests, and web tests. The two `runtime-tests` jobs run on macOS because the runtime tier is macOS-shaped: production runs on a Mac host, and launchd tests pin Darwin service paths.
