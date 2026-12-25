---
title: Connect Linear
description: Let your team assign Linear issues to an AI teammate, mention it in comments, and follow its work.
---

# Connect Linear

Once Linear is connected, you can assign an issue to your AI teammate or mention it in a comment. It works on the issue and reports back there. It's the same teammate, with the same memory, as in Slack or Feishu. It can also work in Linear only.

## Before you start

- **Permission to add an app** to your Linear workspace. Each teammate gets its own.
- **A public web address for Anima.** Linear needs one to send you events. You set it up once, and every teammate uses it. [How to get one](./remote-access.md#give-anima-a-public-address).

## Connect

1. When you create a teammate, select **Connect** next to Linear. For one you already have, open it in the dashboard, select **Profile**, and select **Linear** under **Connections**.
2. If Anima asks for your public address, enter it and select **Save**. Anima checks that Linear can reach it.
3. Select **Create app in Linear**. Linear opens with everything filled in. Look it over and create the app.
4. Copy the **Client ID**, **Client secret**, and **Webhook signing secret** into Anima. Don't send them in a chat.
5. Select **Authorize in Linear** and choose which teams your teammate can work with.

Linear sends you back to the dashboard, and you're done. Assign it an issue to try it out.

## Work with it in Linear

- **Assign it an issue.** Linear calls this delegating. Linear shows **Received by Anima**, usually within ten seconds. Your teammate reads the issue and starts.
- **Mention it in a comment.** It answers in the same thread. After that, you can reply without mentioning it again.
- **Comment on an issue it's assigned to.** It sees what people write there, even without a mention.
- **Stop it.** Use Stop in Linear. What it already did stays done.

It posts progress as it works, and ends with a result or a question. It decides when to change the issue's status, so tell it if your team has rules about that.

## If something's not right

| What you see                                   | What to do                                                                                                                                      |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| No **Received by Anima** after you mention it  | In **Settings > Server**, check the public address. Then check that the app in Linear has the same webhook address, and that its events are on. |
| Anima says something asks for sign-in first    | Your public address is behind a sign-in page. Let `/webhooks/` through without it. [How](./remote-access.md#give-anima-a-public-address).       |
| Anima warns that anyone can open the dashboard | Your public address shows your dashboard to the world. [Protect it](./remote-access.md#give-anima-a-public-address).                            |
| Authorizing fails with `invalid_client`        | The Client ID or Client secret is wrong. Copy both again from the same app in Linear.                                                           |
| **Credentials not accepted**                   | Open **Linear** on their **Profile** and select **Add** or **Replace** to enter the Client secret again.                                        |
| **Linear access revoked**                      | Someone removed the app or its access. Select **Authorize again**, with the same app.                                                           |
| Linear shows a request as stale                | Reply there to wake your teammate.                                                                                                              |
| Anima was off for a while                      | Linear tries again after 1 minute, 1 hour, and 6 hours. Anything older is lost, so mention your teammate again.                                 |

## Disconnect

Open **Linear** on their **Profile** and select **Disconnect from Linear**. This removes the connection from Anima. To remove the app itself, uninstall it in Linear.

For the exact rules, such as what wakes a teammate and which events and permissions the app uses, see the [Linear reference](../reference/linear.md).
