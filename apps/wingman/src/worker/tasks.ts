import { prisma } from "@/lib/db";
import { refreshStrategy } from "@/lib/claude/strategy";
import { BudgetExceededError } from "@/lib/claude/client";
import { enforceSpendCap } from "@/lib/spend";
import { getSettings } from "@/lib/settings";
import { kstDateKey, kstParts } from "@/lib/time";
import { log, errMsg } from "./log";
import type { Telegram } from "./telegram";

/**
 * Slow, Opus-powered work, kept off the reply path:
 *  - on-demand strategy refreshes requested from the dashboard (or after an import)
 *  - the nightly auto-sync that folds the day's chats into each dossier
 *  - spend-cap enforcement (and its Telegram alert)
 */
export class TaskRunner {
  private busy = false;
  private capAlerted = false;

  constructor(private telegram: Telegram | null) {}

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.checkCap();
      await this.processRequests();
      await this.nightly();
    } catch (e) {
      log.error("task tick failed", { e: errMsg(e) });
    } finally {
      this.busy = false;
    }
  }

  private async checkCap() {
    const r = await enforceSpendCap();
    if (r.justTripped && this.telegram && !this.capAlerted) {
      this.capAlerted = true;
      await this.telegram.send("💸 Monthly spend cap reached: Wingman switched to Read-Only (logging continues, no Claude calls, no auto-sends).");
    }
    if (r.allowed) this.capAlerted = false;
  }

  private async processRequests() {
    const queued = await prisma.contact.findMany({
      where: { strategyRequestedAt: { not: null } },
      orderBy: { strategyRequestedAt: "asc" },
      take: 3,
    });
    for (const c of queued) {
      try {
        const calls = await refreshStrategy(c.id, "strategy", { force: true });
        log.info("strategy refreshed", { contactId: c.id, calls });
        await prisma.contact.update({ where: { id: c.id }, data: { strategyRequestedAt: null, strategyError: null } });
      } catch (e) {
        await prisma.contact.update({
          where: { id: c.id },
          data: { strategyRequestedAt: null, strategyError: errMsg(e) },
        });
        log.error("strategy refresh failed", { contactId: c.id, e: errMsg(e) });
        if (e instanceof BudgetExceededError) return;
      }
    }
  }

  private async nightly() {
    const settings = await getSettings();
    const now = new Date();
    const today = kstDateKey(now);
    if (kstParts(now).hh !== settings.nightlyHourKst || settings.lastNightlyRunDate === today) return;
    await prisma.appSettings.update({ where: { id: 1 }, data: { lastNightlyRunDate: today } });

    const contacts = await prisma.contact.findMany({ where: { archived: false } });
    let refreshed = 0;
    for (const c of contacts) {
      const hasNew = await prisma.message.count({
        where: { contactId: c.id, ...(c.dossierThroughTs ? { ts: { gt: c.dossierThroughTs } } : {}) },
      });
      if (!hasNew) continue;
      try {
        await refreshStrategy(c.id, "nightly");
        refreshed++;
      } catch (e) {
        await prisma.contact.update({ where: { id: c.id }, data: { strategyError: errMsg(e) } });
        log.error("nightly refresh failed", { contactId: c.id, e: errMsg(e) });
        if (e instanceof BudgetExceededError) break;
      }
    }
    log.info("nightly sync done", { refreshed, date: today });
    if (this.telegram && refreshed) await this.telegram.send(`🌙 Nightly sync: refreshed ${refreshed} dossier(s).`);
  }
}
