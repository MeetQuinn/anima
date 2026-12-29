---
title: Dashboard reference
description: What every state, label, and number in the Anima dashboard means.
---

# Dashboard reference

The exact meaning of what you see in the [dashboard](../guide/using-the-dashboard.md). The dashboard calls an AI teammate an **agent**.

## State in the sidebar

A healthy agent shows only a dot. When something is off, the reason is under its name: red if it needs you, gray if it sorts itself out or isn't set up yet. Point at it for more.

| What you see                                                                               | Meaning                                                                          |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Green dot                                                                                  | Healthy and idle                                                                 |
| Amber dot, pulsing                                                                         | Working                                                                          |
| Amber ring                                                                                 | Its main work ended, and something it started is still running in the background |
| Red dot                                                                                    | Needs attention, even if it's also working                                       |
| Gray dot                                                                                   | Queued, starting, trying again, or unknown                                       |
| **Off**                                                                                    | Disabled                                                                         |
| **Not connected**                                                                          | Enabled, but not connected to Slack, Feishu, Linear, or Zoom                     |
| **Limit reached, back 14:30**                                                              | It hit its provider's usage limit, and carries on by itself at that time         |
| **Needs to sign in again**                                                                 | Its provider doesn't accept the sign-in or credentials on this computer          |
| **Stopped, needs a restart**                                                               | Its provider stopped, or its work stalled                                        |
| **Slack reconnecting**                                                                     | Slack is disconnected, and Anima is trying again                                 |
| **Slack disconnected**                                                                     | It's been five minutes, or Anima stopped trying                                  |
| **Slack status unavailable**                                                               | The status is more than 30 seconds old                                           |
| **Linear access revoked**, **Linear credentials invalid**, **Linear not receiving events** | [Fix a Linear connection](../guide/connect-linear.md#if-something-s-not-right)   |

An agent can keep working while Slack is disconnected. Messages missed in that time aren't recovered. If more than one thing is wrong, the most serious one shows.

## Activity

**Activity** puts the message that woke an agent together with the work that followed. Expand a group for tool calls, files, messages, and errors.

- **Working · Background (3)** means that three background tasks are running next to the main work. **Background (3)** means that only those are left.
- **1 delayed** means that a request waits for a provider's limit to reset. For a Slack message, **Retry now** starts it again right away, for example after you've switched accounts.
- **Not sent** means that a request to Linear is known not to have gone out.

A finished request to Linear doesn't prove that something changed. **Details** shows what Linear answered.

Activity is Anima's own record. It isn't a complete log of the computer. [What you can check afterwards](../security-and-data.md#audit-boundary).

### Background work

For Claude Code and Codex, select the background label to see the tasks: their type, description, state, start, and steps. The list is read-only and shows at most 32. The count covers all of them. Other providers only report a count.

## Channels

**Channels** lists the conversations Anima knows for an agent, newest first, and doesn't change anything in Slack or Feishu. Slack or Feishu has the full history.

Zoom calls appear here with their transcript. For Linear, there's a row for each session, with the issue, the title, and a state:

| State              | Meaning                                     |
| ------------------ | ------------------------------------------- |
| **Active**         | Waiting, running, or recently updated       |
| **Awaiting input** | The agent asked a question                  |
| **Complete**       | It gave a result                            |
| **Error**          | It failed, or Anima posted a failure notice |
| **Stopped**        | Someone stopped it                          |
| **Stale**          | Nothing recorded for 30 minutes             |

The state comes from Anima's record, so it can differ from Linear when something was posted outside Anima. Messages that Anima itself posts appear under **Anima**.

## Profile

| Section          | What's in it                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------ |
| Top              | Picture, name, role, when it was created, last activity, archived sessions                                   |
| **Setup**        | **Home** (its folder), **Team**, **Runtime** (provider, model, reasoning, launch environment), and **Owner** |
| **Connections**  | Slack or Feishu, Zoom, and Linear                                                                            |
| **This session** | When the session started, how full its context is, and when it was compacted, if the provider reports it     |
| **Token usage**  | 52 weeks of usage                                                                                            |
| **Skills**       | The skills Anima found for this agent and provider, and where they come from                                 |

An owner is a contact, not a permission. If a saved team no longer exists, you can choose another under **Team**. Changing the provider starts a fresh session. Changes made while an agent is busy apply when it's done.

## Token usage

Days use your browser's time zone, and all agents share one color scale. Counts are what the provider reports for work the agent started, including retries, failed work, and subagents where the provider reports them. Reasoning is part of output and isn't added twice. A run is counted when it ends.

A run without a report shows as unknown, not zero. Days before Anima began counting are marked and aren't estimated. These are tokens processed. They aren't your plan's limit, or a bill.

## Files and knowledge bases

You read the same files your agents read. A Markdown file is a document, listed by its title. **View source** in its menu shows the file as written, with links to lines such as `#L24`. The dashboard doesn't edit or keep versions.

A folder's `README.md` is the page the folder opens. In an agent's **Files**, `MEMORY.md` comes first. When you return in the same tab, the last document you read opens.

What is in a folder decides its order, and there is nothing to set:

- When most of its documents have a date in their name, they are listed by date, newest first. Otherwise they are listed by title.
- Agents' own folders come after the other documents.
- Files that aren't documents, hidden folders, and scratch folders such as `tmp` are at the end, under **other files**.

**Recently updated** lists the documents changed in the last two weeks. In a knowledge base it leaves out what agents keep in their own folders. Search finds a document by its title or its file name, and any other file by its name. A path works too, as an agent would write it: `~/kb/plans/launch/README.md`, or only a part of it.

The menu can copy a path or open the original file. In a knowledge base it can also download the file. Removing a knowledge base only takes it off the list.

## Reminders

**Active** shows when each reminder fires, whether it repeats, and its instructions. **Past** shows the last 12, or everything with **Show all**. A past reminder links to its conversation and activity where Anima knows them.

## Actions

| Action               | Exactly what happens                                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Stop**             | Interrupts the current work.                                                                                                                                                                |
| **Disable**          | Blocks new work. Not available while the agent is working.                                                                                                                                  |
| **Rotate session**   | Current work finishes, the session is archived, and new work starts in a fresh one. A provider error from the old session clears. Sign-in, quota, and rate-limit problems stay.             |
| **Restart agent**    | Force-stops the agent. Current work is dropped and not tried again. Queued work, memory, notes, and settings stay. It doesn't fix sign-in or quota problems, so it isn't offered for those. |
| **Copy diagnostics** | Copies the agent's states and counts, and up to 20 records of stalled work with IDs and process checks. It leaves out message text, credentials, and Linear request text.                   |
| **Remove agent**     | Removes it from Anima. Its folder, and its app in Slack, Feishu, or Linear, stay.                                                                                                           |

## Teams

The team at the top of the sidebar decides which agents and knowledge bases you see, and where new ones go. Renaming a team, or changing its folder, doesn't move anything that already exists.

## Settings

| Page                | What's there                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Server**          | Health, uptime, version, updates, restart, the Anima home folder, the public address, and the API keys                   |
| **Providers**       | Each provider's plan and limits. Select one for its version, sign-in, and the agents that use it. [More](./providers.md) |
| **Token usage**     | The same 52 weeks, for all agents together, and each agent's share                                                       |
| **Outreach limits** | [The do-not-contact list](./contact-limits.md), for all workspaces                                                       |
