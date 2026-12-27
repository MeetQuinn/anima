---
title: Recover the services
description: Find and fix a problem with Anima's two services when the dashboard doesn't open or a restart didn't work.
---

# Recover the services

For when the dashboard doesn't open, or a restart didn't work. If one AI teammate doesn't answer, start with [Fix a problem](./guide/troubleshooting.md).

If your Anima home isn't `~/.anima`, set it first, in the same terminal:

```bash
export ANIMA_HOME=/absolute/path/to/anima-home
```

## Look before you restart

```bash
npx -y @meetquinn/animactl@latest status
```

This shows the version, both services (**agent** and **web**), and the logs. Save it: a restart hides what was wrong. Then read the end of the log for the service that has the problem.

| Log                          | What's in it                                |
| ---------------------------- | ------------------------------------------- |
| `$ANIMA_HOME/logs/agent.log` | Chat connections, queues, and coding agents |
| `$ANIMA_HOME/logs/web.log`   | The dashboard and its API                   |

Logs can contain messages, paths, and other private details. Share only the lines that matter, and read them first.

## Do the smallest thing that fixes it

| What you see                                     | What to do                                                                                         |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| The dashboard doesn't open, but teammates answer | `restart --only web`                                                                               |
| The dashboard works, but one teammate is stuck   | **Restart agent** in that teammate's menu                                                          |
| Both services have a problem                     | `restart`                                                                                          |
| Sign-in, billing, or a usage limit               | Fix it [in the coding agent](./guide/providers.md). A restart won't help.                          |
| The wrong home folder or version                 | Set `ANIMA_HOME` and choose [the version](./deployment.md#select-a-release-target), then `restart` |

[What a restart does to running work](./deployment.md#restart).

### If a normal restart doesn't work

```bash
npx -y @meetquinn/animactl@latest restart --force
```

This doesn't wait for anyone. Work is cut off where it is and tried again afterwards, so something that already happened may happen twice.

## Stop everything for a backup or a repair

Wait until your teammates are idle, because `stop` doesn't. Work it cuts off continues after `start`:

```bash
npx -y @meetquinn/animactl@latest stop
npx -y @meetquinn/animactl@latest start --no-browser
```

## Install the services again

Do this when the services disappeared, or still point at an old path:

```bash
npx -y @meetquinn/animactl@latest uninstall-services
npx -y @meetquinn/animactl@latest install-services
```

Your data, sign-ins, and chat apps stay as they are.

## Look at the operating system

If you installed the services, launchd or systemd starts them. Look there, but make changes with `animactl`.

```bash
launchctl print gui/"$(id -u)" | grep -i anima     # Mac
systemctl --user status | grep -i anima            # Linux
```

Without installed services, the process IDs are in `$ANIMA_HOME/run/agent.pid` and `$ANIMA_HOME/run/web.pid`. A file there doesn't prove that the process is alive.

## How logs rotate

At 20 MB, a log is copied to `.1`, and Anima keeps five old copies. A running service checks every ten minutes. `start`, `restart`, and updates also check before they start a stopped service. If rotation fails, Anima prints a warning and keeps the old log.

If you start a service yourself, open the log for appending (`>>`). With a plain `>`, rotation turns itself off after one warning.

## Check that it's fixed

1. `status` shows both services running, with the version you expect.
2. **Settings > Server** shows the right home folder and a new start time.
3. The log no longer repeats the problem.
4. Queued work moves again, and a teammate answers a message.
