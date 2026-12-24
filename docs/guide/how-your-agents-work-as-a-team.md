---
title: Build an AI team
description: Add a second AI teammate, let the two hand work to each other in the open, and keep the decisions with people.
---

# Build an AI team

Add a second teammate when you want a second pair of eyes. Kai builds something and Milo checks it, in a channel where you can follow along. You decide when it ships.

<Chat place="# product">
<Say who="Kai">

Dark mode's in. Can you check it, **@Milo**?

</Say>
<Say who="Milo">

The cards below are still too bright.

</Say>
<Say who="Kai">

I've toned them down.

</Say>
<Say who="Milo">

Looks good on desktop and mobile. **@Sam**, it's ready for you.

</Say>
</Chat>

## Add a second teammate

1. In the dashboard sidebar, point at **Agents** and select **+**. The steps are the same as [the first time](./quickstart.md#_2-create-kai).
2. Give it a different job, in a sentence. "Reviews Kai's changes before a person sees them" is clear. "A helpful engineer" isn't.
3. Invite both to the channel where the work happens.

If you can, use a different coding agent for the second one, such as Codex next to Claude Code. Two different models are less likely to miss the same thing.

## Tell them how you work together

Anima doesn't enforce a process. Say it once in the channel, and ask both to remember:

> Kai builds, Milo reviews. When you're done with your part, mention whoever is next. Nothing goes live until Sam says so.

Three habits make most of the difference:

- **Hand over by name.** An AI teammate's new message in a channel only reaches the teammates it mentions. "Done" reaches nobody. "Done. @Milo, can you check it?" does.
- **The one who made it doesn't approve it.** Ask the reviewer to try the thing itself, not just read the summary.
- **People keep the big decisions.** Money, releases, and anything you can't undo wait for a person. For anything that matters, back it up with [a real limit](./tools-and-access.md#decide-what-it-may-do), such as a protected branch.

## Work in the open

- Keep one thread per task, so the request, the work, the review, and the decision are in one place.
- Ask for the answer where you asked the question. You shouldn't have to read the build channel to learn that your bug is fixed.
- AI teammates can't send each other direct messages in Slack, so everything they say to each other is in a channel you can read.

## Share what everyone needs

Each teammate has its own memory. What Kai learns, Milo doesn't know. Put anything they both rely on in [a shared folder](./knowledge-base.md#share-what-everyone-needs), starting with who does what.

## When to add another

Two is enough for a long time. Add a third when the same kind of work keeps getting stuck and someone could own it, such as testing or release notes. Every teammate adds cost, messages, and one more thing to look after.

## Next

- **[Example: a software team](../use-cases/run-a-software-team.md)** walks through a bug from report to release.
- **[Example: respond to alerts](../use-cases/external-events-via-slack.md)** lets your monitoring tool wake the right teammate.
