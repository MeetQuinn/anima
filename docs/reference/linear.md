---
title: Linear reference
description: Permissions, events, wakes, sessions, delivery, and credentials for AI teammates connected to Linear.
---

# Linear reference

The exact behavior behind [Connect Linear](../guide/connect-linear.md). Each AI teammate has its own Linear OAuth app. Linear conversations use the teammate's one session, the same one it uses in Slack and Feishu.

## The app in Linear

**Create app in Linear** fills these in. Check them if you use an app you already have.

| Setting      | Value                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Webhook URL  | `<public address>/webhooks/linear`                                                                                                         |
| Callback URL | `<public address>/api/linear/oauth/callback`                                                                                               |
| Events       | **Agent session events**, **Inbox notifications**, **Permission changes**. Linear sends revocation events by itself. Leave the others off. |
| Name         | 2 to 80 characters, without "Linear" or a URL. Select **Rename** to change the suggestion.                                                 |
| Icon         | Filled in only if the teammate's picture is already public on the web, such as a Slack photo. Otherwise, set one in Linear.                |

Changing a teammate's picture later doesn't change its app in Linear.

### Permissions

Anima authorizes as the app, with `actor=app`. It asks for `read`, `write`, `app:assignable`, `app:mentionable`, customer and initiative read and write access, and permission to create or change time schedules. Linear doesn't allow the `admin` scope for apps. See Linear's [app permissions](https://linear.app/developers/agents) and [OAuth scopes](https://linear.app/developers/oauth-2-0-authentication).

A connection made with fewer permissions shows a prompt in the dashboard. Open **Linear** on their **Profile** and choose **Authorize again**. A Linear admin approves it. Use the same workspace and app: Anima refuses a different one. Your teammate's Linear history stays. If you decline, the connection stays as it was.

Connections made before inbox notifications existed need **Inbox notifications** and **Permission changes** turned on in the app. They need no new permission, and Anima doesn't fetch what it missed.

## Public address

| Path                         | Used for                                                 |
| ---------------------------- | -------------------------------------------------------- |
| `/webhooks/linear`           | Signed events from Linear                                |
| `/api/linear/oauth/callback` | Returning your browser to Anima after you authorize      |
| `/webhook`                   | The same events, for apps made before `/webhooks/linear` |

Forward these to the dashboard on `127.0.0.1`, port `4174` by default, not to a private-network listener. If you have an app that still uses `/webhook`, let that path through too, or change the app's webhook URL to `/webhooks/linear`.

Your own browser opens the callback, so it can stay behind a sign-in page. Linear opens the webhook, so that one can't.

Saving a new public address doesn't change apps that already exist. Update both URLs in each one. An older `linearWebhookUrl` setting is dropped, not converted.

### The check

When you save the address, and each time it's shown, Anima requests a one-time path under `/webhooks/` through it and expects itself to answer within five seconds. It reports a sign-in page or access rule, a different site, an error from the tunnel, or no answer.

It also requests a one-time path under `/api/`, without signing in. If Anima answers that one, the dashboard is open to anyone at this address, and it says so. The warning blocks nothing. Only a `401` or `403` counts as something asking for a sign-in first. A redirect, an error, or no answer leaves it unconfirmed.

A working address doesn't prove that events arrive. For that, open **Linear** on their **Profile**, then **Connection details**, and look at **Last event**.

### Receiving events

The dashboard passes each event, unchanged, to a receiver in the agent service at `127.0.0.1:14185`, which checks Linear's signature. The receiver runs only while at least one enabled teammate is connected to Linear. It refuses unsigned, wrongly signed, old, and mismatched requests, and serves nothing else. If it isn't running, the dashboard answers `503` and Linear tries again. To change its address, see [`linearWebhook`](../configuration.md#linear-receiver-linearwebhook).

**Connection details** under **Linear** shows these facts. They aren't a health check:

- **Local listener:** **Listening**, **Failed**, or **Stopped**, with a rough reason. **Unknown** means the record is missing, unreadable, more than 90 seconds old, or from another process or address.
- **Last event:** when the last signed event arrived.

If requests that claim to be for this app fail the signature check, a warning above it says how many. The count is saved at most once a minute, so a crash can lose the latest.

## What wakes a teammate

| Event                                                                      | Wakes it?                                                               |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| An issue is delegated to it                                                | Yes                                                                     |
| It's mentioned, by a person or another app                                 | Yes                                                                     |
| A reply in its session, or in a comment thread it started or joined        | Yes, from people and apps                                               |
| A person comments on an issue delegated to it, anywhere on the issue       | Yes. Anima checks who the issue is delegated to at that moment.         |
| An app comments on an issue delegated to it                                | Only with a mention, or in a thread it joined                           |
| Other comments, a status change, being unassigned, a change in team access | No. It sees them the next time it wakes, or right away if it's working. |
| A reaction                                                                 | No                                                                      |

Its own activity, duplicate notifications, and repeated deliveries are dropped. Events that wait for the next wake don't count as queued work and don't hold up a restart. If someone later mentions it on a waiting comment, it wakes for that instead.

### What it receives

- **A new session:** the issue key, title, link, the message, and your workspace and team guidance. For a delegation, it reads the description and comments itself.
- **A reply in a thread it hasn't joined:** the reply and up to 2,000 characters of the first comment.
- **A reply in a thread it joined, or a follow-up in a session:** only the new message.

When a mention arrives as a comment before Linear opens the session for it, the teammate answers in the comment thread. The session that arrives later gets one note that points there, and isn't delivered again. Stop in that session still works.

## Sessions and status

- **Received by Anima** appears before the teammate starts, and doesn't depend on the model. The target is 10 seconds. A network, credential, or API failure can prevent it.
- The teammate posts progress, and ends with a result, a question, or an error. After a question, status updates stop until someone answers.
- If a request is waiting or running for 10 minutes without an update, Anima posts a fixed status. It retries a failed one at most every 10 minutes. When the run ends, Anima says nothing more. Only the teammate's own answer finishes the request.
- If a run crashes or is interrupted, Anima posts one error notice.
- Anima never changes an issue's status. The teammate does.
- When Linear shows a session as stale, reply there to wake the teammate, or stop it.

A teammate can also open a session itself, on an issue or a comment. It's already working, so the event Linear sends for it doesn't wake it again. Replies from people do. If the session's ID was never recorded, the event is handled like any other. When a teammate delegates an issue to itself, Anima ends that session with **Received by Anima**, because the teammate is already on it. If another request in the same session still waits for an answer, **Received by Anima** is only progress. The session stays open, and the teammate's answer ends it.

### Stop

Stop in Linear cancels waiting work, or interrupts the run it belongs to. That run may include other messages, which stop too. Anima confirms the stop and doesn't claim to have undone anything. If the run already ended, Stop closes the request to later replies but doesn't stop work the coding agent runs in the background. Changes made through `anima linear api` follow Linear's permissions and aren't blocked by Stop.

### Files

A teammate can attach files to a reply. Anima uploads them to Linear's private storage and embeds images. If an upload fails, the reply isn't posted, but files uploaded before the failure may stay in storage.

## When Anima is off

Linear retries a failed delivery after 1 minute, 1 hour, and 6 hours, and may turn delivery off. Anima stores each request before it confirms it, so it recovers requests it received and drops repeats. It doesn't look for requests it never received. If Anima was off for longer, or Linear turned delivery off:

1. Restore the address and turn delivery on again in Linear.
2. Check what the teammate already did.
3. Send a new message.

After a restart, a teammate whose background work was interrupted wakes and checks what already happened before it continues.

If Anima loses the answer to something it posted, it records the result as unknown and looks for it in Linear before trying again.

## Authorization and credentials

Authorization uses PKCE and a one-time state tied to your dashboard session. It's valid for ten minutes. Use the same browser, and keep the dashboard reachable from it. If you return in another browser, or too late, Anima shows a page that names no teammate and asks you to start again.

If it fails, the dialog names the problem and gives Linear's error code where there is one. Secrets and raw responses are never recorded. Anima doesn't retry by itself.

| State                        | Cause                                                                              | What to do                                                                                                        |
| ---------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `invalid_client`             | Linear didn't accept the Client ID and Client secret                               | Enter the Client ID and both secrets again                                                                        |
| **Credentials not accepted** | Linear answered `invalid_client` when Anima renewed access                         | Open **Linear** on their **Profile**, select **Add** or **Replace**, paste the Client secret, and select **Save** |
| **Linear access revoked**    | The app was removed, or Linear answered `invalid_grant` or refused access for good | **Authorize again** with the same app, or disconnect and start over                                               |

Other failures, such as a network or server error, keep the connection. Writes that failed aren't sent again by themselves.

When you save a Client secret, Anima tries it by renewing access, and stores it only with the renewed tokens. If that can't be saved, Linear may already have replaced the old tokens. Try again, and authorize again if Linear has ended the authorization. Connections made before Anima stored the secret show **Client secret: Not stored**, and keep working for as long as Linear allows it.

**Disconnect from Linear** stops receiving and writing, and deletes the credentials on this computer. It doesn't uninstall the app in Linear.

The credentials are in a file with mode `0600`. That protects them from other users on the computer, not from programs running as the same user. They aren't part of prompts, provider environments, or the dashboard's responses. Include them in a private backup, never in a support request.

**Copy diagnostics** includes a count of sessions without a recorded answer or activity for 30 minutes. It can include sessions that were answered outside Anima.

Linear's own documentation: [app manifests](https://linear.app/developers/oauth-app-manifests), [OAuth](https://linear.app/developers/oauth-2-0-authentication), [webhooks](https://linear.app/developers/webhooks), [agent interactions](https://linear.app/developers/agent-interaction), [best practices](https://linear.app/developers/agent-best-practices), and [stop signals](https://linear.app/developers/agent-signals).
