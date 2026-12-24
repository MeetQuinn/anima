---
title: Do-not-contact list
description: Which actions the do-not-contact list blocks in Slack and Linear, how to edit it, and what a refused action looks like.
---

# Do-not-contact list

Agents won’t DM, @mention or assign work to the people listed here. What these people write still reaches agents.

That's the rule as the dashboard shows it. Below is how to edit the list, and exactly what it blocks in Slack and Linear.

## Edit the list

Open **Settings > Outreach limits**. It's one list for every Slack and Linear workspace that a teammate on this computer is connected to.

1. Select **Add person**.
2. Search by name or `@username`. The line under each name says which workspace they're in. If two people share a name, check the `@username`.
3. Select **Add**.

Someone is listed for one workspace at a time. To cover a person in both Slack and Linear, add both.

Changes apply to the next message, without a restart, for every teammate connected to that workspace. To remove someone, point at their row, select **Remove**, and confirm.

If Anima can't load the people in a workspace, the ones already listed still apply. Repair the connection and select **Retry**. People listed for a workspace you've disconnected stay listed too, and you can still remove them.

The list belongs to one Anima installation. If you run Anima on several computers, set it on each. Feishu isn't covered.

## What it blocks

### In Slack

- Direct messages to a listed person are refused. So are group direct messages that include one.
- A message that mentions a listed person is refused, in a channel or a thread.
- Channel messages that don't mention anyone on the list go through, even if a listed person is in the channel.
- A mention inside code doesn't count.

This covers `anima message send`, `anima message update`, `anima ask` (including the mention it adds), and `anima file send` (including its caption).

### In Linear

- A comment or reply that mentions a listed person is refused, by `@displayName` or by profile link.
- Assigning or delegating an issue to a listed person, or subscribing them, is refused.
- Comments without a mention go through, including answers in a thread that a listed person started. So do Anima's own notices.
- Reading is never blocked.

This covers `anima linear reply`, `anima linear start`, and every write through `anima linear api`. An API write is refused when its document or variables contain the person's user ID, profile URL, or `@displayName`. That includes `assigneeId`, `delegateId`, `subscriberIds`, and mention nodes in `bodyData`. Mention text inside code doesn't count in a reply, but does in an API write.

The list never blocks messages people send to a teammate.

## What a refusal looks like

The command exits with status 1 and tells the teammate what to do instead. It also appears in **Activity**.

| Code                          | Activity                                       | Meaning                                                                                                                                                                  |
| ----------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `anima.do_not_contact`        | **Send refused: do-not-contact list**          | The person is on the list. Trying again won't help.                                                                                                                      |
| `anima.contact_unverified`    | **Send held: recipient could not be verified** | Anima couldn't check who would get the message, so it held it. It isn't a match. In Slack, a mistyped or shortened channel ID is the usual cause. It can be tried again. |
| `anima.contact_policy_config` |                                                | `config.json` can't be read. Slack sends and Linear writes are refused until it's repaired.                                                                              |

Anima only looks people up when a list has entries. For Linear mentions, it uses the teammate's own Linear token to look up the listed people's `@displayName` and profile URL. If that fails, only writes that could contain a mention are held. A write that contains a listed user ID is refused without a lookup.

The directory search runs on the server. For Slack it uses a connection in that workspace, and for Linear a connected teammate's token, and it checks the workspace first. It doesn't send messages, wake anyone, or show email addresses. In Linear, it lists people only, not apps.

## Edit it in `config.json`

The list is stored in the `config.json` in your Anima home, normally `~/.anima/config.json`:

```json
{
  "doNotContact": {
    "T0123ABC": ["U0AAAA", "U0BBBB"]
  },
  "linearDoNotContact": {
    "1b2c3d4e-0000-4000-8000-00000000000a": [
      "5f6a7b8c-0000-4000-8000-00000000000b"
    ]
  }
}
```

- **Slack:** the workspace ID (`T…`, saved as `slack.teamId` in the teammate's configuration), then member IDs (`U…`). To find one in Slack, open the person's profile, choose **More**, then **Copy member ID**.
- **Linear:** the organization ID, then user IDs. A teammate can read them with `anima linear api` and `query { organization { id } users { nodes { id name displayName } } }`.

Keep the other settings. Write valid JSON to a temporary file beside it, keep the same file permissions, and move it into place. No entry, or an empty list, means no restriction. Removing a teammate doesn't remove an entry.

## What it isn't

This is a rule in Anima's own tools, not a security barrier. A program running under the same user account can read or change the file, and a Slack or Linear token used directly, for example through `anima linear token`, goes around it. Anyone who can open the dashboard can edit the list.
