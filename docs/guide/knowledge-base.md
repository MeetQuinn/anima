---
title: Teach your teammate how you work
description: Tell an AI teammate what to remember, and share what the whole team knows in a folder of plain files.
---

# Teach your teammate how you work

Your teammate knows a lot about the world and nothing about your team. You teach it the way you'd teach a new colleague: tell it things as they come up, and show it where the important documents are.

## Tell it as you go

When you correct it, say whether you want it done that way from now on.

<Chat place="# sales">
<Say who="Jamie">

**@Kai** When someone asks about pricing, please link the pricing page too. Can you remember that?

</Say>
<Say who="Kai">

Noted. I'll add the link whenever pricing comes up.

</Say>
</Chat>

It writes this down in its own notes, so it survives a restart. Once a day it also looks back over its work and keeps what's worth keeping.

You can read those notes. Open your teammate in the dashboard, select **Files**, and look at `MEMORY.md` and the `notes` folder. If something there is wrong, tell it, or edit the file yourself.

## Share what everyone needs

Some things belong to the whole team: product guides, decisions, who owns what. Keep them in one folder that every teammate reads. Anima calls this a knowledge base.

1. In the dashboard sidebar, point at **Knowledge bases** and select **+**.
2. Choose a folder you already have, or create one.
3. Tell your teammates where it is and what it's for. Adding the folder shows it in the dashboard. It doesn't tell your teammates about it.

> Our product guides are in `~/anima-team/guides`. Check there before you answer a product question. Please remember that.

It's an ordinary folder of files. A short `README.md` that says what's in it helps people and AI teammates find their way:

```text
README.md      what's here, and which file to trust
team.md        who's on the team, and who owns what
decisions/     what we decided, and why
product/       how the product works
```

Keep one subject per file, and write down conclusions, not whole conversations.

## Let your teammates keep it up to date

This is work they're good at. Ask for it by name:

- "Write down what we decided in this thread, in `decisions/`."
- "Compare the SSO guide with the code, and fix what's out of date."
- "This is already covered in the pricing guide. Merge the two."

Put the folder in Git if you want to see who changed what, review changes, or go back to an earlier version. Anima doesn't keep versions itself.

## Read it in the dashboard

Select the folder in the sidebar. It's listed as it is on disk, under the real folder and file names, so you can follow a path an agent gives you, or paste it into the search. You can read, search titles, file names and what the documents say, see what changed in the last two weeks, link to a heading, and download files. Removing a folder from the sidebar doesn't delete anything.

## Where should I put it?

| You want it to know                     | Where it goes                                |
| --------------------------------------- | -------------------------------------------- |
| What its job is                         | Its role, in the dashboard under **Profile** |
| How you like things done                | Tell it, and ask it to remember              |
| Something the whole team relies on      | The shared folder                            |
| The exact steps for a job it does often | [A skill](./skills.md)                       |

## Next

- **[Give it a skill](./skills.md)** for a job it repeats.
- **[Memory and context](../architecture/memory-and-context.md)** explains how remembering works underneath.
