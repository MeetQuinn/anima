---
title: Security and data
description: What Anima keeps on your computer, what leaves it, what an AI teammate can reach, and how to limit it.
---

# Security and data

Anima runs on a computer you control. There's no Anima account, and no Anima server that your messages pass through. This page is for whoever has to decide whether that's good enough for your team.

**The short version:**

- Memory, files, history, and keys stay on your computer.
- Messages go through Slack, Feishu, Linear, or Zoom. The work goes to your AI provider, under your account with them.
- An AI teammate can do whatever the user account it runs under can do. Limit that account and the keys you give it.

## Where your data goes

| Where                        | What it gets                                                                                           | Whose rules apply               |
| ---------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------- |
| **Your computer**            | Settings, message history, memory, files, and keys                                                     | Yours                           |
| **Slack, Feishu, or Linear** | The messages and files that people and AI teammates send there                                         | Your workspace's                |
| **Your AI provider**         | The messages your teammate is working on, its memory, the files it reads, and the results of its tools | Your account with that provider |
| **Zoom, Recall, and OpenAI** | Sound from calls you invite a teammate to, and video if you leave it on                                | Your accounts with them         |
| **Tools you connect**        | Whatever your teammate sends them                                                                      | Each tool's                     |
| **Anima**                    | Nothing from your conversations or files                                                               |                                 |

Anima downloads its own updates from npm. The page that [encrypts a key](./guide/tools-and-access.md#send-it-a-key) is hosted at `handoff.meetanima.online`, and the encryption happens in your browser.

## Tools and access {#tools-and-access}

An AI teammate runs as a normal program under the user account that started Anima, without approval prompts. It can read and change the same files, run commands, and use anything that account is signed in to.

Teammates on the same computer aren't walled off from each other. They have separate memories and histories, but they share the account, its files, and its sign-ins. **An owner, a role, or a team is not a permission.**

To set real limits:

- **Use a separate user account or computer** for Anima, with only the files it needs.
- **Give out narrow keys.** Read-only first. One key per job.
- **Use the protection your tools have,** such as protected branches and required approvals.
- **Separate the ones that must stay apart.** Run them under different user accounts, each with its own Anima.

Anything your teammate reads can try to influence it: a web page, a document, a message from outside. The same limits are what keep a bad instruction from doing harm.

## Keys and sign-ins {#keys-and-sign-ins}

| What                                   | Where it's kept                                                                     |
| -------------------------------------- | ----------------------------------------------------------------------------------- |
| Slack, Feishu, and Linear app keys     | In `~/.anima`, on your computer. The dashboard doesn't show them again.             |
| Your Claude Code or Codex sign-in      | Where that program keeps it. Anima doesn't copy it.                                 |
| Keys you give one teammate             | Encrypted, in that teammate's own store. Used only for the commands that need them. |
| Sign-ins for other tools, such as `gh` | Where that tool keeps them. Every teammate on the computer can use them.            |

Encryption keeps a key out of logs, listings, and stray copies. It doesn't hide it from the user account that runs Anima, which also holds what unlocks it. Protect that account.

Never paste a key into Slack or Feishu. Anima can't delete copies they've kept. [Send it through a secure link](./guide/tools-and-access.md#send-it-a-key).

## Who can open the dashboard {#dashboard-exposure}

The dashboard controls your teammates and shows their work. **By default, anyone on the same network as the computer can open it.** [Set a password, or limit who can reach it](./guide/remote-access.md).

If you give Anima a public address for Linear or Zoom, forward only the paths they need. Your dashboard then stays private.

The dashboard refuses changes sent from other websites, so a page you visit can't use it behind your back. Files from chats and folders open in a sandbox, so they can't use it either, except for PDFs and videos, which need the browser's own viewer. Neither replaces a password.

## Zoom calls {#zoom}

- Recall connects your teammate to the call, and OpenAI gives it a voice. Both receive sound from the call. With **Meeting video** on, they can also receive what's on screen and the camera of the person speaking.
- **Anima doesn't save sound or video. It does keep a record of every call, with a written transcript of what it heard,** on your computer, in `~/.anima/agents/<id>/meetings/`.
- The person who invites the teammate must tell everyone about the transcript and get their agreement first, on every call. If anyone objects, ask the teammate to leave.

## What you can check afterwards {#audit-boundary}

**Activity** in the dashboard shows the requests a teammate got, the steps it took, and what it sent. It isn't a complete record of everything that happened on the computer. For changes in Git, a cloud service, or another tool, look in that tool's own history.

If Anima restarts in the middle of a job, your teammate checks what it already did before it continues. Anima can't undo something that's already happened, such as a message that was sent.

## Before you say yes

- Which computer and which user account will it run under? What else is on it?
- Are you allowed to send this kind of work to your AI provider, on the plan you have?
- Which tools will it reach, and are the keys as narrow as they can be?
- Which actions need a person's approval, and does the tool enforce that?
- Who can open the dashboard?
- [What will you back up](./guide/backup-and-restore.md), and who can read the copy?

Anima is open source, so you can [read the code](https://github.com/MeetQuinn/anima). For how the pieces fit together, see the [architecture overview](./architecture/overview.md).
