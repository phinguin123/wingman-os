import { prisma } from "./db";
import { getSettings } from "./settings";
import { startOfKstDay, startOfKstMonth } from "./time";

export async function spendSummary() {
  const [today, month, settings] = await Promise.all([
    prisma.usageLog.aggregate({ _sum: { costUsd: true }, where: { createdAt: { gte: startOfKstDay() } } }),
    prisma.usageLog.aggregate({ _sum: { costUsd: true }, where: { createdAt: { gte: startOfKstMonth() } } }),
    getSettings(),
  ]);
  const todayUsd = today._sum.costUsd ?? 0;
  const monthUsd = month._sum.costUsd ?? 0;
  return {
    todayUsd,
    monthUsd,
    todayKrw: todayUsd * settings.usdKrwRate,
    monthKrw: monthUsd * settings.usdKrwRate,
    capUsd: settings.monthlyCapUsd,
    capPct: settings.monthlyCapUsd > 0 ? monthUsd / settings.monthlyCapUsd : 0,
    readOnly: settings.readOnly,
    readOnlyReason: settings.readOnlyReason,
  };
}

/**
 * Enforces the monthly hard cap. Flips the app into Read-Only when the cap is hit
 * and lifts it automatically once spend is back under the cap (new month or a raised cap).
 */
export async function enforceSpendCap(): Promise<{ allowed: boolean; justTripped: boolean }> {
  const s = await spendSummary();
  const settings = await getSettings();
  const over = settings.monthlyCapUsd > 0 && s.monthUsd >= settings.monthlyCapUsd;
  if (over && !settings.readOnly) {
    await prisma.appSettings.update({ where: { id: 1 }, data: { readOnly: true, readOnlyReason: "spend_cap" } });
    return { allowed: false, justTripped: true };
  }
  if (!over && settings.readOnly && settings.readOnlyReason === "spend_cap") {
    await prisma.appSettings.update({ where: { id: 1 }, data: { readOnly: false, readOnlyReason: null } });
    return { allowed: true, justTripped: false };
  }
  return { allowed: !settings.readOnly, justTripped: false };
}

export function fmtUsd(v: number) {
  return `$${v < 10 ? v.toFixed(3) : v.toFixed(2)}`;
}

export function fmtKrw(v: number) {
  return `₩${Math.round(v).toLocaleString("ko-KR")}`;
}
