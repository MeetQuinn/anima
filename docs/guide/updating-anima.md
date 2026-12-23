---
title: Update Anima
description: Install a new version, check that it worked, and go back if you need to.
---

# Update Anima

Your teammates pause for the restart, then pick up where they left off. Their memory, files, and settings stay as they are. A teammate in a Zoom call leaves it, so update between calls.

## Update from the dashboard

Open **Settings > Server**. When there's a new version, select **Update & restart**. If anyone is working, Anima tells you who before you confirm.

The page reloads when it's done. If something goes wrong, Anima tries to go back to the version that worked, and tells you what happened. [If an update didn't work](./troubleshooting.md#an-update-didn-t-work).

## Update from a terminal

Use this if the dashboard doesn't open. Run it on the computer that runs Anima, as the same user:

```bash
npx -y @meetquinn/animactl@latest restart
```

To install a certain version, or go back to one, put its number in place of `latest`:

```bash
npx -y @meetquinn/animactl@<version> restart
```

An older version can refuse a setting that a newer one added. The error names the setting. Remove it from `~/.anima/config.json` and try again.

Don't ask a teammate to do this for you. It can't restart the Anima it's running in.

## Check that it worked

Open **Settings > Server** and look at the version, then send a teammate a message.

## Try the canary version

New features appear in the canary version first. It changes more often and can break. To use it, and get its updates in the dashboard:

```bash
npx -y @meetquinn/animactl@latest release-track canary
npx -y @meetquinn/animactl@canary restart
```

To go back to the stable version:

```bash
npx -y @meetquinn/animactl@latest release-track stable
npx -y @meetquinn/animactl@latest restart
```

For everything else about versions and services, see [Commands and services](../deployment.md).
