---
title: Open Anima from another device
description: Decide who can open the dashboard, reach it from your phone or laptop, and give Anima the public address that Linear and Zoom need.
---

# Open Anima from another device

The dashboard is for the person who runs Anima. Your team doesn't need it. This page is about who can open it, and from where.

::: warning The dashboard is open to your network until you change it
Anyone who can reach this computer on your network can open the dashboard, unless you set a password. It controls your teammates and shows their work.
:::

## Set a password

Run this on the computer that runs Anima. Type a password of at least 8 characters and press Enter. You won't see it as you type.

```bash
read -rs PW; printf '%s' "$PW" | \
  npx -y @meetquinn/animactl@latest dashboard-auth set --password-stdin; unset PW
```

The dashboard now asks for it everywhere, including on this computer. Setting a new password signs everyone out. To remove it:

```bash
npx -y @meetquinn/animactl@latest dashboard-auth disable
```

## Only allow this computer

1. Open `~/.anima/config.json` and add this line next to the settings already there. If there's no such file, create it with only this in it:

   ```json
   {
     "dashboardHost": "127.0.0.1"
   }
   ```

2. If there's a `web-network.json` in the same folder, it decides instead. Change its list to this computer only:

   ```json
   {
     "listeners": [{ "host": "127.0.0.1" }]
   }
   ```

3. Restart Anima:

   ```bash
   npx -y @meetquinn/animactl@latest restart
   ```

   If you've installed it as a service, run this instead:

   ```bash
   npx -y @meetquinn/animactl@latest install-services --only web
   ```

Open <http://127.0.0.1:4174> to check that it still works, then check that another device can't open it.

A tunnel or proxy on this computer still lets people in. If you have one, [limit what it forwards](#give-anima-a-public-address) or turn it off.

## Use it from your phone or laptop

The safest way is a private network such as [Tailscale](https://tailscale.com/), which connects only your own devices. Install it on both, then open `http://<the computer's Tailscale name>:4174`.

To allow only certain devices, and keep everyone else on your network out, [list them in `web-network.json`](../configuration.md#private-network-listeners-web-network-json).

## Give Anima a public address

You only need this for Linear and Zoom, which have to reach Anima from the internet. Slack and Feishu don't.

1. **Create the address.** Use a tunnel, such as [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/), or your own web server. Point an HTTPS address, for example `https://anima.example.com`, to `http://127.0.0.1:4174`.
2. **Open only what's needed.** Forward these paths and nothing else, so your dashboard stays private:

   | For    | Forward                                       |
   | ------ | --------------------------------------------- |
   | Linear | `/webhooks/` and `/api/linear/oauth/callback` |
   | Zoom   | `/webhooks/`, with WebSocket connections on   |

   **Connected Linear a while ago?** Look at the webhook URL in each of your Linear apps. If one ends in `/webhook`, forward that exact path too, or change the URL to end in `/webhooks/linear` first. Otherwise that teammate stops hearing from Linear.

3. **Save it.** In the dashboard, open **Settings > Server** and enter it under **Public address**. Anima checks that it works.

### If you want the whole dashboard there too

Put a sign-in page in front of the address, for example with [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/), or set a password as above. Let `/webhooks/` through without signing in, because Linear and Zoom can't sign in. The same goes for `/webhook` if an older Linear app uses it.

Anima warns you if anyone can open the dashboard at that address.

### If the check fails

| What it says                     | What to do                                                                          |
| -------------------------------- | ----------------------------------------------------------------------------------- |
| Something asks for sign-in first | Let `/webhooks/` through without it. In Cloudflare Access, add a **Bypass** policy. |
| A different site answered        | The address points somewhere else. Check where the tunnel sends it.                 |
| No answer                        | Check that the tunnel is running and Anima is on.                                   |
| Anyone can open the dashboard    | Forward only the paths above, or add a sign-in page or a password.                  |

After you change the address, update it in each app you've made in Linear too.
