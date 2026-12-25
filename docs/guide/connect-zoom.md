---
title: Connect Zoom (preview)
description: Invite an AI teammate to a Zoom call, choose what it can see, and find what was said afterwards.
---

<Meet art="call-team.webp" class="photo">

# Connect Zoom

Invite your AI teammate to a call. It listens, answers when it's asked, and knows what you've talked about in Slack and Linear.

</Meet>

::: info Preview
Zoom is only in the [canary version](./updating-anima.md#try-the-canary-version) of Anima for now.
:::

## Before you start

- **A public web address for Anima.** [How to get one](./remote-access.md#give-anima-a-public-address).
- **A [Recall](https://www.recall.ai/) account and API key.** Recall connects your teammate to the call.
- **An OpenAI API key** with access to GPT Live, which gives your teammate its voice.

Both services charge for calls.

## Connect

1. Open your teammate in the dashboard and select **Profile**. Under **Connections**, select **Enable** next to Zoom.
2. The first time, enter your Recall key, its region, and your OpenAI key. Every teammate uses the same keys, so you only do this once. You can change them later in **Settings > Server**, under **API keys**.
3. Choose a voice. Voices are grouped by language. Select **Preview** to hear a short sample for a small charge.
4. Select **Enable Zoom**.

You can also ask your teammate to choose its own voice. Try “Pick a British voice for your next call.” It keeps that voice until you or your teammate change it.

## Invite it to a call

Send it the link, or tell it where to look:

<Chat place="# product">
<Say who="Sam">

**@Kai** Can you join the design review at 3? The link is in the calendar. We'll be talking about dark mode.

</Say>
</Chat>

It joins as a participant, marked as AI. Let it in, and approve the recording request from Zoom so it can hear you.

It may greet you or join quietly if you're already talking. In a group, say its name when you want an answer. If a question needs real work, it keeps talking with you while it looks things up.

It can be in one call at a time, for up to 60 minutes.

::: warning Tell everyone first
Anima writes down what's said in a call and saves it on your computer. Tell people before your teammate joins, and make sure they agree. If anyone doesn't, ask it to leave.
:::

## Choose what it can see

Open **Zoom** on their **Profile** before the call and set **Meeting video**:

- **Off.** It only listens.
- **Shared screens only.** It can talk about what someone is sharing.
- **Shared screens and cameras.** It can also see the person who's speaking. This is the default.

Anima doesn't save video or sound.

## Let it share its screen

It can show a public web page in the call without any setup. To let it show windows from the computer that runs Anima, turn on **Present from this Mac**.

- **Windows only** lets it show one window at a time, and see the names of the others.
- **Windows and displays** also lets it show a whole screen, including your notifications.

Then ask: "Share the browser window with our prototype." Someone in the call has to allow it to share. To stop, ask it, or select **Stop sharing** in the dashboard.

## After the call

Ask it what happened: "What did we decide about navigation?" It can find past calls by name, date, or what was said. You can also read the transcript in the dashboard, under **Channels**.

If Anima can't tell who spoke, you'll see **Room**. A transcript can miss words or put them under the wrong name, so check before you quote someone. **Partial transcript** means some of it may be missing, for example because Anima restarted. **Transcript unavailable** means there's no text, for example because nobody spoke.

## If something's not right

| What you see                 | What to do                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------- |
| It says it's busy            | It's in another call. It can only join one at a time.                        |
| It joined but doesn't answer | Check that you approved the recording request in Zoom, then say its name.    |
| It can't show a web page     | Some sites don't allow it. Ask it to share the browser window instead.       |
| You want it out of the call  | Ask it to leave, or open **Zoom** on their **Profile** and select **Leave**. |

For the exact routes, permissions, and limits, see the [Zoom reference](../reference/zoom.md).
