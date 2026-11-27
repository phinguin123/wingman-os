import type { AppSettings, AutomationMode, Contact, Platform } from "@prisma/client";
import { inQuietHours } from "./time";

export type Blocker = "kill_switch" | "platform_off" | "takeover" | "read_only" | "quiet_pause" | "kakaotalk";

export interface GateResult {
  /** The mode the contact is configured for. */
  configured: AutomationMode;
  /** What actually happens right now (auto modes downgrade to COPILOT when blocked). */
  effective: AutomationMode;
  blockers: Blocker[];
  takeoverActive: boolean;
  inQuiet: boolean;
  /** May Claude be called at all? (false only when Read-Only / spend cap) */
  mayGenerate: boolean;
}

export function platformAutoEnabled(s: AppSettings, p: Platform): boolean {
  if (p === "instagram") return s.instagramAutoReply;
  if (p === "discord") return s.discordAutoReply;
  return false; // kakaotalk is import-only in v1
}

export function takeoverActive(c: Pick<Contact, "takeoverUntil">, now = new Date()): boolean {
  return !!c.takeoverUntil && c.takeoverUntil.getTime() > now.getTime();
}

export function evaluateGates(
  s: AppSettings,
  c: Pick<Contact, "automationMode" | "takeoverUntil">,
  platform: Platform,
  now = new Date(),
): GateResult {
  const blockers: Blocker[] = [];
  if (s.readOnly) blockers.push("read_only");
  if (!s.automationActive) blockers.push("kill_switch");
  if (platform === "kakaotalk") blockers.push("kakaotalk");
  else if (!platformAutoEnabled(s, platform)) blockers.push("platform_off");
  const tk = takeoverActive(c, now);
  if (tk) blockers.push("takeover");
  const inQuiet = s.quietHoursEnabled && inQuietHours(now, s.quietStart, s.quietEnd);
  if (inQuiet && s.quietMode === "pause") blockers.push("quiet_pause");

  let effective: AutomationMode = c.automationMode;
  if ((effective === "SEMI_AUTO" || effective === "FULL_AUTO") && blockers.length > 0) effective = "COPILOT";
  if (s.readOnly) effective = c.automationMode === "OFF" ? "OFF" : "COPILOT";

  return {
    configured: c.automationMode,
    effective,
    blockers,
    takeoverActive: tk,
    inQuiet,
    mayGenerate: !s.readOnly,
  };
}

/** Re-checked right before an automatic send. Manual approvals skip this. */
export function autoSendBlockers(
  s: AppSettings,
  c: Pick<Contact, "automationMode" | "takeoverUntil">,
  platform: Platform,
  now = new Date(),
): Blocker[] {
  const g = evaluateGates(s, c, platform, now);
  const list = [...g.blockers];
  if (c.automationMode !== "SEMI_AUTO" && c.automationMode !== "FULL_AUTO") list.push("kill_switch");
  return Array.from(new Set(list));
}

export const BLOCKER_LABEL: Record<Blocker, string> = {
  kill_switch: "Automation paused",
  platform_off: "Platform auto-reply off",
  takeover: "Manual takeover",
  read_only: "Read-only (spend cap)",
  quiet_pause: "Quiet hours",
  kakaotalk: "KakaoTalk is import-only",
};
