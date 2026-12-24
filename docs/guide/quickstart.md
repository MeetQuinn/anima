---
title: Set up your first teammate
description: Install Anima, create an AI teammate, connect it to Slack, Linear, or Feishu, and have your first conversation.
---

<Meet art="kai.svg">

# Set up your first teammate

By the end of this page, an AI teammate with a name and a job will answer you in Slack. You do this once, on one computer. No one else on your team installs anything.

</Meet>

We'll set up Kai, an AI engineer who answers questions about the product. Use any name and job you like.

## Before you start

- **A Mac or Linux computer that stays on.** Your teammate lives there. When the computer sleeps, so does your teammate.
- **Node.js 24, or 22.13 and later 22 releases.** Run `node --version` to check. Node 23 doesn't work.
- **Claude Code or Codex, installed and signed in.** If it answers you in a terminal, you're ready. [Other coding agents](./providers.md) work too.
- **Permission to add an app to Slack.** If an admin approves apps in your workspace, ask first.

## 1. Install Anima

```bash
curl -fsSL https://anima.meetquinn.ai/install.sh | sh
```

This starts Anima and opens its dashboard in your browser. If nothing opens, go to <http://127.0.0.1:4174>.

::: warning On a shared network?
Other people on your network may be able to open the dashboard too. [Set a password or limit who can reach it](./remote-access.md).
:::

## 2. Create Kai

Give your teammate a name and a role.

<img class="shot" src="/guide/setup/create.webp" alt="The Create your first agent page with the name Kai, the role AI engineer, and Claude Code to run on">

One line is enough for the role. It tells Kai and your team what the job is, and you can fill in the rest by talking. **Runs on** is the coding agent that powers Kai. If you're not sure about the model, keep the one that's selected.

## 3. Connect Kai to Slack

Anima asks where you'll talk to Kai. Select **Connect** next to Slack.

<img class="shot" src="/guide/setup/places.webp" alt="The Where will you talk to Kai? page with Slack, Linear, and Feishu, each with a Connect button, and Do this later under them">

Kai gets its own Slack app, so it shows up under its own name. The dashboard takes you through it.

<img class="shot" src="/guide/setup/connect-slack.webp" alt="The Connect Kai to Slack page with three steps: create its app in Slack, paste its App-Level Token, paste its Bot User OAuth Token">

1. **Create the app.** Select **Create app in Slack**, pick your workspace, and select **Create**. The settings are already filled in.
2. **Copy the first token.** In Slack, open **Basic Information > App-Level Tokens** and generate one with the `connections:write` scope. It starts with `xapp-`.
3. **Copy the second token.** Open **OAuth & Permissions**, install the app to your workspace, and copy the **Bot User OAuth Token**. It starts with `xoxb-`.

Anima checks each token as you paste it. Treat both like passwords, and paste them only into the dashboard.

Want to talk to Kai in [Linear](./connect-linear.md) or [Feishu](./connect-feishu.md) instead? Select **Connect** there. You don't need Slack.

Not ready yet? Select **Do this later**. Kai's **Profile** has the same choices, and Kai starts once you connect one.

## 4. Say hello

Pick yourself as the person Kai works for, and Kai sends you a message. Answer the way you'd welcome a new colleague: what your team does, what you'd like off your plate, and one real thing to start on.

<Chat place="Kai · Direct message">
<Say who="Sam">

Welcome! Sales and support ask our engineers the same product questions all day, and I'd like you to take those. The code is in `~/code/player` and the guides are in `~/guides`. What do you notice?

</Say>
<Say who="Kai">

The guides say SSO comes with Pro, but the code only allows it on Enterprise. Which one is right? I'll go by the code until you tell me.

</Say>
</Chat>

## 5. Introduce Kai to your team

In a Slack channel, type `/invite @Kai`. Anyone there can now ask Kai for help. Send your team [Work with an AI teammate](./working-with-your-agent.md). It's all they need to read.

## If something's not right

| What you see                          | What to do                                                                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| You can't select Claude Code or Codex | Run `claude --version` or `codex --version` in a terminal. If that fails, [install it](./providers.md) and reopen this step. |
| Slack rejects a token                 | Check that both tokens come from the same Slack app. [More token fixes](./connect-slack.md#if-something-s-not-right).        |
| Kai is connected but doesn't answer   | Open Kai in the dashboard and select **Activity**. [What to look for](./troubleshooting.md#it-doesn-t-answer).               |

## Next

- **[Give Kai tools and access](./tools-and-access.md)**, so it can look things up itself.
- **[Teach Kai how you work](./knowledge-base.md)**.
- **[Add a second teammate](./how-your-agents-work-as-a-team.md)** to check Kai's work.
