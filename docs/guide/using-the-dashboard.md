---
title: Use the dashboard
description: Inspect agent work, manage setup, and operate the local Anima runtime.
---

# Use the dashboard

Your team usually works with agents in Slack or Feishu. The dashboard is the local operator
surface for the person running Anima: use it to inspect work, change setup, manage machine-wide
providers, and recover from problems.

Open [http://127.0.0.1:4174](http://127.0.0.1:4174) on the Anima host. This is the local access URL,
not a hosted Anima service. Managed installs listen on all interfaces by default, so the same
dashboard may also be reachable from the local network. Configure `dashboardHost` or use host
network controls when you need to narrow that exposure. If you configured another port, use that
port instead.

### Keep local access and restrict a private-network listener

To keep a loopback entry for local browsers or a reverse proxy while adding a
restricted private-network entry, create `web-network.json` in your Anima home
(normally `~/.anima`). For example, substitute your host and laptop's actual
Tailscale IPv4 addresses:

```json
{
  "listeners": [
    { "host": "127.0.0.1" },
    {
      "host": "100.101.102.103",
      "allowedPeers": ["100.104.105.106"],
      "allowedHosts": ["anima-host", "100.101.102.103"]
    }
  ]
}
```

This list replaces the web command's `--host` binding. All listeners use the
same `--port` or configured `dashboardPort`. Keep `dashboardHost` in `config.json`
set to `127.0.0.1` as well. For an already installed OS-managed service, regenerate
its command with `npx -y @meetquinn/animactl@latest install-services --only web`: its old command may still
contain `--host 0.0.0.0`. Installation also reloads that web service. This keeps the fallback loopback-only if
the optional network file is later removed. Without a listener list, existing
single-host behavior is unchanged.

The first listener keeps localhost and existing loopback reverse-proxy targets
working. The second binds only the specified local IPv4 address, accepts only
the listed socket peer IPs, and requires one of the exact Host names plus the
port. `anima-host` must already resolve to the host's private address on the laptop;
this file does not configure DNS. Direct private-network access uses HTTP inside
the encrypted private network. Forwarded-IP and forwarded-Host headers cannot
grant access. Cross-origin browser requests are refused on restricted listeners.

Non-loopback listeners require both allowlists. Addresses must be literal IPv4;
wildcard binds, duplicate listeners, empty lists and unknown fields are errors.
An invalid file or failed bind stops startup and closes any listeners already
opened; it never falls back to a wider bind. This configuration is read at web
startup, not hot-reloaded. Replace it atomically, then restart only the web service
with `npx -y @meetquinn/animactl@latest restart --only web`. The agent service need not restart.

This is device-level filtering for each restricted listener, not a replacement
for dashboard authentication. Localhost and a retained reverse proxy remain
separate access paths with their existing protection. A proxy that forwards to
loopback is not subject to the private-listener peer allowlist. Keep its own
authentication and access controls in place. Device addresses changing require
an explicit allowlist update, not an automatic fallback. No listener setting
changes accounts, provider routing, or agent permissions.

## Read the navigation

The desktop sidebar holds three levels of navigation:

- The team switcher sets the team you are currently working in.
- **Knowledge bases** and **Agents** list the folders and agents registered to that team.
- **Settings**, at the foot of the sidebar, opens the machine-wide panels: **Server**, **Providers**,
  and **Token usage** under System, and **Outreach limits** under Policies.

Collapse the sidebar when you need more room. On mobile, the same information opens as a full
navigation screen; once you open an agent, a fixed bottom bar switches between its five tabs:
**Activity**, **Channels**, **Profile**, **Files**, and **Reminders**.

Switching teams changes the current working context. It does not hide or move the other teams.
New agents and knowledge bases belong to the selected team. Renaming a team or changing its home
does not move existing agent homes.

## Read agent state

The agent list is a fast summary, not the complete diagnosis:

- A green solid dot means the agent is healthy and idle.
- An amber dot with a breathing halo means a healthy agent is working in its main turn.
- An amber hollow ring means the main turn ended while provider-native background work remains.
- A red solid dot means the agent needs attention, even if a turn or background work still exists.
- A neutral solid dot can mean queued, starting, retrying, degraded, or unknown. Hover it for the current reason.
- **Off** means the agent is disabled.
- **Not connected** means the agent is enabled but has no Slack or Feishu connection.

Open **Activity** for the authoritative status line, background-work count, queue depth, health
reason, and current run. A main turn with provider-native background work reads
**Working · Background (N)**; background work that outlives the main turn reads **Background (N)**.

### Inspect background work

When the provider reports its background tasks (Claude Code subagents, shell commands, MCP calls,
workflows and hooks, and Codex background terminals), the background label is a button. It opens
a list of the running tasks, followed by tasks that ended while other work was still running. Each
row shows the task type, its description, the subagent type, its status, when it started and how
long it has run. Open a row for the conversation that started it, the task id, and its recent steps.

The list is read-only. A subagent's steps are the activity rows Anima already recorded for it, and
other tasks show the tool call that started them. Steps appear only when that activity is loaded
in the view. The list never stops a task or reads its output. Start times come from the provider
when it sends one; otherwise, as for Codex terminals, they are when Anima first saw the task. The
list shows at most 32 running tasks; the count covers all of them. Other providers report only the
count.

## Inspect work in Activity

Activity combines the messages that woke an agent with the work that followed. Expand a step group
to inspect tool calls, file actions, messages, and errors. The current run stays open and follows
new activity while it is running.

Linear entries show the issue key and available title once per continuous task sequence, across
author changes and tool steps. Another issue, a non-Linear message or a new day starts a new
heading. API calls without a recorded issue keep their own labels without adding task headings. Labels distinguish
delegations, comments, progress, questions and results when that information was recorded. API
reads and writes appear as action rows; expand **Details** for the operation and its recorded result.
A completed request is not proof that a change happened. Confirmed changes use Linear's returned
result, while failed or unconfirmed requests stay explicit. A request known not to have been sent
is labeled **Not sent**. Older records may have only a generic
label because their issue or result was not recorded.

Use this page to answer:

- What request is the agent handling?
- Is it running, queued, retrying, or waiting?
- What did it do before replying?
- Where did a run fail?

Activity is a post-hoc Anima record. It is not a complete host audit log and it cannot prove every
effect in a provider, shell, Git remote, or external API. Check the system that owns an external
effect when the distinction matters. See [Security and data](/security-and-data#audit-boundary).

A rate-limited wake remains queued until the provider's reset time and appears as delayed (for
example, **1 delayed**). For a delayed Slack wake, **Retry now** retires the parked attempt and
creates one new attempt anchored to the original Slack message, so an operator can resume after
switching to an available provider account. Other delayed kinds show their count without a retry
control.

## Review conversations in Channels

**Channels** lists conversations Anima has indexed for the selected agent, most recent first. Open a
channel or DM to read recent messages, muted state, and thread context without changing the active
Slack or Feishu conversation.

With [Linear connected](./connect-linear.md), each Linear agent session in the agent's recent history
is listed too: delegated, mentioned or started by the agent. A row shows the issue key, title and session
state. Open it to read the session: the delegation or mention that opened it, people's prompts, the
agent's progress updates, questions, results and errors, and Anima's own posts, with a link to the issue
in Linear. Anima's posts appear under **Anima**, not the agent: the **Received by Anima**
acknowledgement, queued and executing status updates, and Stop and failure notices.

The state comes from Anima's own record, the way Linear derives it from the latest activity: a question
means **Awaiting input**, a result **Complete**, an error or failure notice **Error**. Queued or running
work and recent progress are **Active**, a session a Stop reached is **Stopped**, and one with no recorded
activity for 30 minutes is **Stale**. Only activity posted outside Anima, and prompts that never reached
Anima, appear in Linear alone; when they exist, Linear's own state can differ.

The chat platform remains the authority for membership, retention, delivery, and the full message
history. Use the platform itself when you need to verify those facts.

## Change setup in Profile

The top of **Profile** holds the agent identity: avatar, editable name, editable role, creation time,
last activity, and archived-session count.

The **Setup** ledger then shows the operational configuration:

- **Home**: the folder that owns the agent's memory, notes, and local files.
- **Team**: the current team assignment, including repair when a saved team no longer exists.
- **Runtime**: provider, model, reasoning settings, and provider-specific launch environment values.
- **Owner**: the human responsible for the agent. Ownership is not an access-control boundary.
- **Slack** and **Feishu**: connected identities, setup state, and any manifest or permission work.
- **Linear**: the optional Linear app connection and its webhook listener state.

Provider changes require confirmation. Moving to another provider starts a fresh provider session,
but the agent's memory, notes, files, and Anima activity remain. Changes made while an agent is busy
take effect at the next safe reload boundary.

**This session** shows the current provider session, including context occupancy when the provider
reports it, compaction information, and start time. The **Skills** region is described in
[Skills](./skills.md).

## Compare agent token usage

Each agent's **Profile** includes a 52-week token heatmap and a breakdown of uncached input, cache
read, cache write, and output tokens. Open **Settings > Token usage** to compare the same
period across all agents. Days use the browser's local timezone, and every agent row uses the same
color scale so intensity is comparable.

These surfaces count provider-reported tokens for model work initiated by the agent. Provider
retries, failed turns, and provider-managed child agents are included when the provider reports
their usage. Reasoning tokens are already part of output and are not added twice. A run without a
provider usage payload is shown as unknown rather than as zero.

Tracking is exact only from the release that introduces this ledger. Earlier Activity is not
estimated or backfilled; the heatmap marks those days as outside exact coverage. The totals are
tokens processed, not subscription quota, API cost, or a billing statement.

## Browse the agent home in Files

**Files** is a browser for the agent home. Expand folders, filter the tree, and open Markdown or
text files without leaving the dashboard.

- **Preview** renders Markdown for reading.
- **Code** shows the source, supports wrapping, copying, and links to specific lines with `#L<n>`.
- Relative Markdown links stay inside the file browser when the target is available.

The dashboard reads the same files the agent reads. Editing, versioning, and backup remain ordinary
filesystem concerns.

## Manage Reminders

**Reminders** separates scheduled wakes into **Active** and **Past**.

Active rows show when a reminder will fire and whether it repeats. Expand one to inspect its
instructions. Past initially shows the 12 most recent rows; use **Show all** for the full history.
Expanded past rows can link to the originating conversation when provenance is available and to
the corresponding activity.

## Use lifecycle actions deliberately

While the agent is working, a **Stop** button in its header interrupts the current work. The agent
action menu controls the local runtime:

- **Disable** prevents new work until you enable the agent again. Its config and files remain.
- **Rotate session** lets current work finish, archives the current provider session, and starts
  future work in a fresh session. A `provider_error` health flag from the old session (for example
  a refusal that failed every later turn) clears immediately; authentication, quota, and rate-limit
  flags stay because they are not tied to the session.
- **Restart agent** force-stops a hung agent. Current work is dropped and is not retried; queued work,
  memory, notes, and config remain. Do not use Restart to solve provider authentication or quota
  failures.
- **Copy diagnostics** copies a support-oriented snapshot of the agent state, including Slack
  connection status. With Linear connected, it adds the Linear connection and listener state and
  counts of Linear requests and replies by state, without IDs, credentials or request text. It includes up to 20 confirmed stalled-work observations, retained after recovery. These record queue and worker
  IDs, process checks, and the startup grace decision, without message bodies or credentials.
  Identical observations are not repeated until recovery or a change in the observed state.
  Capture happens when status is read; it is not a continuous fault recorder. If the history
  cannot be read, the copy marks it unavailable.
- **Remove agent** stops the agent and removes its local Anima configuration. Its home files remain,
  and Anima does not delete the remote Slack or Feishu app.

Runtime updates use a separate graceful process. See [Update Anima](./updating-anima.md) instead of
using **Restart agent** as an update mechanism.

## Manage provider CLIs

**Providers** combines the state of each machine-wide provider CLI with its usage information.
Each provider row reports facts from their owning source when available:

- the executable Anima resolves, its path, installed version, and installation source
- update status, latest checked version, and whether an in-place update is safely managed
- the provider account label and plan when the provider exposes them
- usage windows and reset times
- agents using that provider and the version each running session currently has

An update changes the shared machine binary. It does not log out, rewrite provider credentials, or
change provider configuration. Existing work keeps running on its current child process; the new
version takes effect as provider sessions restart. Anima offers **Update** only for installation
channels it can verify and update in place. Other rows show a manual command instead of guessing.

Only one provider update runs at a time. Use refresh to check one provider or all providers without
installing anything.

Supported provider rows also carry a **Sign-in** block. It reports what the provider CLI's own
status command says and offers that CLI's ways to sign in. For Codex: **Sign in on this machine**
(finish on the Anima machine) or **Sign in with a code** (the panel shows the link and one-time code;
finish on any device). For Claude Code: **Sign in** (the panel shows the link; sign in on any device
and paste the code the page shows back into the panel). The sign-in runs the provider's configured
runtime command, so a wrapper configured under **Settings** is honored. Anima relays the link and
code only; the provider CLI stores the credential. See
[Authentication ownership](./providers.md#authentication-ownership).

## Inspect the Anima server

**Server** shows the local service health, uptime, Anima version, and resolved Anima home. It also
holds the runtime update control and a server restart action.

Use this panel for machine-level state. Use an agent's Activity and Profile pages for agent-level
state. For service-level commands and paths, see [Recover local services](/service-runbook).

## Limit outreach

**Settings > Outreach limits** keeps a do-not-contact list for each Slack workspace and each
Linear workspace an agent on this host is connected to. Agents will not DM or @mention a listed
person in Slack, or @mention, assign, delegate or subscribe them in Linear. Each platform's group
states what it blocks. Add people by searching that workspace's directory and confirming with
**Add**; removal asks for confirmation too. See
[Do-not-contact list](./working-with-your-agent.md#do-not-contact-list).

## Manage knowledge bases

Knowledge bases are team-owned folders registered in the sidebar. Adding one points Anima at an
existing folder or a folder you create in the picker. Removing it only unregisters it; no files are
deleted. Read [Use a knowledge base](./knowledge-base.md) for the full workflow.

## Next steps

- [Work with one agent](./working-with-your-agent.md)
- [Run an agent team](./how-your-agents-work-as-a-team.md)
- [Security and data](/security-and-data)
- [Update Anima](./updating-anima.md)

### Slack connection status

Slack connectivity is shown separately from model work. An agent can still be working while
its Slack listener is disconnected. The agent list shows **Slack reconnecting** during retries;
a disconnect lasting five minutes changes to **Slack disconnected** and an attention color.
This does not stop retries. A collapsed sidebar shows a separate warning badge.

The activity header shows the disconnected duration, a safe error code such as `invalid_auth`,
and the next retry. A terminal failure says automatic retries stopped. A successful connection
clears the warning. If the connection snapshot has not been refreshed for more than 30 seconds,
the dashboard shows **Slack status unavailable** instead of relying on an old connected state.
Older runtimes without connection snapshots do not show this row. The Slack indicators report the
Socket Mode connection; they cannot recover messages missed while disconnected.

Linear has no connection to keep open: Linear posts each event to Anima. The agent list and the
activity header warn when something stops the agent hearing Linear: **Linear access revoked**,
**Linear credentials not accepted** when Linear refuses the app's credentials while renewing
access, and **Linear not receiving events** when the local listener failed. Profile shows the details
and the last event received. When Slack and Linear both need attention, the warning names both,
the more serious first.
