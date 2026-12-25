---
title: Coding agent reference
description: Models and reasoning levels, sign-in, connection status, launch commands, versions, and context limits for each coding agent Anima supports.
---

# Coding agent reference

The exact behavior behind [Claude Code, Codex, and others](../guide/providers.md). The dashboard and the settings call a coding agent a **provider**.

A provider belongs to the computer. Anima starts the program it finds on its `PATH`, under the user account that runs Anima, and uses that program's own sign-in. Every AI teammate on the computer shares both.

## How Anima finds them

Anima looks for `claude`, `codex`, `kimi`, `grok`, `opencode`, `pi`, and `agy`. A missing one can't be selected. If none is found, creating a teammate stops at **No providers detected** until you install one and select **Check again**. Finding the program doesn't prove that you're signed in. The first real message does.

Installed as a service, Anima looks in the folder of the Node it runs on, `~/.local/bin`, `~/.kimi-code/bin`, `~/.cargo/bin`, the Homebrew folders on a Mac, and the system folders. Without a service, it uses the `PATH` of the terminal that started it.

The Antigravity desktop app installs its own `agy`, which opens an editor. Anima refuses that one, so keep the CLI's `~/.local/bin/agy` first.

## Models and reasoning

| Provider    | Models                                                           | Reasoning                                                                             |
| ----------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Claude Code | Opus, Sonnet, Haiku, Fable; Claude Opus 4.8                      | `low`, `medium`, `high`, `xhigh`, `max`                                               |
| Claude Code | Claude Opus 4.6, Claude Sonnet 4.6                               | `low`, `medium`, `high`, `max`                                                        |
| Codex       | GPT-6.3 Astra                                                    | `low`, `medium`, `high`, `xhigh`, `max`, `ultra`, `persistent`                        |
| Codex       | GPT-6.2 Astra, GPT-6.2 Sol, GPT-6.1 Terra, GPT-6.1 Sol           | `low`, `medium`, `high`, `xhigh`, `max`, `ultra`                                      |
| Codex       | GPT-6 Astra, GPT-6 Sol, GPT-5.6 Sol, GPT-5.6 Terra               | `low`, `medium`, `high`, `xhigh`, `max`, `ultra`                                      |
| Codex       | GPT-6 Luna, GPT-5.6 Luna                                         | `low`, `medium`, `high`, `xhigh`, `max`                                               |
| Codex       | GPT-5.5                                                          | `low`, `medium`, `high`, `xhigh`                                                      |
| Kimi Code   | K3                                                               | `low`, `high`, `max`                                                                  |
| Kimi Code   | K2.7 Coding, K2.7 Coding Highspeed                               | Always on; can't be changed                                                           |
| OpenCode    | DeepSeek V4 Pro, DeepSeek V4.1 Flash                             | `high`, `max`                                                                         |
| pi          | Whatever your pi credentials can reach                           | `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. The model decides what it honors. |
| Grok Build  | Grok's current list                                              | Whatever the model offers                                                             |
| Antigravity | Whatever your Google account can reach, such as Gemini 3.8 Flash | Whatever the model offers                                                             |

The dashboard asks the installed program for its models, so new ones appear without an Anima update. For Codex, Kimi Code, and OpenCode, the rows above are the list it falls back to when that fails.

- An older Claude Code can have a Haiku without reasoning levels. The dashboard then doesn't show the choice.
- If you switch to a model without reasoning levels, the saved level is cleared.
- If a model you just picked disappears from the list, **Save** stays off until you pick another. A teammate that already uses it keeps it.
- **Codex** accepts a model ID that isn't in the list. Set it with `POST /api/agents/<agentId>/provider` and a body such as `{"model": "gpt-7-astra"}`.
- **OpenCode** can use every model it lists, including OpenCode Zen's free ones. Its keys stay in OpenCode.
- **pi** names models `provider/id`, such as `google/gemini-2.5-pro`. Its keys come from `~/.pi/agent/auth.json` or the Anima service's environment. A teammate's own `*_API_KEY` values aren't passed to it.
- **Grok Build** offers reasoning only for models that support it. Anima records the model it actually ran.
- **Antigravity** models depend on your Google plan. If your account doesn't have the configured model, the message fails with a list of the ones it does have.

Where Anima asks each program: Codex `codex app-server` (`model/list`), Kimi `kimi provider list --json`, OpenCode `opencode models --verbose`, pi `get_available_models`, Antigravity `agy acp`.

A provider change starts a fresh session after the current work ends. `MEMORY.md`, notes, files, activity, and chat identity stay, and the previous session is archived.

## Sign in

You can sign in to Codex and Claude Code from the dashboard: open **Settings > Providers** and select the provider. Anima runs the program's own sign-in and passes along the link and the code. The program stores the sign-in. Anima never sees it.

| Button                             | What it runs                | Where you finish                                                                            |
| ---------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------- |
| Codex: **Sign in on this machine** | `codex login`               | In the browser on the computer that runs Anima                                              |
| Codex: **Sign in with a code**     | `codex login --device-auth` | On any device, with the link and code shown                                                 |
| Claude Code: **Sign in**           | `claude auth login`         | On any device. Paste the code from the page into the dashboard, and select **Submit code**. |

If you've set a custom launch command, the sign-in runs that instead. One sign-in runs at a time, and you can cancel it. The code works once, and Anima keeps no copy.

Claude Code has one sign-in for each user account. Anima doesn't add, switch, or choose accounts. To use several, manage them with your own tool.

### What the connection status means

For Claude Code and Codex, the dashboard shows the account and plan of a subscription, or **API key** or **Cloud provider**.

- It means that a credential is set up. It doesn't prove that a request works. **No credential detected** means that Anima found none.
- Only a subscription shows how much is left. With an API key, check usage with the provider.
- It describes the computer's default. A project's settings, a teammate's launch environment, extra arguments, or a wrapper can override it.
- `CLAUDE_CONFIG_DIR` and `CODEX_HOME` choose which folder is inspected. For Claude Code, a configured key or helper wins over a saved subscription.
- **Not checked** means that Anima can't tell, for example when Codex keeps its sign-in in the system keyring.

Only the kind of credential and the address of the service reach the dashboard. Checking never runs a credential helper, sends a request to a model, or changes a setting. See the providers' own rules for [Claude](https://code.claude.com/docs/en/authentication#authentication-precedence) and [Codex](https://learn.chatgpt.com/docs/auth).

## Change the launch command {#customize-the-runtime-launch}

Open **Settings > Providers**, select the provider, and open **Advanced**. **Command** and **Arguments** apply to every teammate that uses it, unless the teammate has its own.

- **Command** is one program name or full path, for example a wrapper such as `mcodex`. It isn't a shell command. Leave it empty for the default.
- **Arguments** go one per line, for example `--chrome` for Claude Code with a paired Chrome extension. Spaces within a line are kept. Quotes, pipes, and variables aren't interpreted.

Anima checks that the program exists before it saves, and puts your arguments before its own. Changes apply after the teammate's current work, including background work, is done. In `config.json`, they look like this:

```json
{
  "providerArgs": {
    "claude-code": ["--chrome"]
  }
}
```

Finding, installing, and updating a provider still use the official program. A wrapper has to behave the way Anima expects.

## Versions and updates

In **Settings > Providers**, select a provider to see its version, and the latest one if that's newer.

Anima offers **Update** only when it's sure that it can update in place, without changing your `PATH` or asking for admin rights. Otherwise it shows a command to copy and run yourself, and says why.

An update replaces the program for the whole user account. It doesn't sign you out, change settings, MCP servers, plugins, or skills, or interrupt running work. Each teammate uses the new version when its session next starts. One update runs at a time, and new sessions wait for it.

A custom launcher for Claude Code can also be updated, with Claude Code 2.1.207 or later, when `claude doctor` names a version in Claude's own versions folder that matches the launcher. Anima checks the version through your launcher afterwards, and that the launcher hasn't changed. A launcher that sets `CLAUDE_PIN_VERSION`, or that Anima doesn't recognize, stays manual. See [how Claude Code updates custom launchers](https://code.claude.com/docs/en/setup#auto-updates).

## Long sessions in Antigravity

Antigravity shortens a long session by itself. If it doesn't, and the session reaches 700K tokens, Anima starts a fresh one before the next request. The teammate carries on from its memory files.

To choose the limit yourself, set `AGY_CLI_AUTO_COMPACT_OVERRIDE` for the teammate: edit **Profile > Runtime** and add it under **Environment**. It takes a number of tokens, a short form such as `300K`, or a percentage of the model's window, such as `50%`. `0` turns this off.

## Context limits for Kimi and Grok

**Context limit**, in the provider's details under **Settings > Providers**, makes long sessions compact earlier, which lowers the cost. It applies to every teammate that uses the provider.

| Provider   | Suggested | What Anima writes in the provider's own settings                                       |
| ---------- | --------- | -------------------------------------------------------------------------------------- |
| Kimi Code  | 256k      | `max_context_size` for the model                                                       |
| Grok Build | 200k      | `auto_compact_threshold_percent`, calculated so that it compacts at or below the limit |

It applies when each session next starts. **No Anima limit** removes it. Anima marks the lines it owns and leaves the rest of the file alone. If the setting already existed, saving a limit takes it over, and **No Anima limit** then removes it.
