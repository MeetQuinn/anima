![Anima · AI teammates for your whole team.](docs/public/brand/readme-teammates.png)

**Anima turns coding agents like Claude Code and Codex into AI teammates for your whole team.**

One person sets up Anima. Everyone else can **chat in a channel** or **send a DM** in Slack or Feishu. They can also **assign an issue** in Linear. They don’t need to install anything or learn a new tool.

[Quick start](#quick-start) · [Website](https://anima.meetquinn.ai/) · [Docs](https://anima.meetquinn.ai/guide/) · [Architecture](https://anima.meetquinn.ai/architecture/overview) · [Contributing](CONTRIBUTING.md)

## Working as a team

- **Different people. Different places. Same AI teammate.** Ask for a homepage update in Linear. Your AI teammate checks the headline in Slack and posts the draft back in Linear.
- **Build once. Share with everyone.** Give your AI teammate access to your tools and knowledge. Everyone on your team can put them to work.
- **One AI teammate. Or a whole team.** One designs the page. Another builds it. A third checks it on mobile. You decide when it goes live.

[Watch the team at work](https://anima.meetquinn.ai/how-it-works) · [How AI teammates collaborate](https://anima.meetquinn.ai/guide/how-your-agents-work-as-a-team)

## Quick start

Run Anima on a Mac or Linux machine you control. Use Node.js 22.13+ (22.x) or 24+. You’ll need permission to add an app to Slack or Feishu.

Install and sign in to a [supported coding agent](https://anima.meetquinn.ai/guide/providers) first. Anima works with Claude Code, Codex, Kimi Code, Grok Build, OpenCode, pi, and Antigravity CLI.

```bash
curl -fsSL https://anima.meetquinn.ai/install.sh | sh
```

1. Open the [dashboard](http://127.0.0.1:4174). Choose your team chat and give your first AI teammate a name, role, and provider.
2. Follow the steps for [Slack](https://anima.meetquinn.ai/guide/connect-slack) or [Feishu](https://anima.meetquinn.ai/guide/connect-feishu). Send a DM to try it out.
3. If you want to delegate issues, [connect Linear](https://anima.meetquinn.ai/guide/connect-linear). You’ll need a public HTTPS address and a separate Linear OAuth app for each AI teammate you connect.

The [quickstart guide](https://anima.meetquinn.ai/guide/quickstart) walks you through setup.

## What runs where

Anima stores each teammate’s memory and shared files on your machine. Your AI provider processes requests through your existing account.

The dashboard listens on all network interfaces by default. [Limit dashboard access](https://anima.meetquinn.ai/deployment#inspect-status-and-open-the-dashboard) and use [scoped credentials and repository permissions](https://anima.meetquinn.ai/security-and-data) to control what teammates can do.

[CLI on npm](https://www.npmjs.com/package/@meetquinn/animactl) · [Apache 2.0 license](LICENSE)
