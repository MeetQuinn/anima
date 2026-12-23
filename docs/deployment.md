---
title: Commands and services
description: Install, start, restart, and keep Anima running with animactl, and what each command does to running work.
---

# Commands and services

Every command that runs Anima on your computer. To update, use [the dashboard](./guide/updating-anima.md). When something is broken, start with [Fix a problem](./guide/troubleshooting.md) or [Recover the services](./service-runbook.md).

Put a command after `npx -y @meetquinn/animactl@latest`, for example:

```bash
npx -y @meetquinn/animactl@latest status
```

| Command              | What it does                                                                          |
| -------------------- | ------------------------------------------------------------------------------------- |
| `start`              | Installs Anima if needed, starts it, and opens the dashboard                          |
| `status`             | Shows the version, whether each service runs, and where the logs are                  |
| `dashboard`          | Opens the dashboard                                                                   |
| `restart`            | Restarts both services, and lets current work reach a safe point first                |
| `stop`               | Stops both services now, without waiting for work                                     |
| `install-services`   | Starts Anima at login                                                                 |
| `uninstall-services` | Undoes that, and keeps your data                                                      |
| `release-track`      | Shows or sets [the updates you follow](./configuration.md#release-track-releasetrack) |
| `dashboard-auth`     | Sets [the dashboard password](./configuration.md#dashboard-password-dashboardauth)    |

All of them use the Anima home in `ANIMA_HOME`, or `~/.anima`. If yours is somewhere else, put `ANIMA_HOME=/absolute/path` before each command.

## Install and start

```bash
curl -fsSL https://anima.meetquinn.ai/install.sh | sh
```

The installer checks Node and npm, then runs `start` with the current stable version. On a computer without a screen, use `start --no-browser`.

Anima runs two services: **agent** receives messages and does the work, and **web** serves the dashboard and its API.

## Keep three folders apart

| Folder                              | What's in it                                       | Can you delete it?     |
| ----------------------------------- | -------------------------------------------------- | ---------------------- |
| `~/.anima/runtime/current/`         | The installed Anima program                        | Yes. Install it again. |
| `~/.anima/` (the Anima home)        | Settings, chat connections, queues, activity, logs | No                     |
| `~/anima-team/` (your team's files) | Knowledge bases, memory, notes, skills, work       | No                     |

Don't keep files of your own under `runtime/current`. [Back up](./guide/backup-and-restore.md) the other two.

## Start at login

```bash
npx -y @meetquinn/animactl@latest install-services
```

This uses launchd on a Mac and systemd user services on Linux. On a Linux server that should start before anyone logs in, also run `loginctl enable-linger "$USER"`.

- The service has its own `PATH`, because it doesn't read your shell's profile. [Where it looks for coding agents](./reference/providers.md#how-anima-finds-them).
- It runs the Node you installed it with. For Homebrew, that's the link that survives an upgrade, such as `/opt/homebrew/opt/node/bin/node`. If that Node is gone, the next `restart`, or a `start` of a stopped service, repairs the service with the Node that runs the command.
- A start or restart fails if a service doesn't stay up for two seconds. An update then tries to go back to the previous version.

Without this, Anima keeps running in the background after `start`, but it doesn't come back by itself after the computer restarts.

## Inspect status and open the dashboard

`status` shows the installed version, both services, the dashboard's address, and the logs. `dashboard` opens that address.

On the same computer, the address is `http://127.0.0.1:4174`. By default, other devices on your network can open the dashboard too, without a password. To limit that, see [Open it from another device](./guide/remote-access.md).

## Restart

```bash
npx -y @meetquinn/animactl@latest restart
```

1. Anima asks each working teammate to pause at a safe point.
2. That work goes back in the queue, and both services restart.
3. The work continues. Queued work was never touched.

If a teammate doesn't pause in time, Anima restarts anyway and picks the work up afterwards. Something that already happened, such as a command or a push, can't be undone and may happen again.

Background work that a coding agent left running is stopped. Anima lists the teammates it affects, and tells each of them afterwards so that they can check.

- `--only web` restarts just the dashboard. Teammates keep working, but leave any Zoom call they're in.
- `--drain-timeout-ms <ms>` sets how long to wait for teammates to pause.
- `--force` doesn't wait. Use it only when a normal restart doesn't work.

An AI teammate can't stop or restart the service it runs in. Run these commands in your own terminal.

## Select a release target

The version after `@` is the one you get:

```bash
npx -y @meetquinn/animactl@latest restart     # stable
npx -y @meetquinn/animactl@canary restart     # canary
npx -y @meetquinn/animactl@<version> restart  # one exact version
```

Anima never updates itself without you. The dashboard checks [the release track](./configuration.md#release-track-releasetrack) and offers **Update**.

## Check that it worked

1. `status` shows both services running.
2. **Settings > Server** shows the right home folder and version, and a new start time.
3. A teammate answers a message.
