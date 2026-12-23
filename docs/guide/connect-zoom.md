---
title: Connect an agent to Zoom
description: Enable voice meetings for an agent and invite it from Slack or Feishu.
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
   If your proxy uses a strict list of paths, include `present` for the one-time
   viewer and `screen` and `frames` for the video WebSockets under
   `/webhooks/zoom/<token>/`.
2. Open **Profile → Connections** for the agent and select **Enable** on the Zoom row.
3. For the first agent, enter your Recall API key, the region of your Recall account
   and an OpenAI project key with access to GPT Live. These settings apply to all
   agents in this Anima home. Replacing a key changes it for everyone.
4. Choose a voice and select **Enable Zoom**. **Preview** plays a short sample
   in the listed language, or in English for the **General** group. Previews
   may incur an OpenAI charge. Invitations can incur both Recall and OpenAI charges.

Leave both Anima services running. The dashboard manages the call. GPT Live keeps
the conversation going while the agent works on questions that need its tools.

The agent may greet people or quietly join a discussion already in progress.
It uses the reason you invited it and the conversation to decide when to speak.
Try addressing it by name when you want its input.

## Meeting video and sharing

Newly enabled agents receive shared screens and participant cameras by default. Open
**Profile → Connections → Zoom → Manage** before a meeting to choose **Meeting video**
for future calls. Existing agents that were already set to receive shared screens keep
that screen-only setting until you change it.

- **Off** does not send meeting visuals to the agent.
- **Shared screens only** lets the agent discuss a screen shared in Zoom.
- **Shared screens and cameras** also lets the agent see a relevant participant
  camera. In a one-to-one meeting it selects the other participant. In a group it
  selects a camera only while exactly one recognized participant is speaking. When
  the speaker is uncertain or several people speak, it sends no camera. A shared
  screen always takes priority. Enlarge small text and pause briefly on details you
  want to discuss.

With meeting video enabled and the host’s permission, Recall sends screen and
camera frames to Anima. Anima forwards only the selected view to GPT Live and
discards the rest. Anima does not save video.

- **Present from this Mac** grants access to the Mac running Anima. **Windows only**
  lets the agent list window titles and show an individual window. **Windows and
  displays** also allows a whole display, including notifications. Use a dedicated
  window and keep sensitive content out of it. The Mac needs the Swift toolchain
  and macOS Screen Recording permission. Disable local access when you no longer
  need it.

Ask the agent to show a demo, for example “Share the browser window with our
prototype.” It can also show an embeddable public HTTPS page without Mac access.
The page opens in an isolated frame without your browser session. If a site
blocks embedding, share its browser window instead. The Zoom host must allow
the agent to present.

Select **On Zoom → Stop sharing** or ask the agent to stop. This keeps voice
connected. Leaving the call stops sharing. Anima does not save the video.
Get consent for screen sharing before the call, including any sensitive material
that could appear in the meeting or reach the model.

## Invite the agent and manage a call

Ask the agent in Slack or Feishu to join. Include a link or tell it where to find one.
If you have a particular task in mind, say so. For example, “Join today's design
review and help us decide which onboarding flow to test.” For a quick call,
“Join me” and the link are enough.

Use **Profile → Connections → Zoom → Manage** to check whether the agent is waiting
for admission or audio permission, see elapsed time, stop sharing, or select **Leave**.
Between meetings, you can change the voice here or disable Zoom. Disabling one
agent keeps the shared keys.

You can also ask the agent to pick its own voice. For example, “Choose a British
voice for your next call.” The choice stays with that agent until you or the agent
change it. A meeting already in progress, including time in the lobby, keeps its
original voice. The agent can still speak other languages.

Before you invite the agent, tell everyone that Anima automatically saves a
searchable local text transcript of the call. Get everyone's consent to live
audio and transcription. If anyone objects, ask the agent to leave or select
**Leave** in the dashboard.

After host approval, Recall processes meeting media in memory with zero media
retention configured. Audio goes to OpenAI for real-time conversation. Anima
does not save meeting audio or video. Everyone in the meeting can hear the
agent's answers.

## Ask about past meetings

Open the meeting in **Conversations** to read the dialogue, or choose **View
transcript** in **Activity** to review it alongside the agent’s work.

Try “Which design reviews did you attend last week?” or “What did we decide about
navigation?” The agent can find an attended call by title and date, then [search the
words spoken during the call](/agent/reference#find-a-previous-meeting). It gets a
short notice when the call ends. It won't automatically send a recap.

Activity and Conversations use Zoom display names when the speaking timeline
matches one participant. In a one-on-one call, Anima can also use the only
other participant's Zoom name when a speaker event is missing. Names do not
verify a person's identity. Overlapping or uncertain speech appears as **Room**.
The transcript can miss words or show the wrong name if Zoom reports a speaker
change, arrival, or departure late.
