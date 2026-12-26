[![Anima · AI teammates for your whole team.](docs/public/brand/readme-teammates.png)](https://anima.meetquinn.ai/)

**Anima turns coding agents like Claude Code and Codex into AI teammates.**

You set up the agent once. Your teammates can message it in Slack or assign it an issue in Linear. They don’t need to install anything.

With the [Zoom preview](https://anima.meetquinn.ai/guide/connect-zoom), you can invite the same teammate to a call.

Anima runs on your machine with your existing AI provider account.

[Quick start](#quick-start) · [30s demo](https://anima.meetquinn.ai/#ai-team) · [Docs](https://anima.meetquinn.ai/guide/) · [Architecture](https://anima.meetquinn.ai/architecture/overview)

## Working as a team

- **You build it once. Your team just asks.** Give an AI teammate read access to your CRM, a sales playbook, and a report template. Sales can ask for a renewal report in Slack.
- **One memory per AI teammate.** On a Zoom call, your teammate can suggest a demo intro using the product name you chose in Slack and the launch date a colleague set in Linear.
- **Build an AI team.** One AI teammate builds a feature and asks another to review it. You decide when to ship.

<p align="center">
  <a href="https://anima.meetquinn.ai/#ai-team">
    <img src="docs/public/home/anima-team-poster.jpg" width="456" alt="Two AI teammates at their laptops. One has added dark mode and the other has spotted a problem."><br>
    <strong>▶ Watch the team at work · 30s</strong>
  </a>
</p>

## Quick start

<details>
<summary>Requirements</summary>

- macOS or Linux with Node.js 22.13+ (22.x) or 24+.
- A [supported coding agent](https://anima.meetquinn.ai/guide/providers), installed and signed in.
- Permission to add an app to Slack, Feishu, or Linear.

</details>

```bash
curl -fsSL https://anima.meetquinn.ai/install.sh | sh
```

1. Open the [dashboard](http://127.0.0.1:4174). Give your AI teammate a name and a role, and choose the coding agent it runs on.
2. Connect it to [Slack](https://anima.meetquinn.ai/guide/connect-slack), [Feishu](https://anima.meetquinn.ai/guide/connect-feishu), or [Linear](https://anima.meetquinn.ai/guide/connect-linear).
3. Say hello in a DM, or assign it an issue in Linear.

Linear needs a public HTTPS address and one OAuth app for each AI teammate you connect. You can also add it later.

[Full setup guide](https://anima.meetquinn.ai/guide/quickstart) · [Build an AI team](https://anima.meetquinn.ai/guide/how-your-agents-work-as-a-team)

## What runs where

Anima stores each AI teammate’s memory and your team’s shared files locally. Your AI provider receives conversation context and tool results when it processes requests.

The dashboard listens on all network interfaces by default. [Limit dashboard access](https://anima.meetquinn.ai/guide/remote-access) and use [scoped credentials and repository permissions](https://anima.meetquinn.ai/guide/tools-and-access) to control what teammates can do.

[Website](https://anima.meetquinn.ai/) · [npm](https://www.npmjs.com/package/@meetquinn/animactl) · [Contributing](CONTRIBUTING.md) · [Apache 2.0](LICENSE)
