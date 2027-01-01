# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

Anima is a local runtime that turns a code-agent runtime (Codex, Claude Code, Kimi Code, Grok Build, OpenCode, pi, or Antigravity CLI) into a durable teammate in Slack or Feishu, with optional Linear app sessions. One agent identity maps to one **primary provider session** that spans every DM, channel, chat, and thread - not one session per thread. See `docs/architecture/overview.md` for the architecture and `README.md` for the user-facing pitch.

## Commands

```bash
pnpm build           # clear dist/server + dist/shared, tsc, build UI and the animactl package
pnpm build:server    # rebuild dist/server (including tests) and dist/shared; skips Vite
pnpm typecheck       # alias of type-check: server + web TypeScript
pnpm test            # default fast gate: server/web build + unit/api tests
pnpm test:fast:dist  # run the fast gate against an already-built dist
pnpm test:runtime    # heavier CLI/provider/service subprocess integration tests
pnpm test:all        # full build + every compiled test file
```

Both type-check spellings run web `tsc -b --force`, which writes build metadata under
`web/node_modules/.tmp`. Use checkout-local dependencies, not a `node_modules` symlink
to another checkout. For server-only checking, use `pnpm --dir server type-check`.

Run a single test (after `pnpm build:server`):

```bash
node --test dist/server/tests/runtime.test.js
node --test --test-name-pattern='primary session' dist/server/tests/runtime.test.js
```

Services. `animactl services` is an environment-neutral supervisor. Target an environment by setting `ANIMA_HOME`; the web app port comes from that environment's `config.json` `dashboardPort` (default 4174).

```bash
pnpm services:status
pnpm services:restart           # builds, then stops + starts agent + web app
pnpm services:stop
pnpm services:start
```

CLIs (`dist/server/cli/animactl.js` for environment control, `dist/server/cli/anima.js` is on the agent runtime's PATH):

```bash
node dist/server/cli/animactl.js server                 # chat transports + reminder scheduler + worker loop (foreground)
node dist/server/cli/animactl.js web                    # local Anima web app (foreground)
node dist/server/cli/animactl.js services <op>          # supervisor: daemon server + web for one env (install|uninstall|start|stop|restart|status|dashboard)
```

Global flag on `animactl`: `--agent <id>` goes **before** the subcommand. The Anima home is resolved via `ANIMA_HOME` env var, then `./.anima` if present, then `~/.anima`. Without an explicit env or async scope, the local-vs-user-home choice is fixed on first use per working directory for the process. The Anima home holds config and state together (`config.json`, `agents/<id>/config.json`, `agents/<id>/inbox.json`, sessions, activities, reminders, subscriptions).

## Architecture

The repo is one TypeScript Node ESM project (`"type": "module"`, NodeNext, strict, `noUncheckedIndexedAccess`). Source and tests are under `server/` (`server/tests/` for tests), compiled to `dist/server/`; shared code compiles to `dist/shared/`. The Vite/React web app is a separate package under `web/`.

### Event flow

```
Slack Socket Mode ──┐
Feishu events/WS ───┼──► transports/inbox ──► Runtime worker ──► Codex / Claude / Kimi / Grok / OpenCode / pi / agy CLI
Linear webhooks ────┤
Reminder scheduler ─┘                                                    │
                                                                         ▼
                                                          anima CLI tools (messages,
                                                          files, reactions, asks,
                                                          reminders) -> audited
                                                          activities + platform output
```

The chat transports, reminder scheduler, and agent worker all run in one `agent` process per environment. The web app is a separate process so it stays available for inspection even if the agent is down.

### Key modules

- **`server/agents/`** — Agent config and lifecycle service. `agent.service.ts` owns create/patch/delete/list/status-facing config behavior; `agent-slack.service.ts` and `agent-feishu.service.ts` own platform connection/display info and owner onboarding.
- **`server/transports/`** — Inbound platform transport lifecycle. `MessageTransportRunner` starts/stops Slack and Feishu transports; `RuntimeHost` separately owns the optional `LinearMessageTransport`. Keep this about connection/event ingestion; do not grow it into an outbound message API.
- **`server/inbox/`** — Inbox business layer and wake routing. Slack and Feishu event normalization, subscription eligibility, reminder wake ingestion, and wake queue lifecycle orchestration live here.
- **`server/storage/schema/wake-queue.store.ts`** — Wake queue persistence store. It owns queued/running/settled inbox item state plus direct single-store operations (`find`, `list`, `insertIfAbsent`, `replaceItem`, `takeNextRunnable`, `complete`, `fail`, `requeue`, `requestStop`). It does not own cross-store business flow.
- **`server/storage/schema/activity.store.ts`** — Per-agent append-only activity store. Runtime events, provider tool rows, platform tool rows, reminders, and subscription ops write through this path.
- **`server/messages/`** — Per-agent message ledger and projections. It projects inbox items and activity rows into `messages.jsonl`, backs `anima history`, `anima inbox`, `anima outbox` and `anima message search`, and is agent-visible history, not workspace-wide platform search.
- **`server/slack/`** — Slack API/data helpers only. SDK client creation, pure Slack formatting helpers, and workspace directory/cache logic live here. Agent attention and inbox semantics belong in `inbox/`.
- **`server/feishu/`** — Feishu API/data helpers: SDK client creation, event normalization, directory lookup, message content conversion, file/resource handling, and scope/auth helpers. Keep Feishu protocol mechanics here; agent attention and wake decisions still belong in `inbox/`.
- **`server/linear/`** — Optional Linear app identity and session services: OAuth installation, signed-webhook validation, durable receipts, and outbound session activities. Receipt kinds and states are documented on the `linear.store.ts` schema; every state change goes through `receipt-state.ts`. `anima linear reply` answers an envelope's `reply_to` target with a session activity or, through `comment.service.ts`, an ordinary Markdown comment; generic workspace operations use `anima linear api`; `anima linear start` opens a session through `session.service.ts`. `AppUserNotification` webhooks become `linear_notification` inbox items in `inbox/linear-notification.service.ts`. `reply-files.service.ts` uploads `reply --file` attachments; `contact-policy.ts` refuses writes that reach someone on the do-not-contact list; `user-directory.ts` keeps the Linear people seen in webhooks. The listener lifecycle stays in `transports/`; accepted work joins the existing wake queue and primary provider context.
- **`server/zoom/`** — Optional Zoom calls. The web process owns a live call (`ZoomService` is created in `web/app.ts`), so restarting the dashboard ends it. `zoom.service.ts` owns settings, keys, joining, and leaving; `meeting-session.ts` owns one call: what was said, the requests it hands the agent as inbox items, and the answers. `recall.ts` speaks Recall and `live.ts` speaks GPT-Live. `anima zoom` and the live parts of `anima meeting` reach the web process through the Unix socket in `bridge.ts`.
- **`server/meetings/`** — Saved meeting records: capture during a call, and the history behind `anima meeting`.
- **`server/slack-interactions/`** — Slack shortcut and interactive modal handling. This is an inbound interaction surface that currently coordinates with `inbox/` (message handoff) and reads runtime status for the read-only Home view; be careful not to deepen cycles between it and `inbox/`.
- **`server/tools/`** — Agent-facing `anima ...` command implementations: message/read/react/file/ask/subscription/env tool behavior and CLI registration. New business semantics should move into services instead of growing command files.
- **`server/asks/`** — Interactive ask persistence and answer handling. Today the interactive UI path is Slack-specific; keep durable ask state separate from platform rendering.
- **`server/kb/`** — Knowledge-base registry, browsing, raw file serving, path safety, and docs exposure for the dashboard.
- **`server/env/`** — Per-agent provider environment storage, encryption/decryption, key validation, and masking.
- **`server/provider-usage/`** — Provider usage/account probing. It should stay decoupled from provider runtime adapters.
- **`server/runtime/`** — Runtime item execution. `runtime-worker.ts` drains the wake queue, handles active-run follow-ups, stop/idle/crash behavior, prompt construction, provider effects, session stats, and activity emission.
- **`server/providers/`** — Provider adapter layer. Claude Code, Codex, Kimi Code, Grok Build, OpenCode, pi, and Antigravity CLI adapters own only their provider protocols; `child-process.ts` is the shared spawn layer. The Grok, Kimi, OpenCode, and Antigravity ACP adapters also share `acp-json-rpc.ts` (JSON-RPC transport), `acp-updates.ts` (session-update parsing), and `acp-midturn-followup.ts` (mid-turn follow-up policy); Grok, Kimi, and Antigravity share `acp-permissions.ts` (permission option picker).
- **`server/reminders/`** — Reminder records, repeat-rule parsing (`every:15m`, `daily@09:00`, `weekly:mon,fri@09:00`), reminder lifecycle/activity, and the `anima reminder` CLI. Due reminders become inbox items through `inbox/`.
- **`server/memory/`** — Dreaming: the scheduler that queues each agent's nightly memory pass, and the check of what a pass changed.
- **`server/usage/`** — Token ledger: records the usage providers report and builds the daily and total reports.
- **`server/provider-cli/`** — The provider CLIs installed on this machine: detection, updates, and the machine-wide locks that keep an update and a launch apart.
- **`server/storage/`** — Persistence primitives and typed stores: JSON files, JSONL logs, file locks, safe filenames, and `storage/schema/*` store modules. Folder layout is under `$ANIMA_HOME/agents/<agentId>/`.
- **`server/settings/`** — Runtime-wide settings: dashboard password-auth state, the do-not-contact list (`do-not-contact.service.ts`), and the public address check (`public-url-check.ts`).
- **`server/services/`** — Environment-neutral daemon supervisor. `supervisor.ts` (start/stop/status with pid files, log files, `ps` orphan fallback, env scrub); `launchd.ts` and `systemd.ts` install and control the OS services; `service-start.ts` resolves a stable Node path for service definitions and confirms a started service stays up; `system.service.ts` backs the system API (provider availability, server info, detached services restart); `provider-model-probes.ts` reads each provider's live model catalog for it; `restart-drain.ts`, `restart-gate.ts`, and `restart-result.ts` hold the restart drain, idle gate, and result record. Called by `cli/services-cli.ts` to back `animactl services <op>`.
- **`server/runtime-management/`** — Managed runtime install/update/status logic, npm release-track checks, and stable/canary upgrade orchestration. This is operator/runtime package management, not provider execution.
- **`server/diagnostics/`** — Support/diagnostic aggregation for agent health, runtime state, package info, and recent logs. Keep this allowlisted and secret-free.
- **`server/activities/`** — Activity service and formatting helpers shared by runtime, tools, diagnostics, and UI feed projection.
- **`server/web/`** — Web API backend and static app host. Route modules parse HTTP input, call services, redact secrets, and return view data. `public-ingress-routes.ts` forwards Linear webhooks arriving at the public address to the runtime's loopback receiver. UI package under `web/` builds to `dist/web/`.
- **`server/runtime/host.ts`** — The agent service host. It wires runnable agents, chat transports, reminder subscribers, wake queues, runtime workers, and provider adapters into one foreground `agent` process.
- **`server/cli/anima.ts`** — Agent-facing CLI entry. Registers `anima message`, `anima history`, `anima inbox`, `anima outbox`, `anima whois`, `anima places`, `anima env`, `anima ask`, `anima reminder`, `anima subscription`, `anima file`, `anima reaction`, `anima linear`, `anima zoom`, and `anima meeting`.
- **`server/cli/animactl.ts`** — Operator CLI entry (`server`, `web`, `services`, `runtime`, `dashboard-auth`).

### Vocabulary

- **Agent** — durable teammate identity, defined in config and connected to one or more chat platforms.
- **Session** — long-lived primary working context (`agent:<agentId>:primary`). **Not** one-per-thread.
- **Chat surface** — the DM, channel, thread, Feishu chat, Feishu topic, or Linear agent session a message came from.
- **Inbox item** — inbound Slack/Feishu/Linear message, reminder wake, ask choice, or user/system item queued for an agent.
- **Activity** — timestamped worker/tool entry for an agent.
- **Message ledger** — `messages.jsonl`, the local per-agent projection of messages the agent saw or sent. It is not a full workspace history.

### Layering

These modules form a layered flow; each owns one thing. New logic goes in the layer that already owns the relevant state. A PR that needs to touch two layers is a signal to stop and re-check the boundary.

Dependency direction (downstream depends on upstream; never the reverse):

```
cli/, web/                                       ← entry points
  ↓
web routes / CLI commands                          ← parse input and return view/CLI output
  ↓
domain services                                   ← business logic and cross-store orchestration
  ↓
storage/schema/* stores                           ← direct persistence for one table/file family
  ↓
storage primitives                                ← JSON/JSONL/files/locks
```

- **API/web/CLI layers** parse input, call a service, redact/shape output, and stop there. They should not read or write storage directly.
- **Service layers** own business semantics and multi-store operations. If a workflow touches config + inbox + activity, it belongs in a service, not a store or route.
- **Store layers** own one persisted table/file family. Methods should be direct persistence operations such as `find`, `list`, `insertIfAbsent`, `replaceItem`, `takeNextRunnable`, `complete`, `delete`. Stores should not know HTTP, Slack routing, provider execution, or cross-store orchestration.
- **Storage primitives** (`JsonStore`, `JsonFile`, `JsonlAppendLog`, locks) are generic mechanics. Domain code should use typed stores instead of ad hoc filesystem reads/writes.
- **`slack/`** owns speaking Slack — Web API calls, files, reactions, profiles, formatting. Nothing about agent attention or business logic.
- **`feishu/`** owns speaking Feishu - SDK calls, files, reactions, directory lookup, message parsing, formatting, and scope/auth helpers. Nothing about agent attention or business logic.
- **`transports/`** owns platform listener lifecycle. It should start/stop inbound transports and pass normalized work toward `inbox/`.
- **`inbox/`** owns what the agent listens to and what work is queued — chat event normalization, eligibility rules, and wake queue lifecycle orchestration.
- **`runtime/`** owns provider execution — the worker that drains the inbox service, prompt construction, provider event parsing, and same-session follow-up append.
- **`runtime/host.ts`** is the composition root that wires running agents.

Cross-cutting notes:

- **`ActivityService.record`** (in `activities/activity.service.ts`, reached through `activityServiceForAgent` or `defaultActivityRecorder`) is called by every write-side concern that produces audit entries — agent tools, runtime events, reminder ops. This is intentional; the audit log is a single channel.
- **Inbox item types** live in `shared/inbox.ts`; wake queue persistence lives in `storage/schema/wake-queue.store.ts`; inbox business behavior lives in `inbox/` services.
- **Agent-facing platform docs** live in `docs/agent/guide.md` and `docs/agent/reference.md`. They are shared, code-versioned docs the standing prompt points at; do not materialize per-agent copies in agent homes.
- **Docs for people** follow the table in `CONTRIBUTING.md` under Docs. A feature changes a guide only where what a person sees or does changed; exact behavior goes in the reference page.
- Keep the store/service naming boundary explicit. `*.store.ts` is persistence; `*.service.ts` is business orchestration.

### Home memory

Anima bootstraps `MEMORY.md` and `notes/` in the agent home. Provider-native instruction files such as `AGENTS.md` or `CLAUDE.md` are optional user-managed extras; Anima does not create, link, or read them.

### Chat eligibility (current default)

DMs, direct chats, and direct @mentions always wake. Slack channel membership and thread involvement create subscriptions. Human-authored messages wake through unmuted channel or thread subscriptions; bot/app replies wake only through an existing unmuted thread subscription, while top-level bot/app posts require a direct @mention. Broadcast mentions such as `@here`, `@channel`, and `@everyone` do not count. Channel follows last until explicitly muted. An unmuted thread follow lapses after 30 days without a wake or a post, and a later post or direct mention follows it again (`threadFollowLapsed()` in `server/storage/schema/subscription.store.ts`; the `expiresAt`/`remainingMessages` fields are legacy, kept for migration). Subscription writes drop lapsed thread follows and every Slack DM thread record, muted or not, since a DM always wakes directly. Feishu group messages wake according to the Feishu subscription/attention decision. Messages in places the agent is not subscribed to are ignored. Wake decisions live in `server/inbox/`; platform protocol details live in `server/slack/`, `server/feishu/`, and `server/transports/`.

## Architecture & code quality

Keep design and code simple and direct. Bias toward fewer concepts, fewer files, fewer layers.

- **No defensive coding inside the system.** Trust internal callers and framework guarantees. Validate only at boundaries: user input, Slack/Web API responses, file reads, env vars.
- **No speculative backwards-compatibility shims.** Delete dead internal code outright — no `_unused`, no `// removed`, no re-exports kept "just in case", no parallel old/new code paths. For config, state, CLI, or package behavior that has shipped in a stable release, use an explicit migration or clear failure mode instead of silently keeping old and new paths forever.
- **Minimal surface — start narrow, expand on demand.** When you spot a type field, config option, enum variant, function parameter, or code branch with zero writers OR zero readers, delete it; don't keep it "in case someone needs it later". When designing new code, start with the narrowest possible type/API and add fields only when a concrete consumer needs them. Speculative scaffolding rots; adding a field when there's a real reader is cheap.
- **Three duplications before an abstraction.** Two similar blocks is fine; extract on the third, and only within the same module. Don't design for hypothetical future callers.
- **Comments are for WHY, not WHAT.** Skip comments that restate the code. Write one only when the reason is non-obvious: a hidden constraint, a workaround, a surprising invariant.
- **Error handling only where action is possible.** Retry, degrade, or surface a useful message — otherwise let the exception bubble. Don't wrap-and-rethrow with no added information.
- **Service layer does not touch HTTP.** Response construction (`ServerResponse`, `writeHead`, `reply.send`) belongs in routes/CLI entrypoints. Services return data or throw; callers decide how to write to the wire.
- **Conditional properties: assign, don't spread.** `if (x) result.x = x` is clearer than `...(x && { x })`, and avoids type-inference headaches.
- **Test helpers stay out of business code.** If a factory/constructor has one business caller but many test callers, inline it into the business path and keep a test-only version under `server/tests/helpers/`.
- **No planning, analysis, or summary markdown files** unless explicitly asked. Work from conversation context.
- **No half-finished implementations.** If a feature isn't wired all the way through, don't leave a stub that pretends it is.

## Plan-first

Before non-trivial changes, propose the plan in chat (what you'll touch, why, the seams involved) and wait for explicit approval. Then edit. Read-only exploration (grep, read, run tests) doesn't need approval — looking is not acting.

**Exception — spec-driven runs.** When the prompt itself is a written spec (boundary files, invariants, acceptance commands), the spec IS the approved plan: implement it directly, run its acceptance commands, and commit as instructed — do not pause to ask for approval. Stay inside the spec's boundary; if the spec turns out to be wrong or its boundary doesn't hold, stop and report instead of improvising around it. The "Architecture & code quality" section above applies in full: prefer the straightforward implementation, no defensive branches against internal callers, no speculative generality the spec didn't ask for.

## Repo conventions

- **Imports use `.js` suffixes** in TypeScript source (NodeNext ESM): `import { foo } from './bar.js'` even though the source is `bar.ts`.
- Tests live in `server/tests/*.test.ts` and run from `dist/server/tests/*.test.js` via the Node test runner (`node --test`). No Jest or Vitest in `server/`.
- The default `pnpm test` is intentionally the fast gate (`unit + api`) and builds the server and web app; use `pnpm test:runtime` for CLI/provider/service subprocess coverage, and `pnpm test:all` for the full local/CI-style sweep.
- The web package (`web/`) has its own `package.json` and Vite/React/ESLint config; do not mix it with the Node CLI.
- Web UI follows `web/DESIGN.md`. Read it before you add or change a page: text, colours and spacing come from `web/src/index.css`, controls from `web/src/components/ui/`, and `pnpm lint` fails on anything else.
- The `dist/` directory is committed-ignored output; `pnpm build` always rebuilds from scratch.

## Operating constraints (from project memory)

- Service control: never `kill` / `pkill` the agent or web app directly. Always go through `animactl services <op>`. `cli/services-cli.ts` treats a caller with `ANIMA_INBOX_ITEM_ID` or `ANIMA_AGENT_ID` set as a runtime item and **refuses to install, uninstall, stop or restart the agent service of its own environment** — that would kill the item making the request. `--only web` is allowed. Controlling a **different** environment from inside a runtime is allowed when `ANIMA_HOME` points at that other environment while `ANIMA_RUNTIME_HOME` still points at the caller's own environment. The web app also exposes `POST /api/services/restart` (**Restart** on **Settings > Server**) for browser-driven restarts, which a human can use to restart the agent's own environment after the item ends.
- Runtime config and state live under the selected `ANIMA_HOME` directory. Logs go to `$ANIMA_HOME/logs/{agent,web}.log`. Pid files go to `$ANIMA_HOME/run/{agent,web}.pid`.
