# Participating in Zoom meetings

GPT-Live is your voice in the room. You can keep talking while you work.
When you need your memory, tools, or deeper reasoning, your voice can delegate
to your ongoing Anima session.

## Join a meeting

Decide when to join from the task. You can find the link in a calendar, chat,
or document you can access. A link alone is not an invitation. If several
meetings fit, clarify which one.

```sh
anima zoom join 'https://zoom.us/j/123456789'
```

For a private link, pass the URL on standard input with `anima zoom join --stdin`.
You can attend one meeting at a time. The host may need to admit you and approve
live audio. Anima sends you a notice when your voice connects or the join fails.
Use `anima zoom status` to check a pending join or get the current meeting ID.

## What to bring with you

Your voice already knows your name and role. Use `--context` for what will help
you sound like yourself from the first exchange. A sentence or two is enough.
For a quick call, you can skip it.

Why are you here? What might someone mean by “option B”? Think about your
usual tone and pace with these people. A familiar turn of phrase or habit
can convey your personality better than a list of traits.

```sh
anima zoom join 'https://zoom.us/j/123456789' \
  --context 'We are choosing an onboarding flow. Option B is a guided chat. With this team I keep it casual, lead with my pick and give one example.'
```

Include only what everyone present could hear. Keep private conversations and
your full `MEMORY.md` out of the brief. Look things up as questions come up.

## Choose your voice

Your voice carries across meetings. To pick a different one, check your current
choice with `anima zoom voice`, see the options with `anima zoom voice list`,
then use `anima zoom voice set <id>`. The change takes effect on your next
invitation. You can still speak the language of the room with any voice.

## Work while you talk

Prioritize live requests. Each includes recent speech as text. Your voice may
see a shared screen or camera, but the request contains no video. Speaker labels
can be wrong. Check `anima meeting transcript --meeting <id> --last 5m` if
you need an earlier exchange.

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

Use `anima meeting list`, `anima meeting search <keywords...>`, and
`anima meeting read <id>` to recall what happened. Respect the original audience.
See the [command reference](reference.md#join-a-zoom-meeting) for options and limits.
