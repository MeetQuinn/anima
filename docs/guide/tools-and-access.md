---
title: Give your teammate tools and access
description: Let an AI teammate read your code, your documents, and your systems, and decide how much it can do.
---

# Give your teammate tools and access

A teammate that can look things up gives better answers than one that has to ask you. Give it what the job needs, start with read-only, and add more as you come to trust it.

Here's what Kai uses to answer questions about the product:

| What Kai needs     | How you give it                                                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| **The code**       | Clone the repository on the computer that runs Anima, and tell Kai where it is.                                                     |
| **Product guides** | Put them in a [shared folder](./knowledge-base.md#share-what-everyone-needs), or give Kai a read-only key to the tool they live in. |
| **System logs**    | Create a read-only key in your logging tool, and send it to Kai through a secure link.                                              |

## What it can already do

Your teammate is Claude Code or Codex, running on your computer. It can read and change files, run commands, and use the web, with the same access as the person whose account runs Anima.

::: warning It doesn't stop to ask permission
There's nobody at the keyboard to approve each command, so Anima runs the coding agent without approval prompts. What it can reach is what you're trusting it with.
:::

## Send it a key

Never paste a key into chat. Ask your teammate for a secure link instead:

<Chat place="Kai · Direct message">
<Say who="Sam">

I made you a read-only key for our logs. How do I send it?

</Say>
<Say who="Kai">

Open this link and paste the key there. The page encrypts it and gives you a block of text. Send me that block. Only I can open it.

</Say>
</Chat>

Kai keeps the key encrypted on the computer that runs Anima and uses it only for the commands that need it. Other teammates don't get it unless you or Kai send it to them. The link works once and expires after 24 hours.

## Use the tools you already have

- **A command-line tool,** such as `gh` or `aws`. Install it and sign in on the computer that runs Anima. Your teammate can use it right away.
- **An MCP server.** Add it to Claude Code or Codex for your whole user account, not just one project:

  ```bash
  claude mcp add --scope user <name> -- <command>
  codex mcp add <name> -- <command>
  ```

  If your teammate doesn't see it, open it in the dashboard and choose **Rotate session** from the menu. It starts fresh and keeps its memory.

These belong to the computer, not to one teammate. Everyone using the same coding agent there can use them.

## Check that it works

Ask your teammate to try it and tell you what it can see.

<Chat place="Kai · Direct message">
<Say who="Sam">

Can you check that you can read the logs? Tell me if you can change anything too. You shouldn't be able to.

</Say>
<Say who="Kai">

I can read the last 30 days. I can't change or delete anything.

</Say>
</Chat>

## Decide what it may do

- **A role isn't a permission.** Telling Kai "don't deploy" is an instruction. Not giving Kai a key that can deploy is a guarantee.
- **Use the limits your tools already have.** Read-only keys, protected branches, and required reviews work for an AI teammate the way they do for anyone else.
- **Give it its own account where you can.** You'll see what it did, and you can turn it off without locking anyone else out.
- **Need a hard wall between two teammates?** Run them under different user accounts, or on different computers. [How access is shared](../security-and-data.md#tools-and-access).

## Take access away

Revoke the key in the service it came from. That works everywhere at once, whoever has a copy.

## Next

- **[Teach it how you work](./knowledge-base.md)**, so it uses its access the way you would.
- **[Security and data](../security-and-data.md)** has the full picture of what goes where.
