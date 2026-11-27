# Wingman OS

Self-hosted DM copilot for **Instagram** and **Discord**, built to run on a single
Oracle Cloud Ampere (`linux/arm64`) VM with one `docker compose up`.

- Bridges both platforms into a private Matrix homeserver (mautrix + double puppeting),
  so you **keep using the Instagram and Discord apps normally** while Wingman reads along.
- Per-person **Copilot / Semi-Auto / Full-Auto** replies written by `claude-sonnet-5-5` in *your* voice.
- Per-person **strategy, dossier and memory vault** maintained by `claude-opus-5-5`, nightly and on demand.
- **Human takeover**: the moment you send a message yourself from your phone or PC, every pending
  auto-reply for that person is cancelled and automation pauses for them (default 45 min).
- **Kill switch**, per-platform switches, quiet hours (KST), a monthly spend hard cap (auto Read-Only),
  and live spend in USD + KRW.
- **KakaoTalk** `.txt` export importer (context only; no live KakaoTalk bridge in v1).
- Optional **Telegram** bot: `/pause`, `/resume`, `/status`, `/read <name>`, one-tap Send / Edit / Skip.

> **Start here:** [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) is the step-by-step setup guide.

## Architecture

```
 Instagram app ─┐                                    ┌─ Element Web (one-time bridge login)
 Discord app  ──┤  (you keep using them normally)    │
                ▼                                    ▼
   mautrix-instagram ─┐                        ┌── synapse (private, non-federated)
   mautrix-discord  ──┼── appservice API ──────┤      ▲ double-puppet appservice:
                      │                        │      │ your phone/PC messages appear as YOU
                      └────────────────────────┘      │
                                                      │ Client-Server /sync
                                         wingman-worker ──► Claude (Sonnet 5.5 replies,
                                           │  │  │           Opus 5.5 strategy, prompt-cached)
                                           │  │  └──► Telegram bot (optional)
                                           ▼  ▼
                                        postgres ◄── wingman-app (Next.js dashboard, PIN)
                                                          ▲
                                                caddy (HTTPS + basic auth, optional)
```

| Service | Image | Exposed |
|---|---|---|
| `postgres` | `postgres:16-alpine` | internal only |
| `synapse` | `matrixdotorg/synapse:latest` | `127.0.0.1:8008` |
| `mautrix-instagram` | `dock.mau.dev/mautrix/meta:ig-latest` | internal only |
| `mautrix-discord` | `dock.mau.dev/mautrix/discord:latest` | internal only |
| `wingman-migrate` | built (`worker` target), one-shot `prisma migrate deploy` | none |
| `wingman-app` | built (`app` target) | `127.0.0.1:3000` (configurable) |
| `wingman-worker` | built (`worker` target) | none |
| `element` | `vectorim/element-web:latest` | `127.0.0.1:8088` |
| `caddy` | `caddy:2-alpine` (profile `caddy`) | `80`, `443` |

All images publish `linux/arm64` manifests (checked with `docker manifest inspect`).

## How a message flows

1. She sends 3 bubbles on Instagram → the bridge posts them into a Matrix DM room → the worker stores them.
2. **Debounce**: each new bubble pushes the reply back by a random 15–30 s, so Wingman answers once, after she stops typing.
3. Sonnet 5.5 reads the cached prefix (rules + My Profile + her dossier/strategy/memory) plus the
   last ~60 messages from **all** linked platforms, and returns a subtext read + 3 options as JSON.
4. Then, depending on her contact's mode:
   - **Off**: nothing (messages still feed memory and strategy).
   - **Copilot**: options wait in the dashboard (and optionally Telegram); you tap Send.
   - **Semi-Auto**: the best option counts down (default 90 s). Edit, hold or skip it, or let it send.
   - **Full-Auto**: sends after a human-like delay (default 45–240 s after her last message), with
     read receipt, typing indicator and 1–2 s gaps between bubbles.
5. If you reply yourself from your phone first, the bridge mirrors it into Matrix **as you**
   (double puppeting). The worker sees a message from you without Wingman's marker, so it cancels the
   pending reply and starts the takeover cooldown.

Guardrails the reply model always follows: never invent facts about you, never confirm concrete
plans / money / promises on your behalf, no manipulation tactics, back off on low interest, and hand
the conversation back to you (`needs_human`) on distress, conflict, plans, or a sincere "are you a bot?".
Auto modes drop to Copilot for that message when this happens.

## Repository layout

```
docker-compose.yml           whole stack (arm64, healthchecks, restart policies, named volumes)
scripts/setup.sh             interactive bootstrap: secrets, Synapse, bridges, double puppeting
infra/postgres/init/         creates the 4 databases on first boot
infra/caddy/Caddyfile        HTTPS + basic auth in front of the dashboard
apps/wingman/                Next.js 15 dashboard + worker (one package, two Docker targets)
  prisma/                    schema + migrations (platform-agnostic: instagram | discord | kakaotalk)
  src/lib/claude/            prompts, structured outputs, prompt caching, cost logging
  src/lib/kakao.ts           KakaoTalk .txt parser (PC / Android / iOS, KO + EN)
  src/worker/                Matrix sync, ingest, job engine, Telegram, nightly tasks
  src/app/                   dashboard pages + server actions
.github/workflows/deploy.yml typecheck + build on push to main, then SSH deploy
```

## Local development

```bash
cd apps/wingman
npm ci
npx prisma generate
npm run build        # next build + esbuild worker bundle
```

`npm run dev` needs a reachable Postgres (`DATABASE_URL`) and, for the worker, a Matrix homeserver.

## Costs (rough)

| Call | Model | Typical cost |
|---|---|---|
| Live reply + subtext (prefix cached) | Sonnet 5.5, effort low | ≈ $0.01–0.02 (₩15–30) |
| Strategy refresh / nightly per active contact | Opus 5.5, effort medium | ≈ $0.10–0.30 |
| First fold-in of a large KakaoTalk import | Opus 5.5, chunked | ≈ $0.50 per ~120k characters |

The header shows exact spend (from the `usage` block of every response); `/costs` shows per-call
token counts and the cache hit rate. Hitting the monthly cap flips the app to Read-Only until the
next month or until you raise the cap.

## Important caveats

- **Terms of service.** Bridging a personal Discord account and automating Instagram DMs are
  against or at the edge of both platforms' terms, and accounts can be rate-limited or banned.
  Use Copilot mode first, keep the default human-like delays, and accept that risk knowingly.
- **The people you talk to don't know.** In Full-Auto, someone may be talking to a model without
  knowing it. The guardrails above make sure the model never claims to be human and hands sincere
  questions back to you, but decide for yourself where Full-Auto is appropriate.
- Everything (messages, dossiers, tokens) lives in your own Postgres. Back it up (see the guide).
