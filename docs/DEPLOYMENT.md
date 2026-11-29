# Deploying Wingman OS on Oracle Cloud (ARM64), step by step

This guide assumes no prior Docker or Matrix experience. Total time: about 30–45 minutes.

**What you need**

- An Oracle Cloud **Ampere A1** VM running **Ubuntu 22.04 or 24.04 (aarch64)**. The Always-Free shape
  (up to 4 OCPU / 24 GB) is plenty; 2 OCPU / 12 GB is comfortable.
- A GitHub account (the repo stays **private**).
- An Anthropic API key (`sk-ant-...`) from console.anthropic.com.
- Optional: a domain name (for HTTPS on the open internet) **or** Tailscale (private, no open ports).
- Optional: a Telegram account (for the phone companion bot).

Commands marked **[laptop]** run on your computer, **[server]** run on the Oracle VM over SSH.

---

## 1. Push the code to a private GitHub repo

**[laptop]**, in the project folder:

```bash
git init -b main
```

```bash
git add . && git commit -m "Wingman OS v1"
```

Create an **empty private** repository on github.com (no README), then:

```bash
git remote add origin git@github.com:<you>/wingman-os.git
```

```bash
git push -u origin main
```

Check on GitHub that **no `.env` and no `data/` folder** were pushed. `.gitignore` blocks them, but verify.

> The first push triggers the deploy workflow, and it fails until you finish step 7. That's expected.

## 2. Prepare the server

SSH in **[laptop]**:

```bash
ssh ubuntu@<server-public-ip>
```

Install Docker + the compose plugin **[server]**:

```bash
curl -fsSL https://get.docker.com | sudo sh
```

```bash
sudo usermod -aG docker $USER && newgrp docker
```

```bash
docker compose version && uname -m
```

`uname -m` must print `aarch64`.

### Let the server pull your private repo (deploy key)

**[server]**:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/github_wingman -N "" -C "wingman-server"
```

```bash
cat ~/.ssh/github_wingman.pub
```

On GitHub: **repo → Settings → Deploy keys → Add deploy key**, paste the key, leave
"Allow write access" **off**.

Tell SSH to use it for GitHub **[server]**:

```bash
printf 'Host github.com\n  IdentityFile ~/.ssh/github_wingman\n  IdentitiesOnly yes\n' >> ~/.ssh/config
```

```bash
git clone git@github.com:<you>/wingman-os.git ~/wingman-os && cd ~/wingman-os
```

## 3. Open the network safely

Wingman binds the dashboard, Synapse and Element to **127.0.0.1 only**. Postgres and the bridges
are never published. Pick one way to reach the dashboard:

### Option A: Tailscale (recommended, no public ports)

**[server]**:

```bash
curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up
```

After step 5, publish the dashboard privately inside your tailnet:

```bash
sudo tailscale serve --bg 3000
```

Open `https://<machine-name>.<tailnet>.ts.net` on any of your devices with Tailscale.
Nothing changes in Oracle's firewall.

### Option B: Public HTTPS with Caddy (domain required)

1. At your DNS provider, add an **A record** `wingman.yourdomain.com → <server-public-ip>`.
2. Oracle Console → **Networking → Virtual cloud networks →** your VCN → **Security Lists → Default** →
   **Add Ingress Rules**:
   - Source CIDR `0.0.0.0/0`, TCP, destination port **80**
   - Source CIDR `0.0.0.0/0`, TCP, destination port **443**
   - (optional) Source CIDR `0.0.0.0/0`, UDP, destination port **443** (HTTP/3)
3. Oracle's Ubuntu images also ship a host firewall that rejects everything except SSH.
   Open 80/443 there too **[server]**:

```bash
sudo iptables -I INPUT 5 -m state --state NEW -p tcp --dport 80 -j ACCEPT
```

```bash
sudo iptables -I INPUT 5 -m state --state NEW -p tcp --dport 443 -j ACCEPT
```

```bash
sudo iptables -I INPUT 5 -p udp --dport 443 -j ACCEPT
```

```bash
sudo netfilter-persistent save
```

Do **not** open 3000, 5432, 8008 or 8088. When `setup.sh` asks for `WINGMAN_DOMAIN`, enter your
domain: it enables the Caddy container, issues a Let's Encrypt certificate automatically, and puts
HTTP basic auth in front of the dashboard PIN.

> If something else on the server already uses ports 80/443 (another web stack), Caddy can't
> start. Use Option A, or put Wingman behind your existing proxy (`reverse_proxy 127.0.0.1:3000`).

### Option C: SSH tunnel only

Skip all of the above and use the tunnel from step 6 whenever you want the dashboard.

## 4. (Optional) Create the Telegram bot

1. In Telegram, message **@BotFather** → `/newbot` → copy the token.
2. Message **@userinfobot** → copy your numeric id.
3. Send any message to your new bot once (bots can't message you first).

## 5. Run the bootstrap script

**[server]**, in `~/wingman-os`:

```bash
./scripts/setup.sh
```

It asks a few questions (enter accepts the default) and then, automatically:

- writes `.env` with random secrets (chmod 600): Postgres password, Matrix admin password, dashboard
  PIN, session secret, Synapse secrets, the double-puppet appservice token;
- generates Synapse's signing key and a locked-down `homeserver.yaml` (registration off,
  `federation_domain_whitelist: []`, no federation listener);
- creates the **double-puppeting appservice registration** (`doublepuppet.yaml`, the modern method);
- generates both bridge configs from the images' own defaults and patches homeserver, database,
  permissions, double puppeting (`as_token:` secret), encryption off and backfill on, then generates and
  installs their appservice registrations;
- starts Postgres and Synapse, registers your Matrix admin user, builds the Wingman images natively on
  ARM (about 3–6 minutes the first time) and starts everything.

It prints your **dashboard PIN** at the end. Keep it, and the generated `.env`, private.

Check that everything is healthy:

```bash
docker compose ps
```

Every service should be `Up … (healthy)`. `wingman-migrate` shows `Exited (0)`, which is correct.
Re-running `setup.sh` is safe: it keeps existing secrets and files.

## 6. Log in to Instagram and Discord (once)

Open a tunnel **[laptop]** (keep this terminal open):

```bash
ssh -L 8088:localhost:8088 -L 8008:localhost:8008 -L 3000:localhost:3000 ubuntu@<server-public-ip>
```

1. Open **http://localhost:8088** (Element Web). Sign in with the username `admin` (or whatever you chose)
   and `MATRIX_ADMIN_PASSWORD` from `.env` (`grep MATRIX_ADMIN_PASSWORD ~/wingman-os/.env`).
   Dismiss any "verify this device / set up key backup" prompts; encryption isn't used.
2. **Instagram:** start a chat (+ → Start new chat) with `@instagrambot:wingman.local`.
   Send `login` (in any other room the command is `!ig login`). Follow the bot's instructions.
   Instagram login uses the cookies from a logged-in browser session: log in to instagram.com on
   your computer, and the bot tells you exactly which values to paste. Use the same account as your
   phone. Instagram may show a "new login" notice, so confirm it was you.
3. **Discord:** start a chat with `@discordbot:wingman.local` and send `login` (or `!discord login`
   elsewhere). The bot shows a QR code: Discord mobile app → Settings → **Scan QR Code**.
4. Within a minute or two your DMs appear in Element as rooms, and in the dashboard under **Unlinked**.
   Instagram backfills recent chats. Discord DM rooms appear as soon as a DM has new activity.

**A second Instagram account:** send `login` to `@instagrambot:wingman.local` again. Take its cookies from a
**private/incognito window** logged in to the second account, then close that window **without logging out**.
Logging out of instagram.com ends that session and disconnects the bridge. Both accounts stay connected.
Every chat is tagged with its account (`IG @username`) in the dashboard, Settings → Platforms lists the
connected accounts, and replies always go out from the account the chat belongs to.

**Check double puppeting:** send a message to someone from your **phone's** Instagram app. In Element it
should appear as sent **by you** (`admin`), not by an `instagram_…` user. In the dashboard that message is
tagged `you · app`, and if the contact is linked, a **Manual Takeover Active** badge appears.

From now on, use your phone and PC as usual. You won't need Element again unless a bridge asks you to
log in again; the dashboard's status dot turns red if the worker loses Matrix.

## 7. Turn on auto-deploy from GitHub

Create a separate key pair that GitHub Actions uses to SSH into the server **[server]**:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/gha_deploy -N "" -C "github-actions"
```

```bash
cat ~/.ssh/gha_deploy.pub >> ~/.ssh/authorized_keys
```

```bash
cat ~/.ssh/gha_deploy
```

And the server's host key, so GitHub can verify it's really your server **[laptop]**:

```bash
ssh-keyscan -t ed25519 <server-public-ip>
```

On GitHub: **repo → Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Value |
|---|---|
| `ORACLE_HOST` | server public IP (or DNS name) |
| `ORACLE_USER` | `ubuntu` |
| `ORACLE_SSH_KEY` | full contents of `~/.ssh/gha_deploy` (the **private** key, including the BEGIN/END lines) |
| `ORACLE_KNOWN_HOSTS` | output of the `ssh-keyscan` command above (recommended; pins the host key) |
| `ORACLE_SSH_PORT` | optional, default `22` |
| `DEPLOY_PATH` | optional, default `~/wingman-os` |

Then **Actions → Build & Deploy → Run workflow** (or push a commit to `main`). The workflow:

1. typechecks and builds the app on GitHub's runner, and validates `docker compose config`;
2. SSHes to the server, `git reset --hard origin/main`, pulls newer bridge images, runs
   `docker compose up -d --build`, and fails the run if any container is unhealthy.

`.env` and `data/` are untracked, so deploys never touch your secrets or bridge logins.
Without `ORACLE_KNOWN_HOSTS` the workflow trusts the host key on first use and prints a warning.

## 8. First run in the dashboard

Open the dashboard (Tailscale URL, your domain, or http://localhost:3000 through the tunnel) and enter the PIN.

1. **My Profile**: fill in the basics and paste **15–30 real messages you've sent** into Voice samples.
   This matters most for replies sounding like you.
   **AI Rules**: general rules for every conversation (how you talk, how chats flow, how to keep the
   back-and-forth going). It starts with a starter set that's already in use; edit it and click ideas to add them.
2. **Unlinked**: link each DM to a contact. Link her Instagram *and* Discord rooms to the **same** contact
   to merge both into one timeline.
3. In each contact → **Settings**: set the relationship goal, speech level (`존댓말` / `반존대` / `반말`)
   and mode. **Start with Copilot.**
4. Contact → **Strategy → Refresh strategy (Opus)** builds the first dossier and playbook.
5. Optional: contact → **Import** to upload a KakaoTalk `.txt` export.
6. The top bar starts at **AUTOMATION: PAUSED**. Click it to go ACTIVE only when you're ready for
   Semi/Full-Auto. Copilot suggestions work while paused.
7. **Settings**: platform switches, takeover cooldown, debounce and delays, quiet hours (KST), monthly
   cap, KRW rate.

## Day-to-day operations

Logs:

```bash
docker compose logs -f --tail=100 wingman-worker
```

Restart one service:

```bash
docker compose restart mautrix-instagram
```

Update everything (what the GitHub workflow does):

```bash
git pull && docker compose pull --ignore-buildable && docker compose up -d --build
```

Back up the database (contacts, messages, dossiers, bridge sessions):

```bash
docker compose exec -T postgres pg_dumpall -U wingman | gzip > ~/wingman-$(date +%F).sql.gz
```

Also copy `~/wingman-os/.env` and `~/wingman-os/data/` somewhere safe. They hold your keys and
bridge configs.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Red status dot in the header | `docker compose logs wingman-worker`; usually Synapse is still starting or the admin password changed. |
| Synapse unhealthy | `docker compose logs synapse`: check the Postgres password in `data/synapse/homeserver.yaml` matches `.env`. |
| Bridge bot doesn't answer in Element | `docker compose logs mautrix-instagram` (or `mautrix-discord`). Registration tokens must match: re-run `./scripts/setup.sh`, then `docker compose restart synapse mautrix-instagram mautrix-discord`. |
| Phone messages show up as `instagram_…` instead of you | Double puppeting isn't active: check `double_puppet.secrets` (IG) / `bridge.login_shared_secret_map` (Discord) contain `as_token:` + `DOUBLEPUPPET_AS_TOKEN`, then restart the bridge and send `logout` / `login` again if needed. |
| Instagram asks to log in again | Meta expires sessions sometimes. Send `login` to the bot again. |
| Replies never come | Contact mode is Off/Copilot, kill switch is PAUSED, platform switch is off, takeover cooldown is running, quiet hours are on, or the monthly cap was hit (Read-Only banner). The contact page shows which. |
| Caddy can't get a certificate | DNS A record, Oracle Security List and iptables must all allow 80/443; `docker compose logs caddy`. |
