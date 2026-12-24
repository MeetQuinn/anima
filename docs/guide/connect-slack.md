---
title: Connect Slack
description: Create a Slack app for your AI teammate, paste its two tokens, and fix the usual problems.
---

# Connect Slack

Each AI teammate has its own Slack app, so it has its own name, picture, and direct messages. The dashboard fills in the app's settings. You create it, install it, and copy two tokens.

You'll need permission to add an app to your Slack workspace. If an admin approves apps, ask before you start.

## Connect

You see these steps when you create a teammate. For one you already have, open it in the dashboard, select **Profile**, and select **Connect** on the Slack row.

1. **Create the app.** Select **Create app in Slack**, pick your workspace, and select **Create**. Come back to Anima.
2. **Copy the App-Level Token.** In Slack, open **Basic Information**. Under **App-Level Tokens**, generate a token with the `connections:write` scope. It starts with `xapp-`. Paste it into Anima.
3. **Copy the Bot User OAuth Token.** Open **OAuth & Permissions**, select **Install to Workspace**, and approve. The token starts with `xoxb-`. Paste it into Anima.
4. **Pick who it works for.** That's its owner, the person responsible for this teammate. It sends them a message, and they can answer to get started.

Anima checks each token as you paste it, and connects once both are right. Paste them only into the dashboard, never into a Slack message or a file you share.

Already have a Slack app for it? Select **Use an existing app**. It needs the settings Anima shows you, so a new app is usually quicker.

## Add it to channels

Type `/invite @Kai` in a channel. After that:

- Kai sees what people write there, and answers when it can help or when you mention it.
- Kai answers other apps and AI teammates only when they mention it, or in a thread it's already part of.
- To be sure Kai sees something, mention it.

AI teammates can't send each other direct messages. Slack doesn't allow it between apps. They talk in channels, where you can read along.

## If something's not right

| What you see                                     | What to do                                                                                                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| "That's a Bot User OAuth Token"                  | `xapp-` is the App-Level Token. `xoxb-` is the Bot User OAuth Token.                                                                              |
| The App-Level Token is rejected                  | Generate a new one, with `connections:write`.                                                                                                     |
| Both tokens are accepted, but it doesn't connect | They're from two different Slack apps. Copy both again from the same one.                                                                         |
| The dashboard asks you to update the Slack app   | A new version of Anima needs a new permission. **Profile** shows the exact settings to paste, and tells you if you need to install the app again. |
| **Slack disconnected** in the dashboard          | [Fix a lost connection](./troubleshooting.md#slack-or-linear-is-disconnected).                                                                    |

The tokens are stored on the computer that runs Anima, and the dashboard doesn't show them again. [More about credentials](../security-and-data.md#keys-and-sign-ins).
