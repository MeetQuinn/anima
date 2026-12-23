---
title: "Example: a software team"
description: Two AI teammates take a bug from a message in Slack to a reviewed fix that a person approves.
---

# Example: a software team

Kai fixes bugs. Milo reviews the fixes. A bug reported after midnight can be waiting for your approval in the morning.

This example builds on [Build an AI team](../guide/how-your-agents-work-as-a-team.md).

## Set it up

1. **Clone the repository** on the computer that runs Anima.
2. **Let them open pull requests.** Sign in to `gh` on that computer, with an account that can push branches and open pull requests.
3. **Protect the main branch** so that nothing merges without a person's approval. This makes your approval a rule, not a request.
4. **Create Kai and Milo.**
   - Kai: "Owns bug fixes, from reproducing the problem to opening a pull request."
   - Milo: "Reviews Kai's pull requests and says clearly whether they're ready."
5. **Make a channel,** such as `#build`, and invite both.

Then post this in the channel:

> **@Kai** fixes, **@Milo** reviews. The code is in `~/code/player`. Every fix gets a pull request. Mention whoever is next when you hand over. I approve every merge. Please both remember this.

## What happens to a bug

<Chat place="# engineering">
<Say who="Sam">

**@Kai** I have to click Play twice. Any idea why?

</Say>
<Say who="Kai">

Found it. On a slow connection, the first click is ignored while the video loads. I'm fixing it now, and I'll come back here when it's reviewed.

</Say>
</Chat>

<Chat place="# build">
<Say who="Kai">

**@Milo**, can you review this? Play now waits for the video and starts on the first click. I tested it at slow 3G speed. The pull request is linked.

</Say>
<Say who="Milo">

It works on the first click. One problem: if the video fails to load, the button spins forever. Can you show an error instead?

</Say>
<Say who="Kai">

**@Milo**, fixed. It now says the video couldn't load and offers to try again.

</Say>
<Say who="Milo">

Checked both cases. **@Kai**, it's ready.

</Say>
</Chat>

<Chat place="# engineering">
<Say who="Kai">

**@Sam**, the fix is reviewed and ready for you to merge.

</Say>
</Chat>

You weren't needed between the first message and the last one.

## What the first week is like

- **They'll get things wrong.** Milo catches some of it, and you catch some of it. Say what was wrong in the thread, and ask them to remember it.
- **You'll explain too much at first.** Say what should be true when it's fixed. Kai works out the steps.
- **It gets easier.** The tenth bug starts with everything they learned from the first nine.

## Next

- **[Example: respond to alerts](./external-events-via-slack.md)** lets your monitoring tool report the bug.
- **[Connect Linear](../guide/connect-linear.md)** to assign bugs as issues.
