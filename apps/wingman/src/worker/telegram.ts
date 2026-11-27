import type { AutomationMode, ReplyJob } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { ReplyOption, ReplyOutput } from "@/lib/claude/prompts";
import { CONNECTORS } from "@/lib/platforms";
import { MODE_LABEL } from "@/lib/labels";
import { fmtKrw, fmtUsd, spendSummary } from "@/lib/spend";
import { getSettings, getWorkerState } from "@/lib/settings";
import { log, errMsg } from "./log";
import { approve, holdAllAuto } from "@/lib/jobs-shared";

interface TgUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number };
    text?: string;
    reply_to_message?: { message_id: number };
  };
  callback_query?: {
    id: string;
    data?: string;
    message?: { message_id: number; chat: { id: number } };
  };
}

type Button = { text: string; callback_data: string };

/**
 * Optional companion bot (long polling, no webhook, no public endpoint needed).
 * Only the configured admin chat id is obeyed.
 *   /pause /resume /status /read <name> /help
 *   Inline buttons on suggestion cards: Send / Edit / Skip / Hold
 */
export class Telegram {
  private base: string;
  private chatId: string;

  constructor(token: string, chatId: string) {
    this.base = `https://api.telegram.org/bot${token}`;
    this.chatId = chatId;
  }

  private async api<T = unknown>(method: string, body: Record<string, unknown>, timeoutMs = 15000): Promise<T> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.base}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const json = (await res.json()) as { ok: boolean; result: T; description?: string };
      if (!json.ok) throw new Error(`telegram ${method}: ${json.description}`);
      return json.result;
    } finally {
      clearTimeout(t);
    }
  }

  async send(text: string, buttons?: Button[][], extra: Record<string, unknown> = {}): Promise<number | null> {
    try {
      const r = await this.api<{ message_id: number }>("sendMessage", {
        chat_id: this.chatId,
        text: text.slice(0, 4000),
        disable_web_page_preview: true,
        ...(buttons ? { reply_markup: { inline_keyboard: buttons } } : {}),
        ...extra,
      });
      return r.message_id;
    } catch (e) {
      log.warn("telegram send failed", { e: errMsg(e) });
      return null;
    }
  }

  private async edit(messageId: number, text: string) {
    try {
      await this.api("editMessageText", { chat_id: this.chatId, message_id: messageId, text: text.slice(0, 4000) });
    } catch {
      /* message may be too old or unchanged */
    }
  }

  async jobCard(job: ReplyJob, contactName: string, out: ReplyOutput, mode: AutomationMode) {
    const s = out.subtext;
    const head = `💬 ${contactName} · ${CONNECTORS[job.platform].short} · ${MODE_LABEL[mode]}`;
    const warn = out.needs_human ? `\n⚠️ Needs you: ${out.needs_human_reason}` : "";
    const opts = out.options
      .map((o: ReplyOption, i: number) => `${i === out.recommended ? "★" : `${i + 1}.`} [${o.label}] ${o.bubbles.join(" ⏎ ")}`)
      .join("\n");
    const countdown =
      mode === "SEMI_AUTO" && job.sendAt
        ? `\n⏱ Auto-sends ★ in ${Math.round((job.sendAt.getTime() - Date.now()) / 1000)}s unless you act.`
        : "";
    const text = `${head}${warn}\n\n🧠 ${s.read}\n(mood: ${s.mood} · interest: ${s.interest})\n\n${opts}${countdown}`;

    const buttons: Button[][] =
      mode === "SEMI_AUTO"
        ? [
            [
              { text: "✅ Send", callback_data: `s:${job.id}:${out.recommended}` },
              { text: "✏️ Edit", callback_data: `e:${job.id}:${out.recommended}` },
              { text: "⏭ Skip", callback_data: `x:${job.id}` },
            ],
            [{ text: "⏸ Hold countdown", callback_data: `h:${job.id}` }],
          ]
        : [
            out.options.map((_o, i) => ({ text: `Send ${i === out.recommended ? "★" : i + 1}`, callback_data: `s:${job.id}:${i}` })),
            [
              { text: "✏️ Edit ★", callback_data: `e:${job.id}:${out.recommended}` },
              { text: "⏭ Skip", callback_data: `x:${job.id}` },
            ],
          ];
    const id = await this.send(text, buttons);
    if (id) await prisma.replyJob.update({ where: { id: job.id }, data: { telegramMessageId: id } });
  }

  /** Long-poll loop. Never throws. */
  async run(isStopping: () => boolean) {
    await this.api("deleteWebhook", {}).catch(() => undefined);
    while (!isStopping()) {
      try {
        const state = await getWorkerState();
        const updates = await this.api<TgUpdate[]>(
          "getUpdates",
          { offset: state.telegramOffset, timeout: 25, allowed_updates: ["message", "callback_query"] },
          40000,
        );
        for (const u of updates) {
          await prisma.workerState.update({ where: { id: 1 }, data: { telegramOffset: u.update_id + 1 } });
          await this.handle(u).catch((e) => log.warn("telegram update failed", { e: errMsg(e) }));
        }
      } catch (e) {
        log.warn("telegram poll error", { e: errMsg(e) });
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }

  private isAdmin(chatId: number | undefined) {
    return chatId !== undefined && String(chatId) === this.chatId;
  }

  private async handle(u: TgUpdate) {
    if (u.callback_query) {
      const q = u.callback_query;
      if (!this.isAdmin(q.message?.chat.id)) return;
      const reply = await this.onButton(q.data ?? "");
      await this.api("answerCallbackQuery", { callback_query_id: q.id, text: reply }).catch(() => undefined);
      if (q.message) await this.edit(q.message.message_id, `${reply}`);
      return;
    }
    const m = u.message;
    if (!m || !this.isAdmin(m.chat.id) || !m.text) return;

    // Edited text arrives as a reply to our "send your edit" prompt.
    if (m.reply_to_message) {
      const job = await prisma.replyJob.findFirst({ where: { telegramEditPrompt: m.reply_to_message.message_id } });
      if (job) {
        const bubbles = m.text.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 5);
        const ok = await approve(job.id, bubbles);
        await this.send(ok ? `✅ Sending your edit (${bubbles.length} bubble${bubbles.length > 1 ? "s" : ""}).` : "That suggestion is no longer open.");
        return;
      }
    }

    const [cmd, ...rest] = m.text.trim().split(/\s+/);
    const arg = rest.join(" ");
    switch (cmd.split("@")[0]) {
      case "/pause":
        await prisma.appSettings.update({ where: { id: 1 }, data: { automationActive: false } });
        await holdAllAuto("Automation paused from Telegram");
        await this.send("⏸ Automation PAUSED. Still logging everything.");
        break;
      case "/resume": {
        const s = await prisma.appSettings.update({ where: { id: 1 }, data: { automationActive: true } });
        await this.send(s.readOnly ? "▶️ Resumed, but Read-Only is on (spend cap)." : "▶️ Automation ACTIVE.");
        break;
      }
      case "/status":
        await this.send(await statusText());
        break;
      case "/read":
        await this.send(await requestRead(arg));
        break;
      case "/start":
      case "/help":
      default:
        await this.send(
          "Wingman commands:\n/pause – stop all auto-sending\n/resume – resume automation\n/status – spend + pending\n/read <name> – subtext read + 3 options now",
        );
    }
  }

  private async onButton(data: string): Promise<string> {
    const [op, jobId, idxStr] = data.split(":");
    const job = await prisma.replyJob.findUnique({ where: { id: jobId }, include: { contact: true } });
    if (!job) return "Not found";
    if (job.status !== "AWAITING_APPROVAL") return `Already ${job.status.toLowerCase()}`;
    const options = (job.options as unknown as ReplyOption[] | null) ?? [];
    const idx = Number(idxStr ?? job.recommended ?? 0);
    switch (op) {
      case "s": {
        const opt = options[idx];
        if (!opt) return "Option missing";
        await approve(job.id, opt.bubbles);
        return `✅ Sending to ${job.contact.name}: ${opt.bubbles.join(" ⏎ ")}`;
      }
      case "x":
        await prisma.replyJob.update({ where: { id: job.id }, data: { status: "SKIPPED", countdownActive: false, cancelReason: "skipped from Telegram" } });
        return `⏭ Skipped (${job.contact.name})`;
      case "h":
        await prisma.replyJob.update({ where: { id: job.id }, data: { countdownActive: false, cancelReason: "held from Telegram" } });
        return `⏸ Countdown held (${job.contact.name}). Approve from the dashboard or here.`;
      case "e": {
        const opt = options[idx];
        await prisma.replyJob.update({ where: { id: job.id }, data: { countdownActive: false } });
        const promptId = await this.send(
          `✏️ Reply to this message with your edited text for ${job.contact.name} (one line per bubble):\n\n${opt?.bubbles.join("\n") ?? ""}`,
          undefined,
          { reply_markup: { force_reply: true, input_field_placeholder: "your message" } },
        );
        if (promptId) await prisma.replyJob.update({ where: { id: job.id }, data: { telegramEditPrompt: promptId } });
        return `✏️ Editing (${job.contact.name}), countdown stopped`;
      }
    }
    return "Unknown action";
  }
}

async function statusText(): Promise<string> {
  const [settings, spend, pending, takeovers] = await Promise.all([
    getSettings(),
    spendSummary(),
    prisma.replyJob.count({ where: { status: { in: ["AWAITING_APPROVAL", "SCHEDULED", "DEBOUNCING"] } } }),
    prisma.contact.findMany({ where: { takeoverUntil: { gt: new Date() } }, select: { name: true } }),
  ]);
  return [
    `Automation: ${settings.automationActive ? "ACTIVE ▶️" : "PAUSED ⏸"}${settings.readOnly ? " · READ-ONLY 💸" : ""}`,
    `IG auto: ${settings.instagramAutoReply ? "on" : "off"} · Discord auto: ${settings.discordAutoReply ? "on" : "off"}`,
    `Today: ${fmtUsd(spend.todayUsd)} (${fmtKrw(spend.todayKrw)})`,
    `Month: ${fmtUsd(spend.monthUsd)} / ${fmtUsd(spend.capUsd)} (${fmtKrw(spend.monthKrw)})`,
    `Open jobs: ${pending}`,
    takeovers.length ? `Manual takeover: ${takeovers.map((t) => t.name).join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function requestRead(name: string): Promise<string> {
  if (!name) return "Usage: /read <contact name>";
  const contact = await prisma.contact.findFirst({
    where: { name: { contains: name, mode: "insensitive" }, archived: false },
  });
  if (!contact) return `No contact matching "${name}".`;
  const last = await prisma.message.findFirst({
    where: { contactId: contact.id, roomId: { not: null } },
    orderBy: { ts: "desc" },
  });
  if (!last?.roomId) return `${contact.name} has no linked Instagram/Discord room yet.`;
  await prisma.replyJob.create({
    data: {
      contactId: contact.id,
      roomId: last.roomId,
      platform: last.platform,
      mode: "COPILOT",
      origin: "REQUESTED",
      status: "DEBOUNCING",
      runAt: new Date(),
      notifyTelegram: true,
    },
  });
  return `🧠 Reading ${contact.name}…`;
}
