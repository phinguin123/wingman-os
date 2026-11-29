# Wingman OS: architecture and core logic

Context document for engineers and AI assistants working on this repo. It explains what each part
does, how a message flows from Instagram/Discord to a Claude-written reply, and where to change
things. Setup and operations are in [DEPLOYMENT.md](DEPLOYMENT.md).

## 1. What it is

Wingman is a self-hosted DM copilot. It mirrors the owner's Instagram and Discord DMs through
Matrix bridges, keeps a per-contact memory and strategy, and has Claude draft replies in the owner's
own voice. Per contact, it can only suggest (Copilot), send after a countdown (Semi-Auto), or send by
itself with human-like timing (Full-Auto). Everything is controlled from a Next.js dashboard and
optionally from Telegram.

Times are KST (Asia/Seoul). Prompts are English; generated text and analysis are Korean.

## 2. Runtime layout (docker-compose.yml)

| Service | Role |
|---|---|
| `postgres` | One server, separate databases: `wingman` (app), `synapse`, `mautrix_instagram`, `mautrix_discord`. |
| `synapse` | Private Matrix homeserver (`wingman.local`). Never exposed publicly. |
| `mautrix-instagram` | `dock.mau.dev/mautrix/meta:ig-latest` (bridgev2). Supports several Instagram logins per Matrix user. |
| `mautrix-discord` | Discord bridge (one login). |
| `element` | Element Web on 127.0.0.1:8088, only used for bridge logins / debugging. |
| `wingman-migrate` | One-shot `prisma migrate deploy` before app/worker start. |
| `wingman-app` | Next.js 15 dashboard + server actions (port 3000, bound to 127.0.0.1). |
| `wingman-worker` | Long-running Node process: Matrix sync, job engine, Claude calls, Telegram bot, nightly tasks. |
| `caddy` (profile `caddy`) | HTTPS reverse proxy with Let's Encrypt and basic auth in front of the app. Enabled via `COMPOSE_PROFILES=caddy` and `WINGMAN_DOMAIN` in `.env`. Config: `infra/caddy/Caddyfile`. |

Deploys: push to `main` → `.github/workflows/deploy.yml` SSHes to the server and runs
`docker compose up -d --build --remove-orphans`. The Dockerfile (`apps/wingman/Dockerfile`) builds two
targets from one image: `app` (`next start`) and `worker` (esbuild bundle `dist/worker.cjs`, npm
packages kept external).

How the bridges hook in: each bridge is a Matrix appservice. Every remote person is a Matrix "ghost"
user (`@instagram_<id>`, `@discord_<id>`). Double puppeting makes the owner's own messages (including
ones typed on the phone) appear as the owner's Matrix user (`@admin`). Wingman logs in to Matrix as
that same user, so it sees every DM room and sends as the owner.

## 3. Code map (`apps/wingman/src`)

### Worker (`worker/`)
| File | Responsibility |
|---|---|
| `index.ts` | Entry point. Connects to Matrix (retries), auto-joins bridge invites, runs `/sync` long-poll, backfills new DM rooms, fills sync gaps, starts the loops: `JobEngine.tick` every 1s, `TaskRunner.tick` every 10s, `AccountSync.sync` every 60s, heartbeat every 15s. |
| `matrix.ts` | Minimal Matrix client-server API client (login, sync, messages, send, typing, read receipts). Outgoing Wingman messages carry `content["com.wingman.origin"]` (`WINGMAN_MARKER`) so ingest can tell them apart from messages typed in the app. |
| `ingest.ts` | `Ingestor`: classifies rooms (DM / GROUP / MANAGEMENT / UNKNOWN by ghost membership), upserts `MatrixRoom`, stores each event as a `Message` with direction and origin, and fires hooks: `onInbound` (her live message in a linked room), `onManualOutbound` (owner replied from the phone), `onNewUnlinkedRoom`. Events older than 3 min (backfill, restarts) never trigger anything. |
| `jobs.ts` | `JobEngine`: the reply state machine (section 5). Also the human-paced sender (read receipt, typing indicator, bubble gaps). |
| `tasks.ts` | `TaskRunner`: spend-cap enforcement, queued strategy refreshes, and the nightly dossier sync (Opus). |
| `telegram.ts` | Optional Telegram bot: job cards with inline Send / Skip / option buttons, `/pause`, `/resume`, `/status`, `/read`. |
| `accounts.ts` | `AccountSync`: reads the Instagram bridge DB (read-only, raw SQL via a second PrismaClient) to tag each room with the Instagram login it belongs to (`MatrixRoom.accountId/accountName`), and stores the login list in `WorkerState.bridgeAccounts`. |
| `log.ts` | JSON-line logger. |

### Shared logic (`lib/`)
| File | Responsibility |
|---|---|
| `db.ts` | Prisma client singleton. |
| `settings.ts` | `getSettings()` (single `AppSettings` row), `getProfile(id?)` / `getDefaultProfile()` / `listProfiles()` for `MyProfile`, `getWorkerState()`. |
| `gates.ts` | `evaluateGates()`: decides the *effective* mode for a contact right now. Blockers: global kill switch (`automationActive=false`), per-platform auto-reply off, manual takeover, Read-Only (spend cap), quiet hours in "pause" mode, KakaoTalk. Any blocker downgrades Semi/Full-Auto to Copilot. `autoSendBlockers()` is re-checked right before every automatic send. |
| `pacing.ts` | Full-Auto reply timing. `computeTempo()` (both sides' recent reply latencies, live back-and-forth detection, unanswered streak), `renderTempo()` (line for the prompt), `pickDelaySec()` (Claude picks a bucket; code picks the exact delay, half-weighted toward mirroring her pace, clamped by settings). |
| `platforms.ts` | Connector registry (`CONNECTORS`): label, ghost prefix, bridge bot localpart, badge colour. Adding a live platform = a new entry here + a bridge. |
| `jobs-shared.ts` | `approve()` (used by dashboard and Telegram), `holdAllAuto()`. |
| `spend.ts`, `pricing.ts` | Per-call cost from token usage, monthly cap → Read-Only. Models: replies `claude-sonnet-5-5`, strategy `claude-opus-5-5`. |
| `kakao.ts` | Parser for KakaoTalk `.txt` exports (history import only, never replied to). |
| `auth.ts`, `../middleware.ts` | PIN login, signed session cookie (`wm_session`), route protection. |
| `time.ts` | KST helpers, quiet-hours math, `randInt`, `sleep`. |
| `labels.ts` | Display labels and colours for enums. |

### Claude (`lib/claude/`)
| File | Responsibility |
|---|---|
| `client.ts` | `callStructured()`: the only path to the API. Enforces the spend cap first, streams with adaptive thinking at a given effort, forces JSON output via `output_config.format` (json_schema), enables server-side refusal fallback, and writes exact usage/cost to `UsageLog`. |
| `prompts.ts` | `REPLY_CORE` and `STRATEGY_CORE` (static system prompts), `REPLY_SCHEMA` / `STRATEGY_SCHEMA`, and renderers `renderProfile`, `renderContact`, `renderTranscript`. |
| `reply.ts` | `generateReply()`: builds the reply call. |
| `strategy.ts` | `refreshStrategy()` and `computeStats()`: builds the dossier/playbook call. |

### Dashboard (`app/`, `components/`)
- `app/actions.ts`: every mutation is a server action here (settings, profiles, contacts, modes,
  linking rooms, approve/skip/hold jobs, manual send, memories, KakaoTalk import, strategy requests).
  Each starts with `requireAuth()`.
- Pages under `app/(dash)/`: `page.tsx` (Home: job queue, takeovers, worker status), `contacts/`
  (list with one-click mode and profile pickers), `contacts/[id]/` (tabs: timeline, strategy, memory,
  settings, import), `unlinked/` (assign bridge rooms to contacts), `profile/` (several "My
  Profiles" = texting styles), `rules/` (general AI rules for every conversation), `settings/`, `costs/`.
- `components/client.tsx` (job panel, composer, kill switch), `feedback.tsx` (`ActionForm`,
  `runAction`, toasts), `ModeSwitcher.tsx`, `ProfilePicker.tsx`, `ui.tsx` (badges, nav, sidebar).
- `app/api/health/route.ts`: unauthenticated health check.

## 4. Data model (`prisma/schema.prisma`)

- **AppSettings** (one row, id 1): kill switch, per-platform switches, takeover cooldown, debounce,
  Full-Auto delay floor/ceiling, Semi-Auto countdown, quiet hours, spend cap, effort levels,
  nightly hour, Telegram alert toggles, prompt history size.
- **MyProfile** (many): the owner's facts and texting style (voice samples, laugh style, bubble
  length, anti-slop rules...). One is `isDefault`. `mirrorPastMessages=false` tells the reply model
  that the profile's style beats the owner's past messages in the transcript.
- **Contact**: a person, not a chat. Goal, momentum, speech level, `automationMode`
  (OFF / COPILOT / SEMI_AUTO / FULL_AUTO), optional `profileId` (null = default profile),
  `takeoverUntil`, private notes, `dossier`, `strategy` (JSON playbook), `dossierThroughTs`.
- **MatrixRoom**: one bridged chat. `platform`, `kind`, ghost `remoteUserId`, `contactId` (null =
  unlinked; never auto-replied), `accountId/accountName` (which Instagram login), `ignored`.
  Several rooms (e.g. Instagram + Discord) can link to one contact and share one timeline.
- **Message**: every message, keyed by Matrix `eventId` (or `kakao:<hash>`). `direction` IN/OUT,
  `origin` (CONTACT, NATIVE_APP = owner typed on phone, WINGMAN_AUTO / APPROVED / DASHBOARD, IMPORT),
  `kind` (text, image, story_reply, reel_share...).
- **MemoryItem**: facts about a contact. `AUTO` items are replaced on each strategy refresh; `MANUAL`
  items are kept.
- **ReplyJob**: one reply attempt (section 5). Stores the Claude output (`options`, `subtext`,
  `recommended`), chosen `finalBubbles`, `sendAt`, countdown state, `sentEventIds`.
- **UsageLog**: one row per Claude call with tokens and USD.
- **WorkerState** (one row): Matrix token / device / `nextBatch`, heartbeat, Telegram offset,
  `bridgeAccounts`.

## 5. Core flow: inbound message → reply

1. **Ingest.** `/sync` delivers an event. `Ingestor.handleEvent` stores it. If it is from her, in a
   linked room, and less than 3 min old → `JobEngine.onInbound`.
2. **Debounce.** `onInbound` cancels any unsent AUTO job for that contact (she said more, so it is
   stale) and creates or extends one `DEBOUNCING` job with `runAt = now + debounce` (15–30s by
   default). More bubbles from her keep pushing `runAt` back.
3. **Generate.** `tick()` claims due jobs atomically (`claim()` = conditional `updateMany` on the
   status) → `GENERATING` → `generateReply()`:
   - System blocks (cached): `REPLY_CORE` → `renderProfile(profile for this contact)` →
     `renderContact(contact, memories, platforms)` (dossier + playbook + memory).
   - User turn (not cached): the last N messages as a transcript, current KST time, reply channel,
     the tempo line, an optional steer, and how strongly to mirror his past messages.
   - Output (`REPLY_SCHEMA`): `subtext` (read, mood, interest, what_they_want), `should_reply`,
     `needs_human` + reason, 3 `options` (label, 1–3 bubbles, why), `recommended`, `reply_timing`,
     `timing_reason`.
4. **Decide the mode.** `evaluateGates()` gives the effective mode. `needs_human` forces Copilot.
   Requested suggestions ("suggest now", Telegram `/read`) are always Copilot. If
   `should_reply=false` in an auto mode → `SKIPPED`.
   - **FULL_AUTO**: `pickDelaySec(reply_timing, tempo, min, max)` → `SCHEDULED` at `sendAt`
     (pushed past quiet hours in "delay" mode). The card shows the timing label and reason.
   - **SEMI_AUTO**: `AWAITING_APPROVAL` with a countdown. If nobody skips or holds it, it sends when
     the countdown ends (after re-checking blockers).
   - **COPILOT**: `AWAITING_APPROVAL`; the owner picks or edits an option in the dashboard or
     Telegram → `approve()` → `SCHEDULED` now.
5. **Send.** `send()` re-checks `autoSendBlockers` for automatic sends, sets a read receipt, then for
   each bubble shows typing for ~170 ms per character (0.9–6s) plus gaps, sends with the Wingman
   marker, and aborts if the job left `SENDING` (the owner replied). Ends as `SENT`, or `FAILED` /
   `CANCELLED`.
6. **Manual takeover.** When the owner types a reply on the phone (`NATIVE_APP`),
   `onManualOutbound` cancels open and sending jobs. With `takeoverCooldownMin > 0` the contact is
   paused (`takeoverUntil`). With 0 there is no pause: the manual reply only cancels what was
   queued.

Job statuses: `DEBOUNCING → GENERATING → AWAITING_APPROVAL | SCHEDULED → SENDING → SENT`, plus
`SKIPPED`, `CANCELLED`, `FAILED`.

## 6. Strategy and memory (slow path, Opus)

`refreshStrategy(contactId, purpose)` runs from `TaskRunner`, either when requested from the
dashboard / after an import, or nightly at `nightlyHourKst` for contacts with new messages.
- Takes messages after `dossierThroughTs`, splits them into chunks by `strategyCharBudget`, and runs
  one call per chunk. Each call gets the previous dossier, playbook and memories, 30 messages of
  lead-in, and `computeStats()` (30-day latencies, counts, who starts conversations).
- Output (`STRATEGY_SCHEMA`): `dossier` (Korean, ~600–1000 words, replaces the old one),
  `momentum`, `compatibility`, `playbook` (stage, positioning, pacing, next_moves, dos, donts,
  traps), `memory_items`.
- Saves the strategy JSON, replaces AUTO memories, advances `dossierThroughTs`. The reply model reads
  all of this via `renderContact`.

## 7. Safety rails built into the logic

- Nothing is ever sent in an unlinked room; history from backfill or restarts never triggers a reply.
- Global kill switch, per-platform switches, per-contact mode, takeover, quiet hours, and a monthly
  spend cap that flips the system to Read-Only. All are checked again right before each auto-send.
- `REPLY_CORE` hard rules: no invented facts or availability, no commitments to dates, places or
  money, no manipulation, respect disinterest, and hand off to the human (`needs_human`) for plans,
  distress, conflict, money, sexual content, or a sincere "are you a bot?".
- Full-Auto never double-texts: `should_reply=false` when his message is already the last one.

## 8. Where to change things

| Goal | Edit |
|---|---|
| The owner's general conversation rules | Edited on `/rules` (`AppSettings.conversationRules`, null = starter rules in `lib/claude/rules.ts`). Rendered by `renderRules()` as a system block after the core prompt, for replies and strategy. They beat the style defaults, never the honesty / hand-off / no-double-text rules; profile rules beat them. |
| Reply voice, rules, output shape | `lib/claude/prompts.ts` (`REPLY_CORE`, `REPLY_SCHEMA`), then the `ReplyOutput` type and `sanitize()` in `reply.ts`. |
| What context the reply model sees | `lib/claude/reply.ts` (user turn) and `renderContact` / `renderProfile` in `prompts.ts`. Keep volatile data in the user turn so the system blocks stay cacheable. |
| Timing behaviour | `lib/pacing.ts` (`RANGE`, mirroring weight, live cap) and the timing section of `REPLY_CORE`. |
| When automation may act | `lib/gates.ts`. |
| Job lifecycle | `worker/jobs.ts`. |
| A new platform | Bridge service in `docker-compose.yml`, entry in `lib/platforms.ts`, `Platform` enum in the schema. |
| Schema | `prisma/schema.prisma` plus a new folder under `prisma/migrations/` (applied on deploy by `wingman-migrate`). |

## 9. Development notes

- Typecheck: `npx tsc --noEmit -p .` in `apps/wingman`. The server is ARM64, and the repo is
  typically checked with `node:22-bookworm-slim` in Docker.
- Server actions return `{ ok: "toast text" }` or `{ error: "..." }`; `runAction` shows `ok` as the
  toast, so return nothing when the client supplies its own success message.
- Several statements in one `psql -c` run as one transaction: one error rolls back all of them.
- Work in progress (uncommitted in the server checkout at the time of writing): Google Calendar via
  a secret iCal URL. `CalendarEvent` model, `AppSettings.calendarUrls/calendarBusyRules`, a
  migration and the `ical.js` dependency exist. The worker sync, prompt wiring and UI do not.
