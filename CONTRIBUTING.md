# Contributing

This guide is for people changing Anima itself. User-facing setup and usage live in `README.md` and `docs/`.

## Dev Setup

Start from a source checkout:

```bash
git clone https://github.com/MeetQuinn/anima.git
cd anima
pnpm install
pnpm build
```

Run the local development services with a repo-local Anima home:

```bash
pnpm dev:services:start
pnpm dev:services:status
pnpm dev:services:restart
pnpm dev:services:stop
```

The `dev:services:*` commands run `scripts/ensure-dev-anima-home.mjs` and set `ANIMA_HOME=./.anima-dev`. That keeps development config, state, logs, and pid files inside the clone instead of touching a managed `~/.anima/` install.

The dev dashboard uses the repo-local config and defaults to:

```text
http://127.0.0.1:14174
```

A development rebuild should not change the code a live managed install runs. Use the dev service commands for the repo-local environment and the normal `animactl services` commands only when you mean to operate another selected `ANIMA_HOME`.

Core build and test commands:

```bash
pnpm build           # full server + web production build
pnpm build:server    # server + shared TypeScript build; skips Vite
pnpm typecheck       # alias of type-check: server + web TypeScript
pnpm type-check      # server + web TypeScript
pnpm lint            # web ESLint
pnpm test            # fast default gate: server build + unit/api tests
pnpm test:fast:dist  # fast server tests against an existing dist
pnpm test:runtime    # heavier CLI/provider/service subprocess tests
pnpm test:all        # full build + every compiled server test file
```

The docs site is VitePress:

```bash
pnpm docs:dev
pnpm docs:build
```

`pnpm docs:dev` previews at `http://127.0.0.1:14175/`.

## Project Layout

`server/` contains the runtime, API, CLIs, transports, provider adapters, services, and stores.

`shared/` contains schemas and types used by both server and web.

`web/` contains the Vite + React dashboard package.

`packages/animactl` is the published package shell populated from built output.

For the code-level map, see `docs/architecture/internals.md`.

## Making Changes

Branch from `main`.

Repository development and tests require Node.js 24 or newer; `.nvmrc` pins the
CI major. The published installer and runtime need Node.js 22.13+ or 24+, as
documented in the README. They load `node:sqlite`, which needs a flag before
22.13; Node 23 could not load it before 23.4 and is end-of-life.

Keep PRs to one concern. If a change crosses layers, state why in the PR.

A useful PR description states the boundary touched, the invariants that matter, and the verification commands run.

Minimum local verification for most PRs is:

```bash
pnpm type-check
pnpm lint
pnpm test
```

Run `pnpm test:runtime` when touching provider adapters, agent-facing CLI behavior, `animactl` service process behavior, runtime worker behavior, subprocess launch, restart/drain behavior, or launchd/system service code.

Server tests use Node's test runner over compiled files in `dist/server/tests`. Run `pnpm build:server` before single-file dist test commands.

The test tiers are listed in `scripts/run-tests.mjs`. That runner audits tier membership, so a new `server/tests/*.test.ts` file must be added to exactly one tier or the runner fails.

Provider CLI locks are machine-wide by default, shared by every Anima process for the same user. The runner gives each run its own lock directory through `ANIMA_PROVIDER_CLI_LOCK_DIR`, so a test run never waits on, or blocks, a live service on the same machine. Set that variable yourself when running a single dist test file on a machine that also runs Anima.

## Style Expectations

TypeScript is strict, NodeNext ESM. Source imports use `.js` suffixes even when the file on disk is `.ts`.

Do not add runtime dependencies without discussion. This project prefers small direct code over another library when the behavior is narrow.

Prefer flat, direct code over indirection. Wrapper layers that only forward arguments are usually rejected.

Validate at boundaries: user input, platform/API responses, file reads, and environment variables. Internal callers should not be wrapped in defensive checks without a concrete failure mode to handle.

Keep stores and services separate. `server/storage/schema/*.store.ts` owns direct persistence for one file family. Business orchestration belongs in service modules.

Tests should not use fixed sleeps for asynchronous effects. Use `waitFor` from `server/tests/helpers/harness.ts`; if a deliberate delay is necessary, add a short comment explaining the timing being simulated.

## Docs

Docs are VitePress under `docs/`. The public sidebar and nav are in `docs/.vitepress/config.ts`.

| Where                                                                                                           | Who reads it                             | What goes there                                         |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------- |
| `docs/guide/`, `docs/use-cases/`, `docs/security-and-data.md`                                                   | People who use or run Anima              | What they want to do, what they see, and what to select |
| `docs/reference/`, `docs/configuration.md`, `docs/deployment.md`, `docs/service-runbook.md`, `docs/concepts.md` | People who need the exact rule           | States, limits, edge cases, settings, and commands      |
| `docs/agent/`                                                                                                   | Agents                                   | How agents use the `anima` commands                     |
| `docs/architecture/`                                                                                            | People who want to know how it's built   | The ideas behind the product                            |
| `docs/architecture/internals.md`, `docs/runtime-providers.md`, `docs/activity-events.md`                        | Contributors. On GitHub, not on the site | Code paths, provider protocols, and event contracts     |

Keep the guides short. When you add a feature:

- Change a guide only if what a person sees or does changed. Say what to do and what they'll see.
- Put the exact behavior, such as timeouts, retries, and edge cases, in the reference page.
- Write **AI teammate** for people. The dashboard and technical pages say **agent**.
- Add new pages to the sidebar. When you move or remove a page, leave a forwarding page in `docs/public/`, so that old links work.

Run `pnpm docs:build` and `pnpm check:docs-voice` before you send docs changes.

## License

Contributions are licensed under Apache-2.0.
