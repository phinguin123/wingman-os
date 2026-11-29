import type Anthropic from "@anthropic-ai/sdk";
import type { Message, Momentum } from "@prisma/client";
import { prisma } from "../db";
import { MODELS } from "../pricing";
import { getProfile, getSettings } from "../settings";
import { formatKst } from "../time";
import { callStructured, type Effort } from "./client";
import { STRATEGY_CORE, STRATEGY_SCHEMA, renderProfile, renderRules, renderTranscript, type StrategyOutput } from "./prompts";
import { effectiveRules } from "./rules";

const GAP_MS = 6 * 60 * 60 * 1000; // a new "conversation" starts after 6h of silence

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function fmtMin(ms: number | null): string {
  if (ms === null) return "n/a";
  const m = ms / 60000;
  return m < 60 ? `${m.toFixed(1)}분` : `${(m / 60).toFixed(1)}시간`;
}

/** Cheap, deterministic signals so the strategist reasons from numbers, not vibes. */
export function computeStats(msgs: Pick<Message, "ts" | "direction" | "body">[]): string {
  if (!msgs.length) return "(no messages in the last 30 days)";
  let inCount = 0,
    outCount = 0,
    inChars = 0,
    outChars = 0,
    initIn = 0,
    initOut = 0;
  const herLatency: number[] = [];
  const myLatency: number[] = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    const prev = msgs[i - 1];
    if (m.direction === "IN") {
      inCount++;
      inChars += m.body.length;
    } else {
      outCount++;
      outChars += m.body.length;
    }
    if (!prev || m.ts.getTime() - prev.ts.getTime() > GAP_MS) {
      if (m.direction === "IN") initIn++;
      else initOut++;
    } else if (prev.direction !== m.direction) {
      const dt = m.ts.getTime() - prev.ts.getTime();
      (m.direction === "IN" ? herLatency : myLatency).push(dt);
    }
  }
  return [
    `Messages (30d): contact ${inCount}, me ${outCount} (ratio contact/me = ${(inCount / Math.max(outCount, 1)).toFixed(2)})`,
    `Avg message length: contact ${(inChars / Math.max(inCount, 1)).toFixed(1)} chars, me ${(outChars / Math.max(outCount, 1)).toFixed(1)} chars`,
    `Median reply latency: contact -> me ${fmtMin(median(herLatency))}, me -> contact ${fmtMin(median(myLatency))}`,
    `Conversation starts (after 6h+ silence): contact ${initIn}, me ${initOut}`,
  ].join("\n");
}

/** Split messages into chunks that fit the character budget (oldest first). */
function chunkByChars<T extends { body: string }>(msgs: T[], budget: number): T[][] {
  const chunks: T[][] = [];
  let cur: T[] = [];
  let size = 0;
  for (const m of msgs) {
    const len = m.body.length + 40;
    if (cur.length && size + len > budget) {
      chunks.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(m);
    size += len;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

/**
 * Per-person deep strategy + memory compression with claude-opus-5-5.
 * Processes every message not yet folded into the dossier, in budget-sized
 * chunks (a big KakaoTalk import is folded in over several calls, never truncated).
 * Returns the number of Claude calls made (0 = nothing new).
 */
export async function refreshStrategy(
  contactId: string,
  purpose: "strategy" | "nightly",
  opts: { force?: boolean } = {},
): Promise<number> {
  const [settings, contact] = await Promise.all([getSettings(), prisma.contact.findUniqueOrThrow({ where: { id: contactId } })]);
  const profile = await getProfile(contact.profileId);

  const pending = await prisma.message.findMany({
    where: { contactId, ...(contact.dossierThroughTs ? { ts: { gt: contact.dossierThroughTs } } : {}) },
    orderBy: { ts: "asc" },
  });
  if (!pending.length && !opts.force) return 0;

  const since30 = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  const recentForStats = await prisma.message.findMany({
    where: { contactId, ts: { gte: since30 } },
    orderBy: { ts: "asc" },
    select: { ts: true, direction: true, body: true },
  });
  const stats = computeStats(recentForStats);

  let chunks = chunkByChars(pending, settings.strategyCharBudget);
  if (!chunks.length) {
    // force refresh with nothing new: re-read the latest slice for a fresh playbook
    const last = await prisma.message.findMany({ where: { contactId }, orderBy: { ts: "desc" }, take: 80 });
    chunks = [last.reverse()];
  }

  const rules = renderRules(effectiveRules(settings.conversationRules), "strategy");
  const system: Anthropic.Beta.BetaTextBlockParam[] = [
    { type: "text", text: STRATEGY_CORE },
    ...(rules ? [{ type: "text" as const, text: rules }] : []),
    // Shared by every contact in a nightly run, so this breakpoint gets reused.
    { type: "text", text: renderProfile(profile), cache_control: { type: "ephemeral" } },
  ];
  const effort: Effort = settings.strategyEffort === "high" ? "high" : settings.strategyEffort === "low" ? "low" : "medium";

  let calls = 0;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const fresh = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
    const memories = await prisma.memoryItem.findMany({ where: { contactId }, orderBy: { createdAt: "asc" } });
    const manual = memories.filter((m) => m.source === "MANUAL");
    const before = chunk[0]
      ? await prisma.message.findMany({
          where: { contactId, ts: { lt: chunk[0].ts } },
          orderBy: { ts: "desc" },
          take: 30,
        })
      : [];
    before.reverse();

    const user =
      `Contact: ${fresh.name} (goal: ${fresh.relationshipGoal}, speech level: ${fresh.speechLevel}, current momentum: ${fresh.momentum})\n` +
      (fresh.notes.trim() ? `His private notes: ${fresh.notes.trim()}\n` : "") +
      (!profile.mirrorPastMessages
        ? `With this contact he is switching to his "${profile.label}" texting style (the My Profile above). His past messages show how he used to text; write the playbook for the profile's style, and plan a gradual, natural shift rather than a sudden change.\n`
        : "") +
      `\n<previous_dossier>\n${fresh.dossier.trim() || "(none yet)"}\n</previous_dossier>\n` +
      `\n<previous_playbook>\n${fresh.strategy ? JSON.stringify((fresh.strategy as unknown as StrategyOutput).playbook) : "(none yet)"}\n</previous_playbook>\n` +
      `\n<memory_vault>\n${memories.map((m) => `- [${m.category}] ${m.content}${m.source === "MANUAL" ? " (pinned by him)" : ""}`).join("\n") || "(empty)"}\n</memory_vault>\n` +
      `\n<stats_last_30_days>\n${stats}\n</stats_last_30_days>\n` +
      (before.length
        ? `\n<earlier_context note="already folded into the dossier, for continuity only">\n${renderTranscript(before, fresh.name)}\n</earlier_context>\n`
        : "") +
      `\n<new_messages chunk="${i + 1}/${chunks.length}">\n${renderTranscript(chunk, fresh.name)}\n</new_messages>\n` +
      `\nToday is ${formatKst(new Date())} KST. Update the dossier, momentum, compatibility read, playbook and the full memory vault.`;

    const res = await callStructured<StrategyOutput>({
      model: MODELS.strategy,
      purpose,
      contactId,
      system,
      messages: [{ role: "user", content: user }],
      schema: STRATEGY_SCHEMA as unknown as Record<string, unknown>,
      effort,
      maxTokens: 32000,
    });
    calls++;
    const out = res.data;
    const lastTs = chunk[chunk.length - 1]?.ts ?? fresh.dossierThroughTs ?? new Date();
    const manualKeys = new Set(manual.map((m) => m.content.trim()));
    const autoItems = (out.memory_items ?? [])
      .filter((m) => m.content?.trim() && !manualKeys.has(m.content.trim()))
      .slice(0, 40);

    await prisma.$transaction([
      prisma.memoryItem.deleteMany({ where: { contactId, source: "AUTO" } }),
      prisma.memoryItem.createMany({
        data: autoItems.map((m) => ({ contactId, category: m.category, content: m.content.trim(), source: "AUTO" as const })),
      }),
      prisma.contact.update({
        where: { id: contactId },
        data: {
          dossier: out.dossier ?? fresh.dossier,
          momentum: (out.momentum as Momentum) ?? fresh.momentum,
          strategy: out as unknown as object,
          strategyUpdatedAt: new Date(),
          strategyError: null,
          dossierThroughTs: lastTs > (fresh.dossierThroughTs ?? new Date(0)) ? lastTs : fresh.dossierThroughTs,
        },
      }),
    ]);
  }
  return calls;
}
