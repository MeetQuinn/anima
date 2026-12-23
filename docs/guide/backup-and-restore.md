---
title: Back up or move Anima
description: Make a complete copy of your AI teammates, and bring them back on the same computer or a new one.
---

# Back up or move Anima

Two folders hold almost everything. Copy both, and you can bring your teammates back with their memory, files, and settings.

## What to copy

| What                               | Usually in            | Where to check                                |
| ---------------------------------- | --------------------- | --------------------------------------------- |
| Settings, history, and connections | `~/.anima`            | **Settings > Server**, next to **Home**       |
| Your teammates' memory and files   | `~/anima-team`        | Each teammate's **Profile**, next to **Home** |
| Shared folders you've added        | Wherever you put them | The sidebar, under **Knowledge bases**        |

You don't need `~/.anima/runtime`. It's the program itself, and you can install it again.

Three things aren't in these folders: your sign-in to Claude Code or Codex, the apps in Slack, Feishu, or Linear, and any tool you've installed for your teammates.

## Make a backup

1. Wait until nobody is working.
2. Stop Anima, so nothing changes while you copy:

   ```bash
   npx -y @meetquinn/animactl@latest stop
   ```

3. Copy the folders with any backup tool. Keep file permissions.
4. Start again:

   ```bash
   npx -y @meetquinn/animactl@latest start
   ```

::: warning Treat the copy like a password
It contains the keys to your Slack and Feishu apps, and your teammates' messages. Encrypt it, and don't attach it to a support request.
:::

## Bring it back on the same computer

1. Stop Anima.
2. Move the damaged folder aside. Don't delete it until everything works.
3. Put your copies back in the same places.
4. Start Anima, then send a teammate a message.

If you use Anima as a service, also run `npx -y @meetquinn/animactl@latest install-services`.

## Move to another computer

1. **Stop Anima on the old computer, and leave it off.** Two copies answering as the same teammate get in each other's way.
2. **Get the new one ready.** Install Node.js and your coding agent, and sign in. Install any other tools your teammates use.
3. **Copy the folders** to the same places as before. If your user name is different, see below.
4. **Start Anima** and send a teammate a message.
5. **Install it as a service** if you want it to start with the computer:

   ```bash
   npx -y @meetquinn/animactl@latest install-services
   ```

If you use Linear or Zoom, point your [public address](./remote-access.md#give-anima-a-public-address) to the new computer.

### If the folders are in a different place

Start only the dashboard first, so your teammates don't start working in the wrong folder:

```bash
npx -y @meetquinn/animactl@latest start --only web
```

Change **Home** for each team and each teammate, and add your shared folders again. Then start the rest with `npx -y @meetquinn/animactl@latest start`.

## Check that everything's there

Open the dashboard. You should see your teammates, their connections, and their memory under **Files**. Then send one of them a message. An answer means the important parts work.
