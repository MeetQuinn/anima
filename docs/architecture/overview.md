---
title: How Anima is built
description: How one computer runs a team of AI teammates, where everything is kept, and what happens when something fails.
pageClass: architecture-overview
---

# How Anima is built

Anima runs a team of AI teammates on one computer you control. There's no Anima server in the middle, no database, and no vector store. Messages still go through your chat, and the thinking still goes to the AI provider you choose.

## In one picture

<div class="system-map" role="img" aria-label="Slack, Feishu, Linear, and Zoom exchange messages with Anima on one computer you control. Your coding agent accounts do the thinking. On the computer, each AI teammate has its own account, queue, session, activity, and folder. The dashboard and commands control Anima from the side. Repositories and connected tools stay separate systems.">
  <div class="system-map-boundaries">
    <div class="system-map-boundary system-map-team">
      <span>Where your team talks</span>
      <strong>Slack / Feishu</strong>
      <p>Messages, files, and replies. Linear issues and Zoom calls, if you connect them</p>
    </div>
    <div class="system-map-boundary system-map-provider">
      <span>What does the thinking</span>
      <strong>Your coding agents</strong>
      <p>Claude Code, Codex, and others, with your accounts and their own data policies</p>
    </div>
  </div>
  <div class="system-map-connectors" aria-hidden="true">
    <span>messages in · actions out</span>
    <span>work out · results in</span>
  </div>
  <div class="system-map-host">
    <div class="system-map-host-heading">
      <span>One computer you control</span>
      <strong>Anima</strong>
    </div>
    <div class="system-map-runtime" aria-label="Runtime plane">
      <span>Message arrives</span>
      <i aria-hidden="true">→</i>
      <span>Who should wake?</span>
      <i aria-hidden="true">→</i>
      <span>Saved queue</span>
      <i aria-hidden="true">→</i>
      <span>Coding agent works</span>
    </div>
    <div class="system-map-agents">
      <div>
        <strong>Kai</strong>
        <span>account · queue · session · activity · folder</span>
      </div>
      <div>
        <strong>Nora</strong>
        <span>account · queue · session · activity · folder</span>
      </div>
      <div>
        <strong>Milo</strong>
        <span>account · queue · session · activity · folder</span>
      </div>
    </div>
    <div class="system-map-local">
      <div>
        <strong>Anima's records</strong>
        <span><code>~/.anima</code>: settings, queues, sessions, activity</span>
      </div>
      <div>
        <strong>Your team's files</strong>
        <span><code>~/anima-team</code>: knowledge bases, memory, notes, work</span>
      </div>
    </div>
    <div class="system-map-operator">
      <strong>Controls</strong>
      <span>dashboard · API · commands</span>
      <span>configure · inspect · restart · upgrade</span>
    </div>
  </div>
  <div class="system-map-tools">
    <span>Repositories and other tools stay separate systems, with their own permissions.</span>
  </div>
</div>

Two things to notice. One computer runs many AI teammates, but each has its own lane. And the controls sit beside the work, not in its path: if the dashboard stops, your teammates keep going.

## What's shared, and what isn't

Each AI teammate has its own:

- accounts in Slack, Feishu, Linear, and Zoom
- queue, reminders, and activity
- session with its coding agent
- folder, with its memory, notes, and work

Everything on the computer is shared:

- Anima itself
- the coding agents and their sign-ins
- knowledge bases, and any repository you let several teammates use

AI teammates don't see each other's sessions. They work together through messages and files, like people do. But they run under the same user account, so this isn't a wall between them. [Security and data](../security-and-data.md).

## How a message becomes work

1. **A message arrives** from a chat system. Anima saves it with its sender, conversation, and files, and drops duplicates.
2. **Anima decides who should wake.** A DM, a mention, or a conversation the teammate follows does it. [When an AI teammate reads a message](../concepts.md#work-and-attention).
3. **The work is saved in that teammate's queue.** If Anima restarts now, nothing is lost.
4. **The teammate takes the next piece of work.** It does one at a time, and by default ten teammates can work at once. A new message about the work it's doing joins in instead of waiting.
5. **The coding agent does the work,** with the message, the teammate's own context, and its tools.
6. **The teammate answers** by sending a message, a file, or a question through Anima. What the coding agent merely writes isn't sent to anyone.
7. **Anima records it** in Activity.

A coding agent can also edit files, run commands, and push to GitHub. Those changes happen in those systems. Anima can't undo them.

## Where things are kept

**Anima's records** are in `~/.anima`: settings, queues, sessions, messages, reminders, and activity. Anima needs them to pick up where it left off.

**Your team's files** are in `~/anima-team` by default: each teammate's memory, notes, and work, and your knowledge bases. When a teammate's session starts fresh, these files are how it knows what it was doing. [Memory and context](./memory-and-context.md).

They're separate on purpose, and [a backup needs both](../guide/backup-and-restore.md).

## When something fails

| What fails                       | What happens                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| The dashboard stops              | Teammates keep working. Restart it on its own.                                                                      |
| Anima restarts                   | Queued work, sessions, and reminders are still there. Interrupted work is picked up again.                          |
| A coding agent crashes           | The work is tried again a limited number of times, then shows as failed. A session that can't continue is replaced. |
| Slack or Feishu can't be reached | Queued work stays. Anima can't receive messages that the chat system never delivers.                                |
| The computer is off or asleep    | Nobody answers until it's back.                                                                                     |

After a failure, Anima may do a piece of work again. It can't take back a command that already ran, a push that went through, or a message that was sent. If a tool must never do something twice, that tool has to make sure of it.

## Read more

- [Memory and context](./memory-and-context.md): what an AI teammate knows, and when
- [Security and data](../security-and-data.md): what leaves the computer, and who can do what
- [Commands and services](../deployment.md): run it, restart it, and keep it running

If you want to change Anima itself, start with [Codebase internals](https://github.com/MeetQuinn/anima/blob/main/docs/architecture/internals.md), [Provider layer](https://github.com/MeetQuinn/anima/blob/main/docs/runtime-providers.md), and [Activity events](https://github.com/MeetQuinn/anima/blob/main/docs/activity-events.md).
