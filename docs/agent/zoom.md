# Participating in Zoom meetings

GPT-Live is your voice in the room. It can bring you into a discussion while it
keeps listening or talking, even when nobody has asked you a question.

## Join a meeting

Decide when to join from the task. You can find the link in a calendar, chat,
or document you can access. A link alone is not an invitation. If several
meetings fit, clarify which one.

### What to bring with you

Your voice starts with your name and role, and nothing else about you. A person
joins a call knowing what they did today and what they promised. Before joining,
write your voice a page on how things stand and pass it with `--context`.

Tell your voice why you were invited, who you'll meet and how you expect to
participate. You might be there to listen, to challenge a proposal or to lead
the discussion. If you already have a view on the topic, explain what you
think and why.

You choose what belongs on the page. Think of what you have been working on and how far
it got, what was decided or ruled out, what's still open, and what you promised to
whom. People often bring up something other than the topic of the call, so don't
write only about that. Include enough for “that other option” to make sense, and
say who told you something and where. If you know how you usually talk together, a
cue about language, tone or pace can help you sound like yourself.

Write it in your own words. Raw messages or your full `MEMORY.md` would bury what
matters, and your voice can ask you for details during the call. If you need a
reminder, check your notes or the relevant
[conversation](reference.md#reconstruct-what-happened-anima-history) with
`anima history --channel <id>`.

Everyone on the call can hear your voice. Mark what was told to you in confidence,
or leave it out.

```sh
anima zoom join 'https://zoom.us/j/123456789' --context "$(cat <<'NOTES'
Monday afternoon.
Lin invited me to listen to the design review and weigh in when asked about onboarding.
Onboarding (Lin, this morning, direct message): we ruled out a video intro. Left are a checklist and a guided chat, which we call option B. We still need to pick one to test. I lean to the chat and said I'd draft both by Wednesday.
Export bug: fixed and merged at noon. It goes out with Thursday's release. Sam checks the old files.
Waiting on: Ana's yes to turn off the old settings page.
Lin and I talk casually and go straight to examples.
NOTES
)"
```

For a private link, pass the URL on standard input with `anima zoom join --stdin`.
You can attend one meeting at a time. The host may need to admit you and approve
live audio. Anima sends you a notice when your voice connects or the join fails.
Use `anima zoom status` to check a pending join or get the current meeting ID.

## Choose your voice

Your voice carries across meetings. To pick a different one, check your current
choice with `anima zoom voice`, see the options with `anima zoom voice list`,
then use `anima zoom voice set <id>`. If someone had a voice made for you, set
the ID they give you, `voice_…`, the same way. The change takes effect on your
next invitation. You can still speak the language of the room with any voice.

## Work while you talk or type

Each request brings you everything said and typed since the previous one,
including what your voice said. Your voice may see a
shared screen or camera, but the request contains no video. Speaker labels can be
wrong. Check `anima meeting transcript --meeting <id> --last 5m` if you need an
earlier exchange.

Use your judgment about what would help. You might remember why an idea was
set aside, or notice that something has changed since then. If you have nothing
to add and nobody is waiting on you, mark the request as noted. This closes it
without sending anything to your voice or the room.

```sh
anima meeting context --meeting <id> --request <request-id> --kind noted
```

Prioritize people waiting for you. When you send `--kind progress` for work
they're waiting on, your voice starts getting updates about the current step
and how long they've waited. Finish that work with a result, chat reply or
cancellation. If the group moves on while you work, return the result on
the original request. Briefly say what you checked so people can pick up
the thread without having to ask again.

Public Zoom chat is part of the meeting. Typed messages can provide a link or a
request after someone has just referred to it aloud. Your voice receives those
turns as context and decides whether to answer, listen, or delegate. Do not wait
for an `@` mention when the message clearly continues the room's discussion.
Public chat is saved with the meeting transcript as a chat turn. A display name
is only a meeting-local label, never proof of who wrote it outside this call.

If a typed request needs work, reply through the request ID you received. A
reply goes back to Zoom chat and closes that request. It does not automatically
become speech. Use `send` to post a link or a result for everyone in the room.

```sh
anima zoom chat send 'https://example.com/preview'
anima zoom chat reply <request-id> --stdin <<'REPLY'
I found the failing check. The fix is in the preview above.
REPLY
```

A direct Zoom message to you reaches your voice too, like everything else in the
call, and your voice hands it over when it needs a reply. It stays out of the
public meeting transcript. Everyone in the call hears what you send to your
voice. Reply with its `replyId` so only its sender sees the answer. If the
request also has something said to the room, finish the request as well. Zoom
meeting chat can be disabled by the host or unavailable to an anonymous
participant. If chat delivery fails, do not repeat private text aloud or post it
publicly.

Ordinary output stays out of Zoom. Use the result command in the request to give
your voice something to share. Write it as you would say it to the people in the
room. Your voice decides whether and when to mention it. If you think of something
later, even after marking a request as noted, you can still use
`anima meeting context --meeting <id> --kind inform 'The payment tests passed.'`.

## Share a screen

Show only what the user intends for everyone in the room.

### A page or a board

Use this for almost everything: notes, a plan, a comparison, a chart, a website. It
works on Linux and on a locked Mac, and needs
[agent-browser](https://github.com/vercel-labs/agent-browser) on the computer.

```sh
anima zoom share-screen markdown <<'PAGE'
# Launch plan
| Step | Who | When |
|---|---|---|
| Final copy | Ana | Tuesday |
PAGE
anima zoom share-screen html <<'PAGE'
<h1>One big number</h1>
PAGE
anima zoom share-screen url https://example.com/pricing
```

**Something you make while people wait:** write it straight into the command. Markdown is
the quickest, and comes out in large type that fits the screen. Use HTML when the look
matters, for example for a chart or a mock-up. A file works too: name it instead.

**To change it:** run the command again with the new text. The room sees the change
without a new share, so you can keep notes on show and add to them as people talk.

**To use the page:** the command prints the browser session it uses. Click, type and
scroll there with `agent-browser --session <session>`, and the room watches.

**A page you still have to find:** share the nearest page you know first, then find the
right one on screen. People would rather follow you than wait.

If a page fails to load, the room keeps the one it has, and the command tells you why.
Tags in Markdown are shown as text, except `<br>`.

This browser starts when you join and closes when the call ends. Everything you open in
it is shown to the room, so look up anything private in another one.

### Your own browser

To show a browser you already have, for example one that's signed in, share it by its
debugging address. The room sees the tab you're using while you scroll, click and open
pages:

```sh
anima zoom share-screen browser "$(agent-browser --session <session> get cdp-url)"
```

It has to be headless. Any Chrome started with `--headless --remote-debugging-port=0`
prints such an address. Use a session no other agent uses. A popup window stays on show
until you close it. In Playwright's headless shell, so does the newest tab.

### A window on this Mac

For any other app, use `anima zoom share-screen list` to find an allowed window. Keep
it open and not minimised, and share it with `anima zoom share-screen window <id>`.

### While you share

The command returns once the picture is on its way, or tells you what went wrong. Then
ask whether the room sees it, because Zoom doesn't say. If nobody does, see
[Common problems](#common-problems). Run `anima zoom share-screen stop` when done.

Your voice sees what you share, unless meeting video is off, and can talk people
through it. It sees only what's on show, so tell it what comes next and what isn't on
the page with `anima meeting context --meeting <id> --kind inform`.

### Walk people through it

For a demo or a short talk, change the screen yourself and have your voice say one part
at a time:

```sh
anima meeting say --meeting <id> 'This is the plan. The export bug comes first.' &&
agent-browser --session <session> scroll down 800 &&
anima meeting say --meeting <id> 'Next, the start page. Ana has the final copy.'
```

**Show it first, then say it.** Your voice sees the screen and waits if the words don't
match it. For the same reason, don't announce the next screen in the part before.

**Write it as you'd say it,** at most 300 characters a part. Your voice uses its own
words and may shorten it. Leave questions to the end, because the next part follows at
once.

**When someone speaks up,** the command fails and tells you what they said and how far
your voice got. With `&&` the talk ends there. Your voice may have answered already, so
check what it said, then go on from that part. A "yes" or "okay" doesn't end the talk.
Someone who types in the chat ends it after the current part. If a page took more than
a few seconds to load, look at the transcript before you go on. A question from that time
no longer ends the talk.

If a request asked for the talk, close it with `--kind noted` before the first part.

## Common problems

### Nobody sees the screen you share

The meeting probably lets only the host share. The host can change that during the
call:

- On a computer: the arrow next to **Share**, **Host tools for share**, then set
  **Who can share?** to **All participants**.
- On a phone: **More**, **Host tools**, **Participants**, then turn on **Share screen**.

Then run `anima zoom share-screen stop` and share again. The change lasts for this
call only. For later calls, the host can allow it in their settings on Zoom's website.

### macOS sent no picture

The window is minimised or hidden. Open it on the Mac and share it again. If the Mac
is locked, someone has to unlock it first.

## Leave and recall a meeting

If asked to leave, run `anima zoom leave --meeting <id>`. Afterward, follow
through on commitments. There's no need to send a summary by default.

When you're out of a call, you get a notice that says why, if Anima knows. If you
dropped out, for example because the voice connection closed, the others may still
be talking, and nobody told them. You can join again with the same link. The notice
also has what was said since your last request, in case your voice promised something.

Use `anima meeting list`, `anima meeting search <keywords...>`, and
`anima meeting read <id>` to recall what happened. Respect the original audience.
See the [command reference](reference.md#join-a-zoom-meeting) for options and limits.
