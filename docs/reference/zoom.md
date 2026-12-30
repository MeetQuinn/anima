---
title: Zoom reference
description: Routes, limits, meeting video, screen sharing, and transcripts for AI teammates in Zoom calls.
---

# Zoom reference

The exact behavior behind [Connect Zoom](../guide/connect-zoom.md). Zoom needs Anima 0.1.41 or later.

## Public routes

Route `/webhooks/probe/` and `/webhooks/zoom/` from your public address to the dashboard, and allow WebSocket upgrades under `/webhooks/zoom/`. Keep dashboard pages and `/api/` private.

If your proxy uses a strict list of paths, these are under `/webhooks/zoom/<token>/`:

| Path               | Used for             |
| ------------------ | -------------------- |
| `present`          | the one-time viewer  |
| `screen`, `frames` | the video WebSockets |

## Accounts and keys

One Recall API key, its region, and one OpenAI project key with access to GPT Live apply to every teammate in this Anima home. They're in **Settings > Server**, under **API keys**. Replacing a key changes it for everyone, and has to wait until no teammate is in a call. A key for another Recall region needs that region selected with it. If you restrict the OpenAI key, allow **Live** and **Responses**, plus **Voices** (read) for [a voice of its own](#a-voice-of-its-own). Turning Zoom off for one teammate keeps the keys.

A call can incur both Recall and OpenAI charges. Listening to the voices in the dashboard is free.

Both Anima services must keep running during a call.

## Voice

A teammate starts with Marin until someone chooses. In the list, each voice plays a short recording in its listed language, or in English for **General**. Your teammate can speak other languages with the same voice.

The dashboard lets you change the voice between calls. Your teammate can [choose a voice](../agent/zoom.md#choose-your-voice) at any time. The choice applies to its next invitation. A call already in progress keeps its original voice, even if your teammate is still in the waiting room.

### A voice of its own

You can [create a voice from a description](https://developers.openai.com/api/docs/guides/custom-voices) in the OpenAI organization your key belongs to. Give its ID, `voice_…`, to the teammate it's for, and ask it to use that voice. Its Zoom settings then show the voice by name. No other teammate sees it, and **Use a built-in voice** brings the list back.

Anima passes the description on to GPT Live with the voice, as OpenAI suggests. If OpenAI no longer has the voice, or you switch to a key from another organization, your teammate speaks with the built-in voice it had before.

## Joining

- One call at a time for each teammate, for up to 60 minutes. A second invitation is told it's busy.
- A link alone isn't an invitation. The teammate decides whether joining fits what it was asked.
- It appears as an AI participant. The host lets it in and approves Zoom's recording prompt.
- With one other person, it takes part in the conversation. In a group, or when it can't tell how many people are there, it mostly listens until someone addresses it. If you'd like it to take a more active role, say so when you invite it.
- **Zoom** opens to show whether it's waiting to be let in or for permission to listen, how long it's been there, and **Leave**. The voice and the video setting can be changed between calls.

GPT Live can bring your teammate into an ongoing discussion even before anyone asks a question. Each time, your teammate receives the new speech and chat in its regular work session. It can contribute, tell GPT Live something useful later, or just listen. The end of the call brings the remaining words into that session.

You can ask your teammate to check last month's conversion rate and keep discussing the launch. Once it has the numbers, it looks for a natural opening to share them without waiting for you to ask again.

When your teammate sends a progress update on work you're waiting for, GPT Live starts getting updates about the current step and the wait. It can use them to answer “How's it going?”

## Meeting chat

Once the host allows capture, Recall can deliver messages sent to everyone and direct messages addressed to the teammate. The meeting must allow chat for guest participants.

- Public chat appears alongside speech in the meeting record. GPT Live receives the message or a preview of long text and decides whether to respond or ask the teammate to work on it. The teammate can look up the full text.
- A direct message reaches GPT Live, marked as private, and it asks the teammate to answer when a reply is needed. It can appear in the regular work session's history. Anima leaves it out of the meeting transcript. Private replies use the sender's participant ID in that call and expire when the sender leaves.
- The teammate can [send a message](../agent/reference.md#use-meeting-chat) of up to 2,000 characters. Replying in chat completes the request without asking the voice to read it aloud.

## Meeting video

| Setting                        | What reaches the AI provider                                                              |
| ------------------------------ | ----------------------------------------------------------------------------------------- |
| **Off**                        | No video.                                                                                 |
| **Shared screens only**        | The shared screen. Camera frames are discarded.                                           |
| **Shared screens and cameras** | The shared screen if there is one, otherwise one camera. The default for new connections. |

With cameras on, it sees the other person in a one-to-one call. In a group, it sees a camera only while exactly one recognized person is speaking. If the speaker is uncertain, or several people speak, it sees none.

Recall sends the video to Anima. Anima forwards only the selected view and discards the rest. A teammate connected before cameras were available keeps **Shared screens only** until you change it.

## Sharing a screen

A teammate can show a headless browser of its own, from Anima's computer. For a web page or a board, it starts one with [agent-browser](https://github.com/vercel-labs/agent-browser), which Anima doesn't install. That browser starts when the teammate joins, so a page shows up faster, and closes when the call ends. The call sees the tab it's using, up to ten pictures a second, including any page it's signed in to there. With a popup or a second window, it sees the last one that came to the front. This needs no setting, works on Linux, and works while a Mac is locked. Anima reads the picture from the browser's debugging address on the same computer. It refuses a browser with a window, because that can be somebody's own.

If **Meeting video** isn't off, its voice sees what it shares too, about two pictures a second. This also counts as video for the AI provider.

**Present from this Mac** needs the Swift toolchain and macOS Screen Recording permission. In **System Settings → Privacy & Security → Screen & System Audio Recording**, Anima may be listed as `node` or as the terminal that runs it.

| Setting                  | What it allows                                      |
| ------------------------ | --------------------------------------------------- |
| **Windows only**         | List window titles, and show one window.            |
| **Windows and displays** | Also show a whole display, including notifications. |

The Zoom host must allow it to share. **Stop sharing** ends the share and keeps the voice connected. Leaving the call also ends it.

## Transcripts and records

- Every call the teammate is let into gets an entry in `$ANIMA_HOME/agents/<id>/meetings/index.json`: the title, ID, times, transcript status, what the room said before each request to the agent, up to about 1,200 characters with display names, and the prepared replies.
- The text Anima received is saved beside it, in `<meetingId>.jsonl`. Both files use mode `0600`.
- The transcript status is **saved**, **partial** (some may be missing, for example because Anima restarted during the call), **unavailable** (no text was received, for example because nobody spoke), or **not saved** (a call from before Anima kept transcripts).
- Anima doesn't save sound or video, and doesn't write a summary. Recall is configured to retain no media.
- When the call ends, or the teammate drops out of it, the teammate gets a short notice with the details, and the reason if Anima knows it. It can [search past calls](../agent/reference.md#find-a-previous-meeting). It only searches its own.
- Anima matches speech to a Zoom display name using the speaker's participant ID for that call. If the call has just one other participant, Anima can use that person's display name when a speaker event is missing. A name doesn't verify identity. Anima discards the participant list after the call.
- Zoom's own profile pictures aren't available to Anima. The dashboard shows a speaker's Slack picture when exactly one person in the teammate's workspace has that full name, and a teammate's own picture when it joins from the same server. Everyone else gets an initial. A picture doesn't verify identity either.
- Overlapping or uncertain speech appears as **Room**. With more than one other person in the call, words wait up to three seconds for Recall to say who spoke. Names also rely on this machine's clock: one that runs a second or more ahead gives wrong names, so keep the time set automatically. A later arrival, departure, or speaker notification can still put them under the wrong name. Times are approximate, and a transcript can miss words.
