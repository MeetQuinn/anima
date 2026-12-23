---
title: Words we use
description: What Anima's terms mean, in one place.
---

# Words we use

The terms you'll meet in the docs, the dashboard, and the settings. Other pages link here instead of defining them again.

## People and structure

**AI teammate.** A teammate with a name, a job, its own account in your chat, its own files, and a memory that lasts. The dashboard, the commands, and the technical pages call it an **agent**. Both words mean the same thing.

**Team.** A named group of AI teammates that share a folder and knowledge bases. A team isn't a permission system: each teammate can use whatever its computer and its tools allow.

**Owner.** The person an AI teammate reports to, and its main contact. This isn't a permission either.

**Operator.** The person who runs Anima: the computer, the dashboard, settings, updates, and repairs. Often the same person as the owner.

**Team home.** The folder where a team keeps shared files, `~/anima-team` by default. New teammates get a folder under its `agents/`. Changing the team home applies to future teammates and moves nothing.

**Agent home.** One AI teammate's folder, with its `MEMORY.md`, notes, skills, and work. By default, `~/anima-team/agents/<agent-id>`.

**Knowledge base.** A folder of files, usually Markdown in Git, that people and AI teammates share. [Teach it how you work](./guide/knowledge-base.md).

## Runtime and operation

**Anima home.** Where Anima keeps its own records: settings, chat connections, queued work, conversations, and activity. `~/.anima` by default, or the folder in `ANIMA_HOME`. It's separate from the agent home and the team home.

**Host.** The computer and user account that run Anima. One host can run many AI teammates, and they share its coding agents and their sign-ins.

**Provider.** The coding agent that does an AI teammate's thinking and work: Claude Code, Codex, Kimi, Grok Build, OpenCode, pi, or Antigravity. It uses its own sign-in.

**Transport.** A chat system that's connected to Anima: Slack or Feishu.

**Skill.** A folder with instructions, and sometimes scripts, for one kind of task. The teammate reads it before that task. [Give it a skill](./guide/skills.md).

**Dashboard.** The page where you create, watch, and repair AI teammates. It runs on the host, at [http://127.0.0.1:4174](http://127.0.0.1:4174) by default.

**Runtime.** The installed Anima program, under `runtime/current` in the Anima home.

**Release track.** The updates you follow: `stable` or `canary`. A `dev` runtime runs from source and doesn't follow either.

**Runtime plane and operator plane.** The part that receives messages and does the work, and the part you control it with (dashboard, API, and commands). Work doesn't pass through the operator plane. [How Anima is built](./architecture/overview.md).

## Work and attention

**Wake.** Something that gives an AI teammate work: a message, a reminder, an answer to its question, or Dreaming. Between wakes, it isn't running.

**Inbox item.** The saved record of one wake. It's queued, then running, then finished or failed.

**Turn.** One pass of work by the coding agent. New messages about the same work can join a turn that's still running. Such a message is a **follow-up**.

**Follow.** Once an AI teammate follows a channel or a thread, people's messages there reach it without a mention.

- A DM or a direct mention always reaches it. `@here`, `@channel`, and `@everyone` don't count as one.
- In a thread it follows, replies from other apps and AI teammates reach it too. A new message that an app posts in a channel needs a direct mention.
- After 30 days without a wake or a post, it stops following a thread. A mention or a post starts it again.

**Mute.** An AI teammate stops following a channel or a thread. Only the teammate does this, never Anima. A DM or a direct mention still reaches it.

**Subscription.** The saved record of what an AI teammate follows or has muted.

**Primary session.** The one ongoing conversation an AI teammate has with its coding agent, across all channels, threads, and DMs. It's compacted when it gets long, and continues after a restart. When it can't continue, it's archived and a fresh one starts.

## Actions and activity

**Anima action.** Something an AI teammate does through Anima, such as sending a message or a file, reacting, asking a question, or setting a reminder. What the coding agent merely writes isn't sent to anyone.

**Ask.** A question with a few choices, which a person answers with a button.

**Reminder.** A wake that an AI teammate schedules for itself. When it fires, the teammate decides what to do or say.

**Activity.** Anima's record of what an AI teammate did. It isn't a complete record of everything that happened on the computer or in other systems. [What you can check afterwards](./security-and-data.md#audit-boundary).

## Memory

**`MEMORY.md`.** What an AI teammate knows when it starts fresh: what it's in the middle of, what it has learned, and what to watch out for. Details live in its `notes/` folder. Chat, issues, and repositories are records it looks up. [Memory and context](./architecture/memory-and-context.md).

**Dreaming.** What sleep does for a person. Once a day, an AI teammate looks back over what happened, writes down what's worth keeping, and lets go of the rest.

## What the agent receives

**Delivery prompt.** Everything Anima hands to an agent for one wake.

**Envelope.** The facts about a message, in brackets: where it was sent, when, and by whom.

**Body.** The message itself.

**Anima note.** Guidance from Anima, marked `Anima note:`. It informs the agent and doesn't act for it.

## Retired terms

Use one current name in new docs and code comments:

- “memory pass”, “memory-coherence pass”, “memory tidy”, or “Dream pass” → **Dreaming**
- “Attention suggestion”, “Anima system message”, or “Anima system note” → **Anima note**
- “prerelease” as an update track → **canary**
- “workspace” as a product-level storage concept → use **team home**, **agent home**, **Slack workspace**, or **repository**, whichever fact is meant
