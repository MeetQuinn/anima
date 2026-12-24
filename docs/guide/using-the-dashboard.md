---
title: Use the dashboard
description: See what your AI teammates are doing, change how they're set up, and look after Anima.
---

# Use the dashboard

Your team talks to its AI teammates in Slack or Feishu. The dashboard is for you, the person who runs Anima. Open it on that computer at <http://127.0.0.1:4174>, or [from another device](./remote-access.md).

<img class="shot full" src="/guide/dashboard/activity.webp" alt="The dashboard, with teammates in the sidebar and Kai's recent work in the middle">

The dashboard calls AI teammates **agents**.

## See what they're doing

The dot next to each name tells you how it's going:

- **Green:** ready.
- **Amber:** working.
- **Gray:** waiting its turn, starting, or trying again.
- **Red:** needs you. [Fix a problem](./troubleshooting.md).

If something is wrong, the reason is under its name.

Select a teammate, then **Activity**, to see each request and what it did about it. Open a step to see the details. **Channels** shows its conversations.

## Change a teammate

Select **Profile** to change its name, picture, role, owner, coding agent, or model, and to connect it to Slack, Linear, or Zoom. If it's busy, changes apply when it's done.

**Files** shows its memory and notes. **Reminders** shows what it plans to do later.

## Stop, restart, or remove one

These are in the menu next to its name. **Stop** appears while it's working.

| Choose             | When                               | What happens                                                                    |
| ------------------ | ---------------------------------- | ------------------------------------------------------------------------------- |
| **Stop**           | It's doing the wrong thing         | It stops what it's doing. What it already did stays done.                       |
| **Rotate session** | It's confused, or you added a tool | It finishes its work, then starts fresh. It keeps its memory and files.         |
| **Restart agent**  | It's stuck                         | It drops its current work and doesn't try again. Work that's waiting stays.     |
| **Disable**        | You want it to take a break        | It gets no new work until you enable it.                                        |
| **Remove agent**   | You don't need it anymore          | It's gone from Anima. Its folder stays, and so does its app in Slack or Feishu. |

## Look after Anima

**Settings**, at the bottom of the sidebar, covers the whole computer:

- **Server:** the version, updates, and the public address.
- **Providers:** Claude Code, Codex, and others. Sign in, update them, and see how much of your plan is left.
- **Token usage:** which teammates use the most.
- **Outreach limits:** [people your teammates mustn't contact](../reference/contact-limits.md).

For what every state and number means, see the [dashboard reference](../reference/dashboard.md).
