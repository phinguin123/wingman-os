import type Anthropic from "@anthropic-ai/sdk";
import type { Platform } from "@prisma/client";
import { prisma } from "../db";
import { CONNECTORS } from "../platforms";
import { MODELS } from "../pricing";
import { getProfile, getSettings } from "../settings";
import { formatKst } from "../time";
import { computeTempo, renderTempo, REPLY_TIMINGS } from "../pacing";
import { callStructured, type Effort } from "./client";
import { REPLY_CORE, REPLY_SCHEMA, renderContact, renderProfile, renderRules, renderTranscript, type ReplyOutput } from "./prompts";
import { effectiveRules } from "./rules";

export interface ReplyContext {
  contactId: string;
  platform: Platform;
  purpose?: "reply" | "read";
  /** Optional steer from the dashboard / Telegram ("더 짧게", "장난스럽게"). */
  steer?: string;
}

/**
 * Live reply + subtext read with claude-sonnet-5-5.
 * Cached prefix: REPLY_CORE + conversation rules + My Profile (breakpoint) + contact dossier/strategy (breakpoint).
 */
export async function generateReply(ctx: ReplyContext): Promise<ReplyOutput & { costUsd: number }> {
  const [settings, contact] = await Promise.all([
    getSettings(),
    prisma.contact.findUniqueOrThrow({
      where: { id: ctx.contactId },
      include: {
        memories: { orderBy: [{ category: "asc" }, { createdAt: "asc" }] },
        rooms: { select: { platform: true } },
      },
    }),
  ]);
  const profile = await getProfile(contact.profileId);

  const recent = await prisma.message.findMany({
    where: { contactId: contact.id },
    orderBy: { ts: "desc" },
    take: settings.historyMessagesForReply,
  });
  recent.reverse();

  const platforms = Array.from(
    new Set(contact.rooms.map((r) => r.platform).filter((p): p is Platform => !!p).map((p) => CONNECTORS[p].label)),
  ).sort();

  const rules = renderRules(effectiveRules(settings.conversationRules), "reply");
  const system: Anthropic.Beta.BetaTextBlockParam[] = [
    { type: "text", text: REPLY_CORE },
    // General conversation rules (/rules page); cached together with the profile below.
    ...(rules ? [{ type: "text" as const, text: rules }] : []),
    { type: "text", text: renderProfile(profile), cache_control: { type: "ephemeral" } },
    {
      type: "text",
      text: renderContact(contact, contact.memories, platforms),
      cache_control: { type: "ephemeral" },
    },
  ];

  const tempo = computeTempo(recent);
  const lastIn = [...recent].reverse().find((m) => m.direction === "IN");
  const minsSinceIn = lastIn ? (Date.now() - lastIn.ts.getTime()) / 60000 : 0;

  const transcript = recent.length ? renderTranscript(recent, contact.name) : "(no messages yet)";
  const user =
    `<conversation>\n${transcript}\n</conversation>\n\n` +
    `Current time: ${formatKst(new Date())} KST\n` +
    `Reply channel: ${CONNECTORS[ctx.platform].label} DM\n` +
    `${renderTempo(tempo, minsSinceIn)}\n` +
    (ctx.steer ? `His steer for this reply: ${ctx.steer}\n` : "") +
    (profile.mirrorPastMessages
      ? `Lines marked 나(직접) are messages he typed himself in the native app; match that voice closely.\n`
      : `With this contact he is deliberately using a different texting style (the "${profile.label}" profile). ` +
        `Write in the profile's voice (its voice samples, laugh style, bubble length and rules). ` +
        `His past messages in the transcript, including 나(직접) lines, are context only: where they differ from the profile's style, the profile wins. ` +
        `Keep the change natural, not a sudden personality swap mid-conversation.\n`) +
    `Write the subtext read and 3 reply options for his next message.`;

  const effort: Effort = settings.replyEffort === "medium" ? "medium" : "low";
  const res = await callStructured<ReplyOutput>({
    model: MODELS.reply,
    purpose: ctx.purpose ?? "reply",
    contactId: contact.id,
    system,
    messages: [{ role: "user", content: user }],
    schema: REPLY_SCHEMA as unknown as Record<string, unknown>,
    effort,
    maxTokens: 8000,
  });

  return { ...sanitize(res.data), costUsd: res.costUsd };
}

function sanitize(o: ReplyOutput): ReplyOutput {
  const options = (o.options ?? [])
    .map((opt) => ({
      label: (opt.label ?? "").trim() || "옵션",
      why: (opt.why ?? "").trim(),
      bubbles: (opt.bubbles ?? [])
        .map((b) => b.replace(/\s+$/g, "").replace(/^\s+/g, ""))
        .filter((b) => b.length > 0)
        .slice(0, 3),
    }))
    .filter((opt) => opt.bubbles.length > 0)
    .slice(0, 3);
  let recommended = Number.isInteger(o.recommended) ? o.recommended : 0;
  if (recommended < 0 || recommended >= options.length) recommended = 0;
  return {
    subtext: o.subtext,
    should_reply: !!o.should_reply && options.length > 0,
    needs_human: !!o.needs_human,
    needs_human_reason: o.needs_human_reason ?? "",
    options,
    recommended,
    reply_timing: (REPLY_TIMINGS as readonly string[]).includes(o.reply_timing) ? o.reply_timing : "normal",
    timing_reason: (o.timing_reason ?? "").trim(),
  };
}
