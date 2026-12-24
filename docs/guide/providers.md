---
title: Claude Code, Codex, and others
description: Install and sign in to the coding agent that powers your AI teammate, and choose a model.
---

# Claude Code, Codex, and others

Every AI teammate is powered by a coding agent on your computer, and uses the account you're signed in to there. You need at least one before you create a teammate. The dashboard calls it the **provider**.

## Install one and sign in

| Coding agent    | Set it up                                                                                                              | Check it                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| **Claude Code** | [Install it](https://docs.anthropic.com/en/docs/claude-code/getting-started), then run `claude` and sign in            | `claude --version`                |
| **Codex**       | [Install it](https://developers.openai.com/codex/cli/), then run `codex` and sign in                                   | `codex --version`                 |
| Kimi Code       | [Install it](https://www.kimi.com/code/docs/en/kimi-code-cli/guides/getting-started), then run `kimi` and use `/login` | `kimi --version`                  |
| Grok Build      | [Install it](https://docs.x.ai/build/overview), then run `grok login`                                                  | `grok --no-auto-update --version` |
| OpenCode        | [Install it](https://opencode.ai/docs/), then run `opencode auth login`                                                | `opencode --version`              |
| pi              | Run `npm install -g @earendil-works/pi-coding-agent`, then run `pi` and use `/login`                                   | `pi --version`                    |
| Antigravity     | [Install the CLI](https://antigravity.google/docs/install/), then run `agy` and sign in                                | `agy --version`                   |

Do this on the computer that runs Anima, as the same user. If the coding agent answers you in a terminal there, your teammate can use it.

You can also sign in to Claude Code or Codex from the dashboard, under **Settings > Providers**. That helps when the computer is somewhere else.

Don't paste a sign-in or a token for these into a chat. Anima never asks for one there.

## Choose a model

You choose a provider and a model when you create a teammate, and you can change them later under **Profile > Runtime**.

- **Not sure? Keep the one that's selected.**
- **Reasoning** is how long it thinks before answering. More is better for hard problems, and slower.
- **Changing the provider doesn't change the teammate.** It keeps its name, memory, and files. It finishes what it's doing first, then starts a fresh session.

[Every model and reasoning level](../reference/providers.md#models-and-reasoning).

## Usage and cost

Anima is free and open source. You pay for the coding agent the way you do today, through your subscription or API key. Every teammate that uses the same coding agent shares its limits.

- **Settings > Providers** shows how much of your plan is left, where the provider reports it.
- **Settings > Token usage** compares your teammates.

When you reach a limit, your teammate waits and continues when the limit resets.

## Keep it up to date

In **Settings > Providers**, a provider with a newer version has an **Update** button. If Anima can't install that version itself, the button shows a command to copy and run in a terminal. Work in progress isn't interrupted. Each teammate uses the new version the next time its session starts.

## If something's not right

| What you see                                        | What to do                                                                                                                                                 |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| It works in a terminal, but Anima says it's missing | Anima looks in `~/.local/bin`, Homebrew, and the system folders. Link it there, for example `ln -s "$(which claude)" ~/.local/bin/claude`, and look again. |
| Your teammate says it isn't signed in               | Sign in again in a terminal, or under **Settings > Providers**.                                                                                            |
| The wrong account is shown                          | Anima uses whichever account the coding agent uses on this computer. Switch there. Signing out can also affect your own work with that coding agent.       |
| The model you want isn't in the list                | Update the coding agent first. Most lists come straight from it.                                                                                           |

For custom launch commands, sign-in details, and context limits, see the [coding agent reference](../reference/providers.md).
