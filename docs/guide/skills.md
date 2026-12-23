---
title: Give your teammate a skill
description: Write a job down once, or install one someone else wrote, so an AI teammate does it the same way every time.
---

# Give your teammate a skill

A skill is a page of instructions for one kind of job, sometimes with scripts or templates beside it. Your teammate reads it whenever that job comes up, so the work comes out the same way every time.

## Turn a good result into a skill

The easiest time to write a skill is right after your teammate gets something right.

<Chat place="# customer-success">
<Say who="Maya">

**@Kai** That's exactly how I'd like every incident explained to a customer. Can you turn it into a skill?

</Say>
<Say who="Kai">

Done. It covers what happened, what it meant for them, and what we changed. I'll use it from now on. Here's the file if you'd like to edit it.

</Say>
</Chat>

A skill is a folder with a `SKILL.md` in it. A useful one says:

- when to use it;
- what to have ready before starting;
- the steps, and which ones need judgment;
- what the result should look like;
- when to stop and ask.

Keep facts out of it. "Acme is on Enterprise" belongs in [the shared folder](./knowledge-base.md#share-what-everyone-needs). "How we answer a plan question" can be a skill.

## Install one someone else wrote

Your teammate can search for skills itself. Ask: "Is there a skill for reviewing pull requests?" Or search from a terminal:

```bash
npx skills find <words>
npx skills add <owner/repo@skill> -g -y
```

::: warning Read it before you install it
A skill can run commands on your computer with your teammate's access. Read `SKILL.md` and any scripts, and check who published them. Anima doesn't review skills.
:::

## See which skills it has

Open your teammate in the dashboard, select **Profile**, and scroll to **Skills**.

- **This agent** lists skills only this teammate has. They live in its own folder.
- **Shared** lists skills that every teammate using the same coding agent on this computer can use.

Select a skill to see its description and where the file is.

If a new skill isn't used, start a new task that clearly matches it. If that doesn't help, choose **Rotate session** from the teammate's menu so it starts fresh. It keeps its memory.

## Next

- **[Build an AI team](./how-your-agents-work-as-a-team.md)** to have a second teammate check the work.
