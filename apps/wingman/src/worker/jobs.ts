import type { AutomationMode, JobStatus, MatrixRoom, Platform, ReplyJob } from "@prisma/client";
import { prisma } from "@/lib/db";
import { autoSendBlockers, BLOCKER_LABEL, evaluateGates } from "@/lib/gates";
import { generateReply } from "@/lib/claude/reply";
import { BudgetExceededError } from "@/lib/claude/client";
import type { ReplyOption, ReplyOutput } from "@/lib/claude/prompts";
import { getSettings } from "@/lib/settings";
import { inQuietHours, quietHoursEnd, randInt, sleep } from "@/lib/time";
import { CONNECTORS } from "@/lib/platforms";
import { computeTempo, pickDelaySec, TIMING_LABEL } from "@/lib/pacing";
import { log, errMsg } from "./log";
import type { MatrixClient } from "./matrix";
import type { Telegram } from "./telegram";
import type { IngestHooks } from "./ingest";

const OPEN: JobStatus[] = ["DEBOUNCING", "GENERATING", "AWAITING_APPROVAL", "SCHEDULED"];
const MARKER_BY_ORIGIN = { AUTO: "auto", APPROVED: "approved", DASHBOARD: "dashboard", REQUESTED: "approved" } as const;

/**
 * The automation state machine (all rows live in ReplyJob):
 *
 *  inbound msg -> DEBOUNCING (runAt = now + 15-30s, pushed back by every new bubble)
 *     -> GENERATING (Sonnet 5.5: subtext + 3 options)
 *     -> COPILOT:   AWAITING_APPROVAL (I click / tap Send)
 *     -> SEMI_AUTO: AWAITING_APPROVAL + countdown (auto-sends at sendAt unless edited / held / skipped)
 *     -> FULL_AUTO: SCHEDULED at a human delay
 *  SCHEDULED -> SENDING (typing indicator, read receipt, bubbles with gaps) -> SENT
 *
 *  A manual message from my own phone / PC (double puppet) cancels every open
 *  job for that contact and starts the takeover cooldown.
 */
export class JobEngine {
  private inflight = new Set<string>();

  constructor(
    private mx: MatrixClient,
    private telegram: Telegram | null,
  ) {}

  hooks(): IngestHooks {
    return {
      onInbound: (contactId, roomId, platform) => this.onInbound(contactId, roomId, platform),
      onManualOutbound: (contactId, roomId, platform) => this.onManualOutbound(contactId, roomId, platform),
      onNewUnlinkedRoom: (room) => this.onNewUnlinkedRoom(room),
    };
  }

  async onInbound(contactId: string, roomId: string, platform: Platform) {
    const [settings, contact] = await Promise.all([
      getSettings(),
      prisma.contact.findUnique({ where: { id: contactId } }),
    ]);
    if (!contact || contact.archived || contact.automationMode === "OFF") return;

    // Anything prepared but unsent is stale now that she said more.
    await prisma.replyJob.updateMany({
      where: { contactId, origin: "AUTO", status: { in: ["AWAITING_APPROVAL", "SCHEDULED"] } },
      data: { status: "CANCELLED", cancelReason: "superseded by a newer message", countdownActive: false },
    });

    const runAt = new Date(Date.now() + randInt(settings.debounceMinSec, settings.debounceMaxSec) * 1000);
    const existing = await prisma.replyJob.findFirst({ where: { contactId, status: "DEBOUNCING" } });
    if (existing) {
      await prisma.replyJob.update({ where: { id: existing.id }, data: { runAt, roomId, platform } });
    } else {
      await prisma.replyJob.create({
        data: { contactId, roomId, platform, mode: contact.automationMode, status: "DEBOUNCING", runAt, origin: "AUTO" },
      });
    }
    log.info("inbound queued", { contactId, platform, runAt: runAt.toISOString() });
  }

  async onManualOutbound(contactId: string, _roomId: string, platform: Platform) {
    const settings = await getSettings();
    // Whatever Wingman had queued (or is typing right now) is stale: he answered himself.
    const cancelled = await prisma.replyJob.updateMany({
      where: { contactId, status: { in: [...OPEN, "SENDING"] } },
      data: { status: "CANCELLED", cancelReason: "you replied from the app", countdownActive: false },
    });
    if (settings.takeoverCooldownMin <= 0) {
      await prisma.contact.update({ where: { id: contactId }, data: { takeoverUntil: null } });
      log.info("manual reply (no pause)", { contactId, platform, cancelled: cancelled.count });
      return;
    }
    const until = new Date(Date.now() + settings.takeoverCooldownMin * 60 * 1000);
    const contact = await prisma.contact.update({ where: { id: contactId }, data: { takeoverUntil: until } });
    log.info("manual takeover", { contactId, platform, cancelled: cancelled.count, until: until.toISOString() });
    if (this.telegram && settings.telegramTakeoverAlerts) {
      await this.telegram.send(
        `✋ Manual takeover: ${contact.name} (${CONNECTORS[platform].short}). Automation paused for ${settings.takeoverCooldownMin} min.`,
      );
    }
  }

  async onNewUnlinkedRoom(room: MatrixRoom) {
    if (!this.telegram || !room.platform) return;
    await this.telegram.send(
      `🆕 New ${CONNECTORS[room.platform].label}${room.accountName ? ` (@${room.accountName})` : ""} chat: ${room.displayName}\n"${room.lastPreview}"\nLink it to a contact in the dashboard (Unlinked Chats).`,
    );
  }

  /** Called every second by the worker. Each due job runs concurrently; claims make it safe. */
  async tick() {
    const now = new Date();
    const due = await prisma.replyJob.findMany({
      where: {
        OR: [
          { status: "DEBOUNCING", runAt: { lte: now } },
          { status: "SCHEDULED", sendAt: { lte: now } },
          { status: "AWAITING_APPROVAL", countdownActive: true, sendAt: { lte: now } },
        ],
      },
      orderBy: { createdAt: "asc" },
      take: 20,
    });
    for (const job of due) {
      if (this.inflight.has(job.id)) continue;
      this.inflight.add(job.id);
      void this.run(job)
        .catch((e) => log.error("job failed", { jobId: job.id, e: errMsg(e) }))
        .finally(() => this.inflight.delete(job.id));
    }
  }

  private async claim(job: ReplyJob, from: JobStatus, to: JobStatus, extra: Record<string, unknown> = {}) {
    const r = await prisma.replyJob.updateMany({ where: { id: job.id, status: from }, data: { status: to, ...extra } });
    return r.count === 1;
  }

  private async run(job: ReplyJob) {
    if (job.status === "DEBOUNCING") return this.resolve(job);
    if (job.status === "AWAITING_APPROVAL") return this.countdownExpired(job);
    if (job.status === "SCHEDULED") return this.send(job);
  }

  /** Debounce finished: ask Claude, then route by the effective mode. */
  private async resolve(job: ReplyJob) {
    if (!(await this.claim(job, "DEBOUNCING", "GENERATING"))) return;
    const [settings, contact] = await Promise.all([
      getSettings(),
      prisma.contact.findUniqueOrThrow({ where: { id: job.contactId } }),
    ]);
    if (contact.automationMode === "OFF" && job.origin === "AUTO") {
      await prisma.replyJob.update({ where: { id: job.id }, data: { status: "CANCELLED", cancelReason: "contact set to Off" } });
      return;
    }
    const gates = evaluateGates(settings, contact, job.platform);
    if (!gates.mayGenerate) {
      await prisma.replyJob.update({
        where: { id: job.id },
        data: { status: "CANCELLED", cancelReason: "Read-only: monthly spend cap reached" },
      });
      return;
    }

    let out: ReplyOutput & { costUsd: number };
    try {
      out = await generateReply({ contactId: contact.id, platform: job.platform, steer: job.steer ?? undefined });
    } catch (e) {
      const budget = e instanceof BudgetExceededError;
      await prisma.replyJob.update({
        where: { id: job.id },
        data: { status: budget ? "CANCELLED" : "FAILED", error: errMsg(e), cancelReason: budget ? "spend cap" : null },
      });
      if (budget && this.telegram) await this.telegram.send("💸 Monthly spend cap reached. Wingman is Read-Only.");
      log.error("generation failed", { jobId: job.id, e: errMsg(e) });
      return;
    }

    // Did a takeover or newer message cancel us while Claude was thinking?
    const still = await prisma.replyJob.findUnique({ where: { id: job.id } });
    if (!still || still.status !== "GENERATING") return;
    const newer = await prisma.replyJob.count({
      where: { contactId: contact.id, status: "DEBOUNCING", createdAt: { gt: job.createdAt } },
    });
    if (newer > 0 && job.origin === "AUTO") {
      await prisma.replyJob.update({ where: { id: job.id }, data: { status: "CANCELLED", cancelReason: "superseded" } });
      return;
    }

    let mode: AutomationMode = job.origin === "REQUESTED" ? "COPILOT" : gates.effective;
    if (out.needs_human && mode !== "COPILOT") mode = "COPILOT";
    const best: ReplyOption | undefined = out.options[out.recommended];
    const common = {
      subtext: out.subtext as unknown as object,
      options: out.options as unknown as object,
      recommended: out.recommended,
      needsHuman: out.needs_human,
      needsHumanReason: out.needs_human_reason || null,
      mode,
    };
    const blockedNote = gates.blockers.length ? gates.blockers.map((b) => BLOCKER_LABEL[b]).join(", ") : null;

    if (!out.should_reply && job.origin === "AUTO" && (mode === "FULL_AUTO" || mode === "SEMI_AUTO")) {
      await prisma.replyJob.update({
        where: { id: job.id },
        data: { ...common, status: "SKIPPED", cancelReason: "Claude: no reply needed right now" },
      });
      return;
    }

    if (mode === "FULL_AUTO" && best) {
      const sinceInbound = contact.lastInboundAt ? Date.now() - contact.lastInboundAt.getTime() : 0;
      const recent = await prisma.message.findMany({
        where: { contactId: contact.id, ts: { gt: new Date(Date.now() - 7 * 24 * 3600 * 1000) } },
        orderBy: { ts: "desc" },
        take: 120,
        select: { ts: true, direction: true },
      });
      const tempo = computeTempo(recent.reverse());
      const delaySec = pickDelaySec(out.reply_timing, tempo, settings.replyDelayMinSec, settings.replyDelayMaxSec);
      let sendAt = new Date(Date.now() + Math.max(2000, delaySec * 1000 - sinceInbound));
      if (settings.quietHoursEnabled && settings.quietMode === "delay" && inQuietHours(sendAt, settings.quietStart, settings.quietEnd)) {
        sendAt = new Date(quietHoursEnd(sendAt, settings.quietEnd).getTime() + randInt(5, 40) * 60 * 1000);
      }
      const timing = `${TIMING_LABEL[out.reply_timing]}${out.timing_reason ? `: ${out.timing_reason}` : ""}`;
      await prisma.replyJob.update({
        where: { id: job.id },
        data: { ...common, subtext: { ...out.subtext, timing }, status: "SCHEDULED", sendAt, finalBubbles: best.bubbles },
      });
      log.info("full-auto scheduled", { jobId: job.id, timing: out.reply_timing, delaySec, sendAt: sendAt.toISOString() });
      return;
    }

    if (mode === "SEMI_AUTO" && best) {
      const sendAt = new Date(Date.now() + settings.semiAutoCountdownSec * 1000);
      const updated = await prisma.replyJob.update({
        where: { id: job.id },
        data: { ...common, status: "AWAITING_APPROVAL", countdownActive: true, sendAt, finalBubbles: best.bubbles },
      });
      if (this.telegram) await this.telegram.jobCard(updated, contact.name, out, "SEMI_AUTO");
      return;
    }

    // COPILOT (configured, downgraded by a blocker, escalated by needs_human, or requested)
    const updated = await prisma.replyJob.update({
      where: { id: job.id },
      data: {
        ...common,
        status: "AWAITING_APPROVAL",
        countdownActive: false,
        finalBubbles: best?.bubbles ?? [],
        cancelReason: blockedNote,
      },
    });
    const alert =
      job.notifyTelegram ||
      out.needs_human ||
      (settings.telegramCopilotAlerts && job.origin === "AUTO" && !gates.takeoverActive);
    if (this.telegram && alert) await this.telegram.jobCard(updated, contact.name, out, "COPILOT");
  }

  /** Semi-Auto countdown hit zero: send unless something now blocks automation. */
  private async countdownExpired(job: ReplyJob) {
    const [settings, contact] = await Promise.all([
      getSettings(),
      prisma.contact.findUniqueOrThrow({ where: { id: job.contactId } }),
    ]);
    const blockers = autoSendBlockers(settings, contact, job.platform);
    if (blockers.length) {
      await prisma.replyJob.updateMany({
        where: { id: job.id, status: "AWAITING_APPROVAL" },
        data: { countdownActive: false, cancelReason: `Held: ${blockers.map((b) => BLOCKER_LABEL[b]).join(", ")}` },
      });
      return;
    }
    if (!(await this.claim(job, "AWAITING_APPROVAL", "SCHEDULED", { countdownActive: false, sendAt: new Date() }))) return;
    const fresh = await prisma.replyJob.findUniqueOrThrow({ where: { id: job.id } });
    await this.send(fresh);
  }

  /** Human-paced send: read receipt, typing indicator, bubbles with natural gaps. */
  private async send(job: ReplyJob) {
    if (!(await this.claim(job, "SCHEDULED", "SENDING"))) return;
    const auto = job.origin === "AUTO";
    const settings = await getSettings();

    if (auto) {
      const contact = await prisma.contact.findUniqueOrThrow({ where: { id: job.contactId } });
      const blockers = autoSendBlockers(settings, contact, job.platform);
      if (blockers.length) {
        await prisma.replyJob.update({
          where: { id: job.id },
          data: {
            status: "AWAITING_APPROVAL",
            countdownActive: false,
            cancelReason: `Held: ${blockers.map((b) => BLOCKER_LABEL[b]).join(", ")}`,
          },
        });
        return;
      }
      if (settings.quietHoursEnabled && settings.quietMode === "delay" && inQuietHours(new Date(), settings.quietStart, settings.quietEnd)) {
        const sendAt = new Date(quietHoursEnd(new Date(), settings.quietEnd).getTime() + randInt(5, 40) * 60 * 1000);
        await prisma.replyJob.update({ where: { id: job.id }, data: { status: "SCHEDULED", sendAt } });
        return;
      }
    }

    const bubbles = ((job.finalBubbles as string[] | null) ?? []).map((b) => b.trim()).filter(Boolean);
    if (!bubbles.length) {
      await prisma.replyJob.update({ where: { id: job.id }, data: { status: "FAILED", error: "nothing to send" } });
      return;
    }

    const room = await prisma.matrixRoom.findUnique({ where: { id: job.roomId } });
    if (!room || !room.platform) {
      await prisma.replyJob.update({ where: { id: job.id }, data: { status: "FAILED", error: "room not found" } });
      return;
    }

    const lastIn = await prisma.message.findFirst({
      where: { roomId: room.id, direction: "IN" },
      orderBy: { ts: "desc" },
    });
    if (lastIn && !lastIn.eventId.startsWith("kakao:")) await this.mx.readReceipt(room.id, lastIn.eventId);

    const marker = MARKER_BY_ORIGIN[job.origin];
    const sent: string[] = [];
    try {
      for (let i = 0; i < bubbles.length; i++) {
        const text = bubbles[i];
        if (auto || i > 0) {
          // ~5-6 chars/sec thumb typing, clamped; first bubble of a manual approval goes immediately
          const typingMs = Math.min(6000, Math.max(900, text.length * 170)) + (i > 0 ? randInt(1000, 2000) : 0);
          await this.mx.typing(room.id, true, typingMs + 2000);
          await sleep(typingMs);
        }
        if (auto) {
          const now = await prisma.replyJob.findUnique({ where: { id: job.id }, select: { status: true } });
          if (now?.status !== "SENDING") throw new Error("aborted mid-send: you replied yourself");
          const c = await prisma.contact.findUniqueOrThrow({ where: { id: job.contactId } });
          const s = await getSettings();
          const late = autoSendBlockers(s, c, job.platform);
          if (late.length) throw new Error(`aborted mid-send: ${late.map((b) => BLOCKER_LABEL[b]).join(", ")}`);
        }
        const eventId = await this.mx.sendText(room.id, text, marker);
        sent.push(eventId);
        await prisma.message
          .create({
            data: {
              eventId,
              roomId: room.id,
              contactId: job.contactId,
              platform: room.platform,
              direction: "OUT",
              origin: auto ? "WINGMAN_AUTO" : job.origin === "DASHBOARD" ? "WINGMAN_DASHBOARD" : "WINGMAN_APPROVED",
              senderName: "me",
              body: text,
              ts: new Date(),
            },
          })
          .catch(() => undefined); // sync may have stored it first
      }
      await this.mx.typing(room.id, false);
      await prisma.replyJob.update({ where: { id: job.id }, data: { status: "SENT", sentEventIds: sent } });
      await prisma.contact.update({ where: { id: job.contactId }, data: { lastOutboundAt: new Date() } });
      log.info("sent", { jobId: job.id, bubbles: sent.length, origin: job.origin });
    } catch (e) {
      await this.mx.typing(room.id, false);
      await prisma.replyJob.update({
        where: { id: job.id },
        data: { status: sent.length ? "SENT" : "CANCELLED", sentEventIds: sent, error: errMsg(e) },
      });
      log.warn("send interrupted", { jobId: job.id, e: errMsg(e) });
    }
  }
}
