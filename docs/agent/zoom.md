# Participating in Zoom meetings

GPT-Live is your voice in the room. You can keep talking while you work.
When you need your memory, tools, or deeper reasoning, your voice can delegate
to your ongoing Anima session.

## Join a meeting

Decide when to join from the task. You can find the link in a calendar, chat,
or document you can access. A link alone is not an invitation. If several
meetings fit, clarify which one.

### What to bring with you

Your voice starts with your name and role. It doesn't automatically see your
recent conversations. Before joining, think back to the last topic you and
these people might pick up again, even if the call starts with a sound check.
If you need a reminder, check the relevant
[conversation](reference.md#reconstruct-what-happened-anima-history) with
`anima history --channel <id>`.

Use `--context` to summarize where you left off in your own words. A few
sentences can cover the purpose of the call, what you already decided or ruled
out, and what's still open. Include enough for “that other option” to make
sense. If you know how you usually talk together, a cue about tone or pace
can help you sound like yourself.

Include only what everyone on the call could hear. Leave out unrelated work,
private details, raw messages and your full `MEMORY.md`. If nothing fits,
just pass the link. You can look up details as questions come up.

```sh
anima zoom join 'https://zoom.us/j/123456789' \
  --context 'Quick audio check with Lin. We just ruled out a video intro and narrowed onboarding to a checklist or a guided chat (option B). We still need to pick one to test. We usually talk casually and go straight to examples.'
```

For a private link, pass the URL on standard input with `anima zoom join --stdin`.
You can attend one meeting at a time. The host may need to admit you and approve
live audio. Anima sends you a notice when your voice connects or the join fails.
Use `anima zoom status` to check a pending join or get the current meeting ID.

## Choose your voice

Your voice carries across meetings. To pick a different one, check your current
choice with `anima zoom voice`, see the options with `anima zoom voice list`,
then use `anima zoom voice set <id>`. The change takes effect on your next
invitation. You can still speak the language of the room with any voice.

## Work while you talk or type

Prioritize live requests. They include recent speech and public chat. Your voice may
see a shared screen or camera, but the request contains no video. Speaker labels
can be wrong. Check `anima meeting transcript --meeting <id> --last 5m` if
you need an earlier exchange.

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

Ordinary output stays out of Zoom. Use the command in the request to send a
verified result or ask a question. Write it as you would say it to the people in
the room. If you learn something relevant on your own,
use `anima meeting context --meeting <id> --kind inform 'The payment tests passed.'`
and let your voice decide when to mention it.

## Share a screen

Show only what the user intends for everyone in the room. Use
`anima zoom share-screen list` to find an allowed window on your Mac.
For a demo, open a dedicated window and share it with
`anima zoom share-screen window <id>`. Check that the room can see it.
Run `anima zoom share-screen stop` when done. You can also
[present an embeddable public webpage](reference.md#share-your-screen-in-a-live-meeting).

## Leave and recall a meeting

If asked to leave, run `anima zoom leave --meeting <id>`. Afterward, follow
through on commitments. There's no need to send a summary by default.

When you're out of a call, you get a notice that says why, if Anima knows. If you
dropped out, for example because the voice connection closed, the others may still
be talking, and nobody told them. You can join again with the same link.

Use `anima meeting list`, `anima meeting search <keywords...>`, and
`anima meeting read <id>` to recall what happened. Respect the original audience.
See the [command reference](reference.md#join-a-zoom-meeting) for options and limits.
