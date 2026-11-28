import { utimes, writeFile } from "node:fs/promises";
import { prisma } from "@/lib/db";
import { getSettings, getWorkerState } from "@/lib/settings";
import { isBridgeBot, platformForGhost } from "@/lib/platforms";
import { Ingestor } from "./ingest";
import { AccountSync } from "./accounts";
import { JobEngine } from "./jobs";
import { log, errMsg } from "./log";
import { MatrixClient, MatrixError } from "./matrix";
import { TaskRunner } from "./tasks";
import { Telegram } from "./telegram";

const HEARTBEAT_FILE = "/tmp/worker-heartbeat";
let stopping = false;

function env(name: string, required = true): string {
  const v = process.env[name] ?? "";
  if (required && !v) throw new Error(`Missing env ${name}`);
  return v;
}

async function connectMatrix(): Promise<MatrixClient> {
  const mx = new MatrixClient(env("MATRIX_HOMESERVER_URL"));
  const state = await getWorkerState();
  if (state.accessToken) {
    mx.accessToken = state.accessToken;
    try {
      const who = await mx.whoami();
      mx.userId = who.user_id;
      return mx;
    } catch (e) {
      log.warn("stored Matrix token rejected, logging in again", { e: errMsg(e) });
    }
  }
  const res = await mx.login(env("MATRIX_ADMIN_USER"), env("MATRIX_ADMIN_PASSWORD"), state.deviceId);
  await prisma.workerState.update({
    where: { id: 1 },
    data: { accessToken: res.access_token, deviceId: res.device_id, userId: res.user_id },
  });
  log.info("logged in to Matrix", { userId: res.user_id });
  return mx;
}

async function heartbeat(ok: boolean, lastError?: string | null) {
  const now = new Date();
  await writeFile(HEARTBEAT_FILE, now.toISOString()).catch(() => undefined);
  await utimes(HEARTBEAT_FILE, now, now).catch(() => undefined);
  await prisma.workerState
    .update({ where: { id: 1 }, data: { heartbeatAt: now, matrixOk: ok, ...(lastError !== undefined ? { lastError } : {}) } })
    .catch(() => undefined);
}

async function syncLoop(mx: MatrixClient, ingest: Ingestor) {
  let state = await getWorkerState();
  let since = state.nextBatch;
  let initial = !since;
  let backoff = 2000;
  if (initial) log.info("initial sync: history is stored but never replied to");

  while (!stopping) {
    try {
      const res = await mx.sync(since);
      const live = !initial;

      for (const [roomId, inv] of Object.entries(res.rooms?.invite ?? {})) {
        const inviteEv = inv.invite_state?.events?.find((e) => e.type === "m.room.member" && e.state_key === mx.userId);
        const from = inviteEv?.sender ?? "";
        if (isBridgeBot(from) || platformForGhost(from)) {
          await mx.joinRoom(roomId).catch((e) => log.warn("auto-join failed", { roomId, e: errMsg(e) }));
          log.info("joined bridge room", { roomId, from });
        }
      }

      for (const [roomId, jr] of Object.entries(res.rooms?.join ?? {})) {
        if ((jr.state?.events ?? []).some((e) => e.type === "m.room.member")) ingest.invalidate(roomId);
        for (const ev of jr.timeline?.events ?? []) {
          try {
            await ingest.handleEvent(roomId, ev, live);
          } catch (e) {
            log.error("event failed", { roomId, eventId: ev.event_id, e: errMsg(e) });
          }
        }
        const room = await ingest.ensureRoom(roomId).catch(() => null);
        if (room?.kind === "DM" && !room.backfilled) {
          await ingest.backfill(roomId, jr.timeline?.prev_batch).catch((e) => log.warn("backfill failed", { roomId, e: errMsg(e) }));
        } else if (room?.kind === "DM" && live && jr.timeline?.limited && jr.timeline.prev_batch) {
          // gap since last sync: fetch what we missed (stored as history, no triggers)
          const r = await mx.messages(roomId, jr.timeline.prev_batch, 100).catch(() => null);
          for (const ev of r?.chunk ?? []) await ingest.handleEvent(roomId, ev, false).catch(() => undefined);
        }
      }

      since = res.next_batch;
      initial = false;
      await prisma.workerState.update({ where: { id: 1 }, data: { nextBatch: since, matrixOk: true, lastError: null } });
      backoff = 2000;
    } catch (e) {
      if (stopping) break;
      if (e instanceof MatrixError && e.status === 401) {
        log.warn("Matrix token invalid, re-authenticating");
        await prisma.workerState.update({ where: { id: 1 }, data: { accessToken: null } });
        try {
          const fresh = await connectMatrix();
          mx.accessToken = fresh.accessToken;
          mx.userId = fresh.userId;
          continue;
        } catch (le) {
          log.error("re-login failed", { e: errMsg(le) });
        }
      }
      log.warn("sync error", { e: errMsg(e), backoffMs: backoff });
      await heartbeat(false, errMsg(e));
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(backoff * 2, 60000);
      state = await getWorkerState();
    }
  }
}

function every(ms: number, fn: () => Promise<void>) {
  const loop = async () => {
    while (!stopping) {
      try {
        await fn();
      } catch (e) {
        log.error("loop error", { e: errMsg(e) });
      }
      await new Promise((r) => setTimeout(r, ms));
    }
  };
  void loop();
}

async function main() {
  log.info("wingman-worker starting");
  await getSettings();
  await getWorkerState();
  await heartbeat(false);

  if (!process.env.ANTHROPIC_API_KEY) log.warn("ANTHROPIC_API_KEY is empty: replies and strategy will fail");

  const tgToken = process.env.TELEGRAM_BOT_TOKEN;
  const tgChat = process.env.TELEGRAM_ADMIN_CHAT_ID;
  const telegram = tgToken && tgChat ? new Telegram(tgToken, tgChat) : null;
  if (telegram) void telegram.run(() => stopping);

  // Keep the heartbeat alive even while Matrix is still coming up.
  let matrixReady = false;
  every(15000, () => heartbeat(matrixReady));

  let mx: MatrixClient | null = null;
  let delay = 3000;
  while (!mx && !stopping) {
    try {
      mx = await connectMatrix();
    } catch (e) {
      log.warn("Matrix not ready yet", { e: errMsg(e), retryMs: delay });
      await prisma.workerState.update({ where: { id: 1 }, data: { lastError: errMsg(e) } }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 60000);
    }
  }
  if (!mx) return;
  matrixReady = true;

  const engine = new JobEngine(mx, telegram);
  const accounts = new AccountSync();
  const ingest = new Ingestor(mx, mx.userId!, engine.hooks(), accounts);
  const tasks = new TaskRunner(telegram);

  every(1000, () => engine.tick());
  every(10000, () => tasks.tick());
  every(60000, () => accounts.sync());
  await syncLoop(mx, ingest);
}

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    log.info(`received ${sig}, shutting down`);
    stopping = true;
    setTimeout(() => process.exit(0), 3000);
  });
}

main().catch((e) => {
  log.error("fatal", { e: errMsg(e) });
  process.exit(1);
});
