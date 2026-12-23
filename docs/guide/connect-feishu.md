---
title: Connect Feishu
description: Let Anima create a Feishu app for your AI teammate, approve its permissions, and fix the usual problems.
---

# Connect Feishu

Each AI teammate has its own Feishu app, so it has its own name and its own chats. Anima creates the app for you. You confirm it in Feishu and approve what it may do.

You'll need a Feishu account that can create or approve apps in your organization.

## Connect

Choose **Feishu** when Anima asks where your team works, then create your teammate. For one you already have, open it in the dashboard, select **Profile**, and find the Feishu section.

1. **Confirm the app.** Scan the QR code with Feishu, or open the link below it. This can take a few seconds. If it takes longer, wait. Don't create a second app.
2. **Approve the permissions.** Anima shows them in groups. Open each group and approve it in Feishu.
3. **Publish a new version of the app** in the Feishu developer console. The permissions don't work until you do.
4. **Check.** Back in Anima, select **Check permissions**. When everything is on, select **Open Activity**.

Whoever confirms the app becomes the owner, and your teammate sends them the first message.

You can skip some permissions. Basic messages may still work, but looking people up, group chats, or documents won't until you approve them and publish again.

## If Anima can't create the app

Select **Connect an existing Feishu app**.

1. Create a bot app in the Feishu developer console that receives events over a **long connection**.
2. Copy its App ID, which starts with `cli_`, and its App Secret from **Credentials & Basic Info**.
3. Paste both into the dashboard and select **Connect Feishu app**. Don't send the secret in a chat.

With an existing app, Anima doesn't know who the owner is, so your teammate waits for you to write first.

## If something's not right

| What you see                                   | What to do                                                                                                           |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| The check still says no permissions are active | Publish a new version of the app, wait a moment, and check again.                                                    |
| Only some permissions are active               | Approve the missing ones, publish another version, and check again.                                                  |
| Someone can't find your teammate in Feishu     | Add them to the app's availability range in the developer or admin console. Permissions don't change who can see it. |
| Adding it to a chat fails with code `232024`   | The person is outside the app's availability range. Add them, publish, and try again.                                |

The App ID and secret are stored on the computer that runs Anima, and the dashboard doesn't show the secret again. [More about credentials](../security-and-data.md#keys-and-sign-ins).
