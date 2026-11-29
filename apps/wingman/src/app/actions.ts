"use server";

import type { AutomationMode, Momentum, Platform, RelationshipGoal, SpeechLevel } from "@prisma/client";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { checkPin, createSessionToken, SESSION_COOKIE, SESSION_TTL_SEC, verifySessionToken } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { approve, holdAllAuto, OPEN_JOB_STATUSES } from "@/lib/jobs-shared";
import { kakaoEventId, parseKakaoExport } from "@/lib/kakao";
import { getSettings } from "@/lib/settings";

// ---------------------------------------------------------------- auth

const attempts = new Map<string, { n: number; until: number }>();

export async function login(_prev: { error?: string } | undefined, form: FormData): Promise<{ error?: string }> {
  const key = "global"; // single-user app: one lockout bucket
  const a = attempts.get(key);
  if (a && a.until > Date.now()) return { error: `Too many attempts. Try again in ${Math.ceil((a.until - Date.now()) / 1000)}s.` };
  const pin = String(form.get("pin") ?? "");
  if (!(await checkPin(pin))) {
    const n = (a?.n ?? 0) + 1;
    attempts.set(key, { n, until: n >= 5 ? Date.now() + Math.min(2 ** (n - 5) * 30_000, 15 * 60_000) : 0 });
    return { error: "Wrong PIN" };
  }
  attempts.delete(key);
  const jar = await cookies();
  jar.set(SESSION_COOKIE, await createSessionToken(), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE === "1",
    path: "/",
    maxAge: SESSION_TTL_SEC,
  });
  redirect("/");
}

export async function logout() {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
  redirect("/login");
}

async function requireAuth() {
  const jar = await cookies();
  if (!(await verifySessionToken(jar.get(SESSION_COOKIE)?.value))) throw new Error("Unauthorized");
}

// ---------------------------------------------------------------- helpers

function s(form: FormData, k: string): string {
  return String(form.get(k) ?? "").trim();
}
function n(form: FormData, k: string, fallback: number, min = 0, max = 1e9): number {
  const v = Number(form.get(k));
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}
function b(form: FormData, k: string): boolean {
  const v = form.get(k);
  return v === "on" || v === "true" || v === "1";
}
function optInt(form: FormData, k: string): number | null {
  const raw = s(form, k);
  if (!raw) return null;
  const v = parseInt(raw, 10);
  return Number.isFinite(v) ? v : null;
}
function hm(v: string, fallback: string): string {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : fallback;
}

// ---------------------------------------------------------------- global controls

export async function setAutomation(active: boolean) {
  await requireAuth();
  await prisma.appSettings.update({ where: { id: 1 }, data: { automationActive: active } });
  if (!active) await holdAllAuto("Automation paused (kill switch)");
  revalidatePath("/", "layout");
}

export async function saveSettings(form: FormData) {
  await requireAuth();
  const cur = await getSettings();
  const debounceMin = n(form, "debounceMinSec", cur.debounceMinSec, 0, 600);
  const delayMin = n(form, "replyDelayMinSec", cur.replyDelayMinSec, 0, 86400);
  await prisma.appSettings.update({
    where: { id: 1 },
    data: {
      instagramAutoReply: b(form, "instagramAutoReply"),
      discordAutoReply: b(form, "discordAutoReply"),
      takeoverCooldownMin: n(form, "takeoverCooldownMin", cur.takeoverCooldownMin, 0, 24 * 60),
      debounceMinSec: debounceMin,
      debounceMaxSec: Math.max(debounceMin, n(form, "debounceMaxSec", cur.debounceMaxSec, 0, 600)),
      replyDelayMinSec: delayMin,
      replyDelayMaxSec: Math.max(delayMin, n(form, "replyDelayMaxSec", cur.replyDelayMaxSec, 0, 86400)),
      semiAutoCountdownSec: n(form, "semiAutoCountdownSec", cur.semiAutoCountdownSec, 5, 3600),
      quietHoursEnabled: b(form, "quietHoursEnabled"),
      quietStart: hm(s(form, "quietStart"), cur.quietStart),
      quietEnd: hm(s(form, "quietEnd"), cur.quietEnd),
      quietMode: s(form, "quietMode") === "pause" ? "pause" : "delay",
      monthlyCapUsd: n(form, "monthlyCapUsd", cur.monthlyCapUsd, 0, 100000),
      usdKrwRate: n(form, "usdKrwRate", cur.usdKrwRate, 1, 100000),
      replyEffort: s(form, "replyEffort") === "medium" ? "medium" : "low",
      strategyEffort: ["low", "medium", "high"].includes(s(form, "strategyEffort")) ? s(form, "strategyEffort") : "medium",
      nightlyHourKst: n(form, "nightlyHourKst", cur.nightlyHourKst, 0, 23),
      telegramCopilotAlerts: b(form, "telegramCopilotAlerts"),
      telegramTakeoverAlerts: b(form, "telegramTakeoverAlerts"),
      historyMessagesForReply: n(form, "historyMessagesForReply", cur.historyMessagesForReply, 10, 400),
      strategyCharBudget: n(form, "strategyCharBudget", cur.strategyCharBudget, 20000, 600000),
    },
  });
  if (!b(form, "instagramAutoReply") || !b(form, "discordAutoReply")) await holdAllAuto("Platform auto-reply turned off");
  revalidatePath("/", "layout");
}

const PROFILE_FIELDS = [
  "name", "nickname", "mbti", "city", "neighborhood", "job", "languages", "hobbies", "favoriteFoods",
  "favoriteCafes", "favoriteGames", "weeklySchedule", "datingGoals", "strengths", "blindSpots",
  "voiceSamples", "laughStyle", "tildeUsage", "emojiUsage", "typicalBubbleLength", "antiSlopRules", "extraNotes",
] as const;

/** General conversation rules for the AI (/rules page). An empty box is saved as "no rules". */
export async function saveConversationRules(form: FormData) {
  await requireAuth();
  await getSettings();
  const rules = String(form.get("conversationRules") ?? "").replace(/\r\n/g, "\n").trim();
  if (rules.length > 8000) return { error: "That's too long (max 8,000 characters). Keep the rules that matter most." };
  await prisma.appSettings.update({ where: { id: 1 }, data: { conversationRules: rules } });
  revalidatePath("/rules");
}

export async function saveProfile(id: number, form: FormData) {
  await requireAuth();
  const data: Record<string, string | number | boolean | null> = {};
  for (const f of PROFILE_FIELDS) data[f] = String(form.get(f) ?? "").replace(/\r\n/g, "\n").trim();
  data.age = optInt(form, "age");
  data.heightCm = optInt(form, "heightCm");
  data.label = s(form, "label").slice(0, 40) || "Untitled";
  data.mirrorPastMessages = b(form, "mirrorPastMessages");
  const r = await prisma.myProfile.updateMany({ where: { id }, data });
  if (!r.count) return { error: "This profile was deleted. Reload the page." };
  revalidatePath("/", "layout");
}

/** New profile: a copy of `fromId` (same facts, then change the style) or a blank one. */
export async function createProfile(fromId: number | null) {
  await requireAuth();
  const count = await prisma.myProfile.count();
  if (count >= 10) return { error: "That's 10 profiles already. Delete one first." };
  let data: Record<string, unknown> = { label: `Style ${count + 1}`, mirrorPastMessages: false };
  if (fromId) {
    const src = await prisma.myProfile.findUnique({ where: { id: fromId } });
    if (src) {
      const { id: _id, isDefault: _d, updatedAt: _u, label, ...rest } = src;
      data = { ...rest, label: `${label} (copy)`.slice(0, 40), mirrorPastMessages: false };
    }
  }
  const p = await prisma.myProfile.create({ data: { ...data, isDefault: false } });
  revalidatePath("/", "layout");
  redirect(`/profile?id=${p.id}`);
}

export async function setDefaultProfile(id: number) {
  await requireAuth();
  await prisma.$transaction([
    prisma.myProfile.updateMany({ where: { isDefault: true }, data: { isDefault: false } }),
    prisma.myProfile.update({ where: { id }, data: { isDefault: true } }),
  ]);
  revalidatePath("/", "layout");
}

export async function deleteProfile(id: number) {
  await requireAuth();
  const p = await prisma.myProfile.findUnique({ where: { id } });
  if (!p) return { error: "Already deleted" };
  if (p.isDefault) return { error: "This is the default profile. Make another one the default first." };
  await prisma.myProfile.delete({ where: { id } }); // its contacts fall back to the default (FK SET NULL)
  revalidatePath("/", "layout");
  redirect("/profile");
}

/** Which "me" Wingman writes as for this contact (null = the default profile). */
export async function setContactProfile(contactId: string, profileId: number | null) {
  await requireAuth();
  if (profileId !== null && !(await prisma.myProfile.findUnique({ where: { id: profileId } })))
    return { error: "That profile no longer exists. Reload the page." };
  await prisma.contact.update({ where: { id: contactId }, data: { profileId } });
  // Drafts written in the old style are stale.
  await prisma.replyJob.updateMany({
    where: { contactId, origin: "AUTO", status: { in: ["AWAITING_APPROVAL", "SCHEDULED"] } },
    data: { status: "CANCELLED", cancelReason: "profile changed", countdownActive: false },
  });
  revalidatePath("/", "layout");
}

// ---------------------------------------------------------------- contacts

export async function createContact(form: FormData) {
  await requireAuth();
  const name = s(form, "name");
  if (!name) return { error: "Type a name for the contact first" };
  const c = await prisma.contact.create({ data: { name } });
  redirect(`/contacts/${c.id}?tab=settings`);
}

export async function updateContact(id: string, form: FormData) {
  await requireAuth();
  const mode = s(form, "automationMode") as AutomationMode;
  await prisma.contact.update({
    where: { id },
    data: {
      name: s(form, "name") || undefined,
      relationshipGoal: (s(form, "relationshipGoal") as RelationshipGoal) || undefined,
      momentum: (s(form, "momentum") as Momentum) || undefined,
      speechLevel: (s(form, "speechLevel") as SpeechLevel) || undefined,
      automationMode: mode || undefined,
      notes: String(form.get("notes") ?? ""),
    },
  });
  if (mode) await stopAutoSendsIfManual(id, mode);
  revalidatePath(`/contacts/${id}`);
  revalidatePath("/", "layout");
}

/** Switching to Off / Copilot must stop anything already counting down or scheduled. */
async function stopAutoSendsIfManual(id: string, mode: AutomationMode) {
  if (mode !== "OFF" && mode !== "COPILOT") return;
  await prisma.replyJob.updateMany({
    where: { contactId: id, origin: "AUTO", status: "SCHEDULED" },
    data: { status: "AWAITING_APPROVAL", countdownActive: false, cancelReason: "mode changed" },
  });
  await prisma.replyJob.updateMany({
    where: { contactId: id, countdownActive: true },
    data: { countdownActive: false, cancelReason: "mode changed" },
  });
}

const MODES: AutomationMode[] = ["OFF", "COPILOT", "SEMI_AUTO", "FULL_AUTO"];

export async function setContactMode(id: string, mode: AutomationMode) {
  await requireAuth();
  if (!MODES.includes(mode)) return { error: "Unknown mode" };
  await prisma.contact.update({ where: { id }, data: { automationMode: mode } });
  await stopAutoSendsIfManual(id, mode);
  revalidatePath("/", "layout");
}

export async function setArchived(id: string, archived: boolean) {
  await requireAuth();
  await prisma.contact.update({ where: { id }, data: { archived } });
  if (archived) {
    await prisma.replyJob.updateMany({
      where: { contactId: id, status: { in: OPEN_JOB_STATUSES } },
      data: { status: "CANCELLED", cancelReason: "contact archived", countdownActive: false },
    });
  }
  revalidatePath("/", "layout");
}

export async function deleteContact(id: string) {
  await requireAuth();
  await prisma.matrixRoom.updateMany({ where: { contactId: id }, data: { contactId: null } });
  await prisma.message.updateMany({ where: { contactId: id, roomId: { not: null } }, data: { contactId: null } });
  await prisma.contact.delete({ where: { id } });
  redirect("/contacts");
}

export async function clearTakeover(id: string) {
  await requireAuth();
  await prisma.contact.update({ where: { id }, data: { takeoverUntil: null } });
  revalidatePath(`/contacts/${id}`);
  revalidatePath("/", "layout");
}

export async function requestStrategy(id: string) {
  await requireAuth();
  await prisma.contact.update({ where: { id }, data: { strategyRequestedAt: new Date(), strategyError: null } });
  revalidatePath(`/contacts/${id}`);
}

export async function requestSuggestion(contactId: string, steer?: string) {
  await requireAuth();
  const last = await prisma.message.findFirst({
    where: { contactId, roomId: { not: null } },
    orderBy: { ts: "desc" },
  });
  if (!last?.roomId) return { error: "Link an Instagram or Discord chat to this contact first (Settings tab → Link another chat)" };
  await prisma.replyJob.updateMany({
    where: { contactId, status: "AWAITING_APPROVAL", countdownActive: false },
    data: { status: "SKIPPED", cancelReason: "replaced by a new suggestion" },
  });
  await prisma.replyJob.create({
    data: {
      contactId,
      roomId: last.roomId,
      platform: last.platform,
      mode: "COPILOT",
      origin: "REQUESTED",
      status: "DEBOUNCING",
      runAt: new Date(),
      steer: steer?.trim() || null,
    },
  });
  revalidatePath(`/contacts/${contactId}`);
}

// ---------------------------------------------------------------- jobs

export async function approveJob(jobId: string, bubbles: string[]) {
  await requireAuth();
  const ok = await approve(jobId, bubbles.slice(0, 5));
  revalidatePath("/", "layout");
  if (!ok) return { error: "This suggestion is no longer open (already sent, skipped or replaced). The page will refresh." };
}

export async function skipJob(jobId: string) {
  await requireAuth();
  await prisma.replyJob.updateMany({
    where: { id: jobId, status: { in: ["AWAITING_APPROVAL", "SCHEDULED", "DEBOUNCING"] } },
    data: { status: "SKIPPED", countdownActive: false, cancelReason: "skipped from dashboard" },
  });
  revalidatePath("/", "layout");
}

export async function holdJob(jobId: string) {
  await requireAuth();
  await prisma.replyJob.updateMany({
    where: { id: jobId, status: "AWAITING_APPROVAL" },
    data: { countdownActive: false, cancelReason: "held from dashboard" },
  });
  revalidatePath("/", "layout");
}

/** Restart / extend a Semi-Auto countdown with (optionally edited) bubbles. */
export async function restartCountdown(jobId: string, seconds: number, bubbles?: string[]) {
  await requireAuth();
  await prisma.replyJob.updateMany({
    where: { id: jobId, status: "AWAITING_APPROVAL" },
    data: {
      countdownActive: true,
      sendAt: new Date(Date.now() + Math.max(5, Math.min(3600, seconds)) * 1000),
      ...(bubbles ? { finalBubbles: bubbles.map((x) => x.trim()).filter(Boolean) } : {}),
      cancelReason: null,
    },
  });
  revalidatePath("/", "layout");
}

/** Free-form message typed in the dashboard. Counts as me taking over. */
export async function sendManual(contactId: string, roomId: string, text: string) {
  await requireAuth();
  const bubbles = text.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 5);
  if (!bubbles.length) return { error: "Type a message first" };
  const room = await prisma.matrixRoom.findFirstOrThrow({ where: { id: roomId, contactId } });
  const settings = await getSettings();
  await prisma.replyJob.updateMany({
    where: { contactId, status: { in: OPEN_JOB_STATUSES } },
    data: { status: "CANCELLED", cancelReason: "you wrote your own message", countdownActive: false },
  });
  await prisma.contact.update({
    where: { id: contactId },
    data: {
      takeoverUntil: settings.takeoverCooldownMin > 0 ? new Date(Date.now() + settings.takeoverCooldownMin * 60_000) : null,
    },
  });
  await prisma.replyJob.create({
    data: {
      contactId,
      roomId,
      platform: room.platform as Platform,
      mode: "COPILOT",
      origin: "DASHBOARD",
      status: "SCHEDULED",
      sendAt: new Date(),
      finalBubbles: bubbles,
    },
  });
  revalidatePath(`/contacts/${contactId}`);
}

// ---------------------------------------------------------------- rooms

export async function linkRoom(roomId: string, form: FormData) {
  await requireAuth();
  let contactId = s(form, "contactId");
  const newName = s(form, "newName");
  if (!contactId && newName) contactId = (await prisma.contact.create({ data: { name: newName } })).id;
  if (!contactId) return { error: "Pick a contact from the list, or type a name to create a new one" };
  await prisma.matrixRoom.update({ where: { id: roomId }, data: { contactId, ignored: false } });
  await prisma.message.updateMany({ where: { roomId }, data: { contactId } });
  const [lastIn, lastOut] = await Promise.all([
    prisma.message.findFirst({ where: { contactId, direction: "IN" }, orderBy: { ts: "desc" } }),
    prisma.message.findFirst({ where: { contactId, direction: "OUT" }, orderBy: { ts: "desc" } }),
  ]);
  await prisma.contact.update({
    where: { id: contactId },
    data: { lastInboundAt: lastIn?.ts ?? null, lastOutboundAt: lastOut?.ts ?? null },
  });
  revalidatePath("/", "layout");
  redirect(`/contacts/${contactId}`);
}

export async function unlinkRoom(roomId: string) {
  await requireAuth();
  const room = await prisma.matrixRoom.findUniqueOrThrow({ where: { id: roomId } });
  await prisma.matrixRoom.update({ where: { id: roomId }, data: { contactId: null } });
  await prisma.message.updateMany({ where: { roomId }, data: { contactId: null } });
  if (room.contactId) {
    await prisma.replyJob.updateMany({
      where: { roomId, status: { in: OPEN_JOB_STATUSES } },
      data: { status: "CANCELLED", cancelReason: "room unlinked" },
    });
  }
  revalidatePath("/", "layout");
}

export async function setRoomIgnored(roomId: string, ignored: boolean) {
  await requireAuth();
  await prisma.matrixRoom.update({ where: { id: roomId }, data: { ignored } });
  revalidatePath("/unlinked");
}

// ---------------------------------------------------------------- memory vault

export async function addMemory(contactId: string, form: FormData) {
  await requireAuth();
  const content = s(form, "content");
  if (!content) return { error: "Type the detail to pin first" };
  await prisma.memoryItem.create({
    data: { contactId, category: s(form, "category") || "other", content, source: "MANUAL" },
  });
  revalidatePath(`/contacts/${contactId}`);
}

export async function deleteMemory(id: string) {
  await requireAuth();
  const m = await prisma.memoryItem.delete({ where: { id } });
  revalidatePath(`/contacts/${m.contactId}`);
}

// ---------------------------------------------------------------- KakaoTalk import

export interface ImportState {
  ok?: boolean;
  error?: string;
  imported?: number;
  duplicates?: number;
  senders?: { name: string; count: number }[];
}

export async function importKakao(contactId: string, _prev: ImportState | undefined, form: FormData): Promise<ImportState> {
  await requireAuth();
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a KakaoTalk .txt export first" };
  if (file.size > 24 * 1024 * 1024) return { error: "File is larger than 24 MB" };
  const parsed = parseKakaoExport(await file.text());
  if (!parsed.messages.length) return { error: "No messages recognized. Is this a KakaoTalk 'Export chat' .txt file?" };

  const myName = s(form, "myName");
  const names = parsed.senders.map((x) => x.name);
  if (!myName || !names.includes(myName)) {
    return {
      error: myName ? `"${myName}" is not a sender in this file. Pick your name:` : "Pick which sender is you:",
      senders: parsed.senders,
    };
  }

  const contact = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
  const seen = new Map<string, number>();
  const rows = parsed.messages.map((m) => {
    const k = `${m.ts.getTime()}|${m.sender}|${m.body}`;
    const ord = seen.get(k) ?? 0;
    seen.set(k, ord + 1);
    const mine = m.sender === myName;
    return {
      eventId: kakaoEventId(contactId, m, ord),
      contactId,
      platform: "kakaotalk" as const,
      direction: mine ? ("OUT" as const) : ("IN" as const),
      origin: mine ? ("IMPORT" as const) : ("CONTACT" as const),
      senderName: mine ? "me" : m.sender,
      body: m.body,
      kind: m.kind,
      ts: m.ts,
    };
  });
  let imported = 0;
  for (let i = 0; i < rows.length; i += 1000) {
    const r = await prisma.message.createMany({ data: rows.slice(i, i + 1000), skipDuplicates: true });
    imported += r.count;
  }
  // Fold the imported history into the dossier: if it is older than what's already
  // summarized, rewind the watermark so the next refresh reads it.
  const oldest = rows.reduce((a, r) => (r.ts < a ? r.ts : a), rows[0].ts);
  await prisma.contact.update({
    where: { id: contactId },
    data: {
      strategyRequestedAt: imported ? new Date() : undefined,
      dossierThroughTs:
        imported && contact.dossierThroughTs && oldest < contact.dossierThroughTs ? new Date(oldest.getTime() - 1) : undefined,
    },
  });
  revalidatePath(`/contacts/${contactId}`);
  return { ok: true, imported, duplicates: rows.length - imported };
}
