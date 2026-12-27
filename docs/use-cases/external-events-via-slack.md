---
title: "Example: respond to alerts"
description: Let a monitoring tool, CI, or an error tracker wake an AI teammate through Slack, and keep risky actions with a person.
---

# Example: respond to alerts

When your site goes down at 3 a.m., your monitoring tool posts in Slack. Kai can be the first to look, so whoever wakes up starts with an explanation instead of a red light.

It works for anything that can post in Slack: uptime monitors, builds, error trackers. There's nothing to open on your network.

<Chat place="# alerts">
<Say who="Kai">

The website stopped answering at 3:04. The certificate expired at 3:00, so browsers refuse to connect. The servers themselves are fine.

Renewing it should fix this. **@Sam**, shall I go ahead? I won't change anything until you say so.

</Say>
</Chat>

## Set it up

1. **Make a channel,** such as `#alerts`, and invite Kai.
2. **Add your monitoring tool's Slack app.** Use the button that says **Add to Slack** and asks you to authorize it. A Slack "incoming webhook" URL can post in the channel, but it can't wake Kai.
3. **Mention Kai in the alert.** In the tool's settings, add Kai's Slack mention to the alert text. Most tools want it written as `<@U012ABC>`, with Kai's own ID. Ask Kai for it. An alert that doesn't mention Kai stays quiet, so one noisy tool can't wake every teammate in the channel.
4. **Tell Kai what you expect:**

   > When an alert mentions you, find out what happened and how bad it is. Reply in the thread with what you'd do next. Don't restart, roll back, or change anything without a yes from Sam. Please remember that.

5. **Send a test alert.** Only Kai should answer.

Mention Kai in the "resolved" alert too if you want a short wrap-up.

## Keep the risky part with a person

Asking Kai not to restart things is a good start. To be certain, give Kai [read-only access](../guide/tools-and-access.md) to production. It can still find the cause.

If the tool gives you an API key, keep it out of Slack. A key that's been in a channel should be replaced.

## If Kai doesn't answer

- **Is Kai mentioned in the alert itself?** It can be in the message or in the card below it (up to version 0.1.40, only in the message). Kai's name in plain letters doesn't count.
- **Did you use an incoming webhook?** Switch to the tool's own Slack app.
- **Is Kai in the channel?** Type `/invite @Kai`.
