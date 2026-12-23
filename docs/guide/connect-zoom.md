---
title: Connect an agent to Zoom
description: Enable voice meetings for an agent and invite it from Slack, Feishu or the dashboard.
---

# Connect an agent to Zoom

**Preview.** Zoom calls are available on the [canary release](../deployment.md#select-a-release-target). The default installer uses the stable release.

Ask your agent to join a meeting. You can share a link or ask the agent to find it,
for example “Nora, find today's design review in the team calendar and join it.”
The agent decides whether joining fits the current work. It appears in Zoom as an AI
participant. Admit it and approve the recording prompt to start the conversation.

Each agent can attend one meeting at a time, for up to 60 minutes. Someone who sends
a second invitation will hear that the agent is busy. A shared link on its own
doesn't invite the agent.

## Enable Zoom

1. In **Settings → Server**, save your public HTTPS address. Route
   `/webhooks/probe/` and `/webhooks/zoom/` to the Anima dashboard. Allow WebSocket
   upgrades under `/webhooks/zoom/`. Keep dashboard pages and `/api/` private.
2. Open **Profile → Connections** for the agent and select **Enable** on the Zoom row.
3. For the first agent, enter your Recall API key, the region of your Recall account
   and an OpenAI project key with access to GPT Live. These settings apply to all
   agents in this Anima home. Replacing a key changes it for everyone.
4. Choose a voice and select **Enable Zoom**. You can preview a voice with a short
   paid request to OpenAI. Inviting an agent can incur both Recall and OpenAI charges.

Leave both Anima services running. The dashboard manages the call. GPT Live keeps
the conversation going while the agent works on questions that need its tools.

The agent listens first. It may greet people who seem to be waiting for it or
quietly join a discussion already in progress. With one other participant, it
can respond conversationally. In a group or when the participant count is
unknown, it listens by default. Try addressing it by name when you want it to
speak.

## Run a test

In **Profile → Connections → Zoom → Manage**, paste your link under **Test a meeting**
and select **Invite**. You may add a title and a short briefing for the agent. Use
**Manage** to check whether the agent is waiting for admission or permission, see
elapsed time, or select **Leave**. Once it leaves, you can change its voice or disable
Zoom. Disabling one agent keeps the shared keys.

Get everyone's consent before inviting the agent. Recall processes meeting audio
with zero media retention configured. Audio goes to OpenAI for real-time conversation.
Short excerpts sent to the agent for further work can enter its regular history.
Treat answers spoken in the meeting as visible to everyone there.

### Optional local transcript

Expand **Optional meeting details** to save text for that call. The box starts
unchecked. Select it only when every participant agrees. The agent’s Zoom tile
shows that Anima saves the transcript locally. The agent is also asked to
mention this the first time it speaks. Your agent can search
the transcript during and after the call. Anima does not save meeting audio
or video. Leaving the box clear keeps full transcript saving and live lookup off.

## Ask about past meetings

Try “Which design reviews did you attend last week?” or “What did we decide about
navigation?” The agent can find an attended call by title and date. When you saved
text, it can also [search the words spoken during the call](/agent/reference#find-a-previous-meeting).
It gets a short notice when the call ends. It won't automatically send a recap.

The transcript separates your agent from the rest of the room. Other participants
share one audio stream. Transcription can miss words, timing is approximate, and
an interrupted call can have a partial record.
