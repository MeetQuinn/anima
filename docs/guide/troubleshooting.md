---
title: Fix a problem
description: Start from what you see, find the cause in the dashboard, and get your AI teammate working again.
---

# Fix a problem

Start with what you see. Most problems show up in the dashboard: open your teammate and select **Activity**.

## It doesn't answer

Look for your message in **Activity**.

**Your message isn't there.** It never reached Anima.

- In a channel, make sure your teammate is a member. Type `/invite @Kai`, then mention it.
- In the dashboard, look for **Off**, **Not connected**, or a [lost connection](#slack-or-linear-is-disconnected) next to its name.
- Check that the computer is awake and online.

**Your message is there, with an error.** The dashboard says what's wrong:

| What it says                                          | What to do                                                                                                        |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| It can't authenticate with its provider               | [Sign in to Claude Code or Codex again](./providers.md#if-something-s-not-right).                                 |
| Its provider quota is used up                         | You've reached your plan's limit. Wait for it to reset, or change your plan.                                      |
| Its provider is rate-limiting it                      | Wait. It tries again by itself. If you've switched accounts in the meantime, select **Retry now**.                |
| Its current work has stalled, or its provider stopped | Choose **Restart agent** from its menu. It drops what it was doing and doesn't try again, so ask for it again.    |
| It hit a provider error                               | Send your message again. If it keeps happening, choose **Rotate session** for a fresh start. It keeps its memory. |

**It's still working.** Long jobs take time. Open the last step to see what it's doing. To stop it, select **Stop**.

**It finished without answering.** Ask it directly. It may have decided that your message wasn't for it.

## Slack or Linear is disconnected

- **Slack reconnecting.** Wait. It usually comes back by itself.
- **Slack disconnected.** Anima has been trying for more than five minutes. Check the computer's internet connection first. If the message mentions `invalid_auth` or a revoked token, open **Profile**, select **Manage** next to Slack, then **Slack app settings**, and check that the app is still installed in your workspace.
- **A Linear warning.** [Fix a Linear connection](./connect-linear.md#if-something-s-not-right).

Messages sent while Slack was disconnected may not reach your teammate. Mention it again.

## The dashboard doesn't open

1. Check that you're on the computer that runs Anima, and open <http://127.0.0.1:4174>.
2. See what's running:

   ```bash
   npx -y @meetquinn/animactl@latest status
   ```

3. If something has stopped, start it:

   ```bash
   npx -y @meetquinn/animactl@latest start
   ```

If your teammate still answers and only the dashboard is gone, restart just that part. Work goes on, but a teammate in a Zoom call leaves it. Invite it again afterwards.

```bash
npx -y @meetquinn/animactl@latest restart --only web
```

Still nothing? The [service recovery reference](../service-runbook.md) shows where the logs are.

## It's gone after the computer restarts

Anima doesn't start by itself until you install it as a service:

```bash
npx -y @meetquinn/animactl@latest install-services
```

On a Linux computer without a screen, also run `loginctl enable-linger "$USER"`.

## It got something wrong

- **It made a mistake.** Say so in the same thread, and what you expected. To stop it from happening again, ask it to remember.
- **It forgot something.** Tell it again and ask it to remember. Things said in passing can fade. What it writes down doesn't. [How remembering works](./knowledge-base.md#tell-it-as-you-go).
- **It keeps going in circles.** Choose **Rotate session** from its menu. It starts fresh and keeps its memory.

## An update didn't work

Open **Settings > Server** to see what went wrong.

- **"Update failed. Still on"** and a version: Anima is still running that version, and your teammates keep working. Select **Try again**.
- **"Update failed and rollback didn't finish":** Anima may not be running properly. [Install a version from a terminal](./updating-anima.md#update-from-a-terminal), either the latest or the one you had, then check that both services run with `npx -y @meetquinn/animactl@latest status`.
- **The dashboard doesn't open:** do the same from a terminal.

## Ask for help

Choose **Copy diagnostics** from your teammate's menu, and paste it into a [new issue on GitHub](https://github.com/MeetQuinn/anima/issues). It contains states and counts, not your messages or keys. Look it over first, since issues are public.
