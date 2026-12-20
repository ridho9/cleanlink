# Setup: from zero to a running bot

Follow this in order. At the end you will have a bot that replies to DMs with clean links, and `mise run start` is the only command you need from then on.

You need: a Discord account, a server you can add bots to (it can be an empty one you make), and this repo cloned.

---

## 1. Create the application

1. Open <https://discord.com/developers/applications>.
2. **New Application** → give it a name (this becomes the bot's name; you can rename it later) → agree to the terms → **Create**.
3. You land on **General Information**. Copy the **Application ID** — a long number. You need it for the invite link in step 4.

Nothing else on this page matters for now.

## 2. Get the token

1. Left sidebar → **Bot**.
2. Under **Token**, press **Reset Token** → **Yes, do it**.
3. **Copy it now.** Discord shows it once. If you lose it, reset again; there is no "view token".

Treat it like a password — it is full control of the bot. Never paste it into a chat, a commit, or an issue. `.env` is already gitignored.

## 3. Turn on Message Content

Still on the **Bot** page, scroll to **Privileged Gateway Intents** and enable:

- ✅ **Message Content Intent**

This one is not optional. Without it the bot connects fine, receives your DMs, sees empty text, and replies to nothing — with no error anywhere. It is the single most common reason a DM bot looks dead.

`Presence` and `Server Members` are not needed. Applications under 100 servers can toggle this freely; above 100, Discord requires verification.

## 4. Invite it to a server

Discord only lets you DM a bot that shares a server with you, so this step is required even though the bot never posts in servers.

1. Left sidebar → **OAuth2** → **URL Generator**.
2. Scopes: ✅ **bot**.
3. Bot Permissions: leave **everything unchecked** — it needs none.
4. Copy the **Generated URL** at the bottom and open it in your browser.

   Or build it by hand:

   ```
   https://discord.com/oauth2/authorize?client_id=YOUR_APPLICATION_ID&scope=bot&permissions=274878032960
   ```

5. Pick your server → **Continue** → **Authorize**.

The bot now shows in your member list as offline. That is expected until step 6.

## 5. Put the token in `.env`

From the repo root:

```sh
cp .env.example .env
```

Open `.env` and put the token directly after the `=`:

```
DISCORD_TOKEN=<your-bot-token>
```

No quotes, no spaces, no `Bearer`, one line. If the token has spaces in it, you copied line breaks — reset it and copy again.

`PIXIV_COOKIE` is optional and empty by default. An R-18 pixiv work is listed to anyone, but its files are named only to a viewer with a session; without this, the pages are read from the `pixiv.re` mirror instead. Set it to read those works from pixiv itself: open a logged-in `pixiv.net` tab, copy the value of its `cookie:` request header, and put it after `=` in one line. Treat it like the token: it is a session.

`GATEWAY_DISPATCH_TIMEOUT_SECONDS` is optional. Set it to a positive integer in seconds (default: `14400`, or 4 hours). If a ready shard receives no dispatches for that long but still gets heartbeat acknowledgements, the bot asks Discord for its own member record in an available server on that shard. Any dispatch on that shard, including the reply, resets the timer. If the request fails or no dispatch arrives within 15 seconds and the shard is still ready, the bot logs the reason and exits with code 1. The bot skips the check on shards with no available server. The systemd service restarts the bot after 5 seconds. With `pnpm start` outside systemd, start the bot again yourself.

## 6. Install and start

```sh
mise install      # Node 26 + pnpm, pinned in .mise.toml
pnpm install
mise run start    # or: pnpm start
```

A healthy start looks like:

```
[gateway] 2026-11-26T10:37:00.000Z shardReady shard=0
logged in as cleanlink#1234
DM the bot a link to get the clean one back.
```

Leave that terminal open; the bot runs while it does. `Ctrl+C` stops it.

## 7. Verify

**Test 1 — the plumbing (no network needed).** In Discord, DM the bot:

```
https://youtu.be/dQw4w9WgXcQ?si=abc123
```

It should reply `https://youtu.be/dQw4w9WgXcQ`. This link only needs parameter stripping, so if this works, the Gateway, the intents, the DM filter and the reply all work.

**Test 2 — the redirect resolver.** Send a Threads share link:

```
https://www.threads.com/share/BAbCdEfGhI
```

It should reply `https://www.threads.com/@phodhipo/post/DfPOscPD6UR` after a short pause (~0.5 s, one network round trip). Share codes do expire, so if this one is dead, send a fresh share link from your own Threads app instead.

**Test 3 — silence.** Send something it should ignore, e.g. `hello`. No reply. Send an already-clean link, e.g. `https://youtu.be/dQw4w9WgXcQ`. No reply. Silence is correct when nothing changed.

Every cleaned link also prints a line in the terminal:

```
cleaned https://youtu.be/dQw4w9WgXcQ?si=abc123 -> https://youtu.be/dQw4w9WgXcQ
```

If the reply appears in Discord, you are done. That terminal is now the bot.

---

## Troubleshooting

| What you see | Cause | Fix |
|---|---|---|
| `DISCORD_TOKEN is not set...` and exit | No `.env`, or it is not in the repo root | `cp .env.example .env`, fill it in, run from the repo root |
| `Error [TokenInvalid]: An invalid token was provided.` | Wrong, revoked, or mangled token (quotes, spaces, line break) | **Reset Token** and paste it raw and alone |
| `Error [DisallowedIntents]: Privileged intent provided is not enabled or whitelisted.` | Message Content Intent is off | Enable it (step 3), wait a minute, restart |
| `logged in as ...` but no reply at all | Message Content Intent off, or you are not DMing the bot, or the link needed no change | Check the terminal for a `cleaned ...` line: present means the reply failed, absent means it never got text |
| No reply from a site you expect | That site is not in the rule table — Spotify and Google were deliberately removed | See [README](README.md) → Supported sites |
| Reply is a bare site homepage | A shortener that no longer accepts the code | Send a fresh share link; the guard should return silence instead |

## Two applications: live and dev

Once the bot is in servers you do not control, keep a second application for development. Same code, different token, different bot user — a broken experiment then cannot take the live bot down or steal its session.

| | Live | Dev |
|---|---|---|
| Application | the one already running | a new one in the same Developer Portal account |
| Token file | `.env` — only on the host | `.env.dev` — only on your machine |
| Run | `mise run start` (host service) | `mise run dev` |
| Invite | the link you hand out | your own test server |

Create the dev application the same way as the live one: **Bot → Message Content Intent: on**, then invite it with the same permission set.

### Invite link for the dev app

Replace `<id>` with the dev application's id (the **Application ID** on the General Information page):

```
https://discord.com/oauth2/authorize?client_id=<id>&permissions=274878032960&scope=bot
```

`274878032960` is the same set the live bot uses: View Channel, Send Messages, Send Messages in Threads, Add Reactions, Manage Messages, Embed Links, Attach Files, Read Message History. Threads are separate: without that bit the bot reads a thread but cannot answer in it (`50001 Missing Access`). Drop `8192` (`Manage Messages`) if you want a dev bot that never touches other people's messages.

### Files

```sh
cp .env.dev.example .env.dev     # paste the dev token
chmod 600 .env.dev
mise run dev
```

`.env` and `.env.dev` are both gitignored. `pnpm start` reads `.env`, `pnpm start:dev` reads `.env.dev`; nothing else differs.

## Running it as a service

Manual `mise run start` is fine while you are at the keyboard. For a server, run it under systemd: it starts at boot, restarts on crash, and every line goes to the journal.

**One instance per token.** Discord accepts a second login and silently invalidates the first, so stop the copy on your laptop before starting one elsewhere.

### Deploy

The host runs Node and pnpm through mise, from the repo's `.mise.toml`, so the NixOS config does not pin the bot's runtime. mise comes from home-manager. `.mise.toml` sets `node.compile = false`: on NixOS mise compiles every tool from source by default, and the prebuilt Node runs because the host has nix-ld.

The service runs `~/.local/share/cleanlink`: a git worktree that holds one deployed commit and is never edited. Development happens in a normal clone, `~/Project/cleanlink`, so a crash restart or a reboot never starts unfinished work.

First time, on the host:

```sh
git clone git@github.com:ridho9/cleanlink.git ~/Project/cleanlink
cd ~/Project/cleanlink
git worktree add --detach ~/.local/share/cleanlink HEAD
install -m 600 /path/to/.env ~/.local/share/cleanlink/.env
cd ~/.local/share/cleanlink && mise trust && mise install && mise exec -- pnpm install --frozen-lockfile
```

`mise trust` is needed once: mise does not read settings from a config file it has not been told to trust. Run `mise exec -- node --test` in the worktree once — it is offline and catches a Node version mismatch before the bot does.

The worktree belongs to the clone in `~/Project/cleanlink`. Do not delete or move that clone; `git worktree list` shows the link.

### Unit (`~/.config/systemd/user/cleanlink.service`)

```ini
[Unit]
Description=cleanlink Discord bot
StartLimitIntervalSec=0

[Service]
Type=simple
WorkingDirectory=%h/.local/share/cleanlink
ExecStart=/etc/profiles/per-user/<user>/bin/mise exec -- node --env-file-if-exists=.env src/bot.ts
Restart=always
RestartSec=5
SyslogIdentifier=cleanlink
NoNewPrivileges=yes
PrivateTmp=yes

[Install]
WantedBy=default.target
```

`mise exec` picks the Node version from `.mise.toml` in `WorkingDirectory`, so a Node upgrade is a change to the repo, not to the unit. `node` reads `.env` itself, so the token is parsed in exactly one place and never appears in a unit file or in `systemctl show`. The file is `600`.

The unit has no `After=network-online.target`: that target does not exist in the user manager, so the line did nothing. `Restart=always` covers a start before the network is up.

### Enable

```sh
systemctl --user daemon-reload
systemctl --user enable --now cleanlink
loginctl enable-linger "$USER"     # start at boot without logging in; already on for the bot user
```

`enable` gives boot start, `Restart=always` gives crash recovery, and `StartLimitIntervalSec=0` means it never gives up retrying.

### Logs

```sh
journalctl --user -u cleanlink -f            # live
journalctl --user -u cleanlink -n 200        # recent
journalctl --user -u cleanlink -p warning    # warnings and errors only
journalctl --user -u cleanlink --since today
journalctl --user -u cleanlink -o cat        # message text without metadata
```

The journal on this host is persistent (`/var/log/journal` exists), so logs survive a reboot. Every card miss is logged with its reason (`[card] facebook … post refuses embedding`, `[resolve] … failed twice`, `[clean] … failed`), which is what makes "the bot ignored my link" diagnosable without guessing.

### Optional: yt-dlp

Facebook refuses some videos to anonymous requests but not to yt-dlp. Instagram no longer needs it — its own embed payload carries the video URL. If `yt-dlp` is on the service's `PATH`:

- a Facebook video is downloaded and attached (Discord plays the attachment);
- if tikwm cannot make a TikTok card, yt-dlp can supply an MP4 or an author, title and cover card.

Without it, the TikTok fallback is not available. The cleaned link still goes out if no card is available. The Docker image includes yt-dlp; for a service outside Docker, it is optional and not a package dependency.

```sh
command -v yt-dlp || nix profile install nixpkgs#yt-dlp
```

The unit needs to see it:

```ini
Environment="PATH=/etc/profiles/per-user/<user>/bin:/run/current-system/sw/bin:/usr/bin:/bin"
```

### Update

Name the bot host once, in `mise.local.toml` at the repo root, on every machine you deploy from. The file is gitignored, so the host name stays out of the repo:

```toml
[env]
BOT_HOST = "my-server"   # its ssh name, and its `hostname` on the host itself
```

Run `mise trust mise.local.toml` once after you create it. Then:

```sh
mise run deploy               # deploy HEAD
SHA=<commit> mise run rollback   # run an earlier commit, without tests
```

`deploy` stops if the tree has uncommitted changes. From another machine it also stops until HEAD is pushed, because the host fetches the commit from `origin`. Then it runs `mise run test` (type-check and tests) and stops on any failure. Last, on the bot host (directly, or over `ssh` from elsewhere), it checks the commit out in `~/.local/share/cleanlink`, runs `pnpm install --frozen-lockfile`, restarts the service, and prints the deployed commit.

`git -C ~/.local/share/cleanlink log --oneline -1` shows what runs. `.env` lives only in the worktree and is untracked, so a checkout never touches it.

### Declarative alternative

If you would rather own the unit in `/etc/nixos/configuration.nix` than in `~/.config/systemd/user`, move it to a system service. That needs root and a `nixos-rebuild switch`, and `node` must come from a root-visible path:

```nix
systemd.services.cleanlink = {
  description = "cleanlink Discord bot";
  wantedBy = [ "multi-user.target" ];
  after = [ "network-online.target" ];
  wants = [ "network-online.target" ];
  serviceConfig = {
    Type = "simple";
    User = "<user>";
    WorkingDirectory = "/home/<user>/.local/share/cleanlink";
    ExecStart = "${pkgs.nodejs_26}/bin/node --env-file-if-exists=.env src/bot.ts";
    Restart = "always";
    RestartSec = 5;
    SyslogIdentifier = "cleanlink";
    NoNewPrivileges = true;
    PrivateTmp = true;
  };
};
```

Then `journalctl -u cleanlink` without `--user`. Do not run both units at once.

## Docker (racknerd-nyc)

Use Docker Compose 2.30 or later. Run the commands from the cleanlink checkout
as root on the VPS. This is an alternative to the systemd service above.

Keep `/run/agenix/cleanlink-env` root-only. Set `DISCORD_TOKEN` in that file.
Optional settings are `GATEWAY_DISPATCH_TIMEOUT_SECONDS` (a positive integer,
in seconds), `PIXIV_COOKIE`, `INSTAGRAM_PROXY` (see below), and `DEBUG` (`1` to
enable). Use one `KEY=value`
per line without quotes. Compose passes values as written. Never commit the
file or its values. For local tests, set `CLEANLINK_ENV_FILE` to an absolute
path to a separate test file. Settings that are not secrets can also go in
`host.env` in the checkout (gitignored, optional, same format).

Only one instance may use a token at a time. Before starting this container
with the production token, stop and disable the old systemd service.

```sh
# Build and start the first release.
docker compose up -d --build

# Update from the release branch.
git pull --ff-only && docker compose up -d --build

# Roll back to a previous commit that includes the Compose setup.
git switch --detach <previous-commit> && docker compose up -d --build

# Read service logs.
docker compose logs
```

After a rollback, switch back to the release branch before the next update.

## Instagram proxy (home host)

Instagram walls the VPS's datacenter IP off at times: its embed page redirects
to the login page, and yt-dlp gets HTTP 429. Then a reel gets no video from
Instagram itself. A home connection does not get this wall. The proxy in
`scripts/instagram-proxy.ts` runs on an always-on home host and lets the bot
reach Instagram from there. It opens CONNECT tunnels to `www.instagram.com`
and `i.instagram.com` only. TLS stays end to end. The video file itself is
downloaded from the VPS directly.

With `INSTAGRAM_PROXY` set, the bot sends Instagram's own pages and yt-dlp
through the proxy first. It checks once a minute that the proxy takes a
connection within 2 seconds. When it does not, the requests go direct, and the
log says `[card] proxy … is down, going direct`. A request that fails through
the proxy goes direct too (`[card] proxy failed, going direct`).

1. Let the VPS reach the port, and nothing else: in the Tailscale policy, allow
   `tag:server` to `<home-tailnet-ip>:47813`. If the home host's firewall
   still blocks the port, open it on `tailscale0` only. On `legion-nixos` the
   ACL rule was enough.
2. On the home host, check out the commit in its own worktree. The proxy needs
   no packages, only Node:

   ```sh
   cd ~/Project/cleanlink
   git worktree add --detach ~/.local/share/cleanlink-proxy <commit>
   cd ~/.local/share/cleanlink-proxy && mise trust && mise install
   ```

3. Add the unit `~/.config/systemd/user/cleanlink-proxy.service`:

   ```ini
   [Unit]
   Description=cleanlink Instagram proxy
   StartLimitIntervalSec=0

   [Service]
   Type=simple
   WorkingDirectory=%h/.local/share/cleanlink-proxy
   Environment=PROXY_HOST=<home-tailnet-ip> PROXY_PORT=47813
   ExecStart=/etc/profiles/per-user/<user>/bin/mise exec -- node scripts/instagram-proxy.ts
   Restart=always
   RestartSec=5
   SyslogIdentifier=cleanlink-proxy
   NoNewPrivileges=yes
   PrivateTmp=yes

   [Install]
   WantedBy=default.target
   ```

   Then run `systemctl --user daemon-reload && systemctl --user enable --now cleanlink-proxy`.
   The proxy binds the tailnet address only. If Tailscale is not up yet,
   `Restart=always` tries again.
4. On the VPS, add `INSTAGRAM_PROXY=http://<home-tailnet-ip>:47813` to
   `host.env` in the checkout, and run `docker compose up -d`.

`journalctl --user -u cleanlink-proxy` shows each tunnel, the refused hosts
and the failed tunnels. To update the proxy, run
`git -C ~/.local/share/cleanlink-proxy checkout --detach <commit>` and
`systemctl --user restart cleanlink-proxy`. Do not use `mise run deploy` for
it: that restarts the bot unit on the bot host.
