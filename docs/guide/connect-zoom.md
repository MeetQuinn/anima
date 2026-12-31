---
title: Connect Zoom
description: Invite an AI teammate to a Zoom call, choose what it can see, and find what was said afterwards.
---

<Meet art="call-team.webp" class="photo">

# Connect Zoom

Invite your AI teammate to a call. It listens, answers when it's asked, and knows what you've talked about in Slack and Linear.

</Meet>

## Before you start

- **Anima 0.1.41 or later.** [How to update](./updating-anima.md).
- **A public web address for Anima.** [How to get one](./remote-access.md#give-anima-a-public-address).
- **A [Recall](https://www.recall.ai/) account and API key.** Recall connects your teammate to the call.
- **An OpenAI API key** with access to GPT Live, which gives your teammate its voice.

Both services charge for calls.

## Connect

1. Open your teammate in the dashboard and select **Profile**. Under **Connections**, select **Zoom**.
2. The first time, enter your Recall key, its region, and your OpenAI key. Every teammate uses the same keys, so you only do this once. You can change them later in **Settings > Server**, under **API keys**.
3. Choose a voice. Select the play button beside a name to hear it, then select the name to use it.
4. Select **Enable Zoom**.

You can also ask your teammate to choose its own voice. Try “Pick a British voice for your next call.” It keeps that voice until you or your teammate change it.

Want one that's only theirs? [Create a voice from a description](https://platform.openai.com/audio/voices/edit) with OpenAI. Then ask your teammate to use it: “Your Zoom voice is `voice_…`.” [How that works](../reference/zoom.md#a-voice-of-its-own).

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
Anima saves what people say and the messages they send to everyone in the call on your computer. Tell people before your teammate joins, and make sure they agree. If anyone doesn't, ask it to leave.
:::

## Use meeting chat

Say “Kai, can you check the link I'm about to share?” and paste the link into Zoom chat. You can also type a question without speaking or using an @ mention. Ask for a link or an exact number in chat so you can copy it.

A direct message to your teammate stays out of the meeting transcript, and it can reply privately while you're both in the call. Its voice knows about the message too. The host's chat settings may restrict who can send or receive messages.

## Choose what it can see

Open **Zoom** on their **Profile** before the call and set **Meeting video**:

- **Off.** It can still hear you and read meeting chat, but its voice doesn't see what it shares.
- **Shared screens only.** It can talk about what someone is sharing.
- **Shared screens and cameras.** It can also see the person who's speaking. This is the default.

Anima doesn't save video or sound.

## Let it share its screen

Ask your teammate to show you what it's talking about. The host has to allow it to share. To stop, ask it, or select **Stop sharing** in the dashboard.

It can show a web page, or put up a board with notes, a plan or a chart, and change it while you talk. There's no setting to turn on. Ask: "Put what we agreed on the screen." You see the page while it scrolls and clicks. It uses a browser of its own, so it can't see or show yours this way.

It can also walk you through something from start to end. Ask: "Take me through our homepage." It talks while the page moves. Speak up at any time, and it stops to listen.

Boards and web pages need Anima 0.1.42 or later, and [agent-browser](https://github.com/vercel-labs/agent-browser) on the computer that runs Anima. If it's missing, your teammate can install it.

To let it show windows from the computer that runs Anima, turn on **Present from this Mac**.

- **Windows only** lets it show one window at a time, and see the names of the others.
- **Windows and displays** also lets it show a whole screen, including your notifications.

Then ask: "Share the Figma window."

## After the call

Ask “What did we decide about navigation?” Your teammate can find past calls by name, date, spoken words or public chat text. Open **Channels** in the dashboard to read the conversation. Messages marked **Chat** appear alongside the spoken words.

If Anima can't tell who spoke, you'll see **Room**. A transcript can miss words or put them under the wrong name, so check before you quote someone. **Partial conversation** means some of it may be missing, for example because Anima restarted. **Conversation unavailable** means it received no speech or public chat.

## If something's not right

| What you see                 | What to do                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------- |
| It says it's busy            | It's in another call. It can only join one at a time.                        |
| It joined but doesn't answer | Check that you approved the recording request in Zoom, then say its name.    |
| It dropped out of the call   | Ask it why, and send it the link again if you still need it.                 |
| You want it out of the call  | Ask it to leave, or open **Zoom** on their **Profile** and select **Leave**. |

For the exact routes, permissions, and limits, see the [Zoom reference](../reference/zoom.md).
