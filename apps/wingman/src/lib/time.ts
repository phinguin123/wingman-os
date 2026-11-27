// KST (Asia/Seoul) is UTC+9 with no DST, so fixed-offset math is exact.
export const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function startOfKstDay(d = new Date()): Date {
  const shifted = d.getTime() + KST_OFFSET_MS;
  return new Date(Math.floor(shifted / DAY_MS) * DAY_MS - KST_OFFSET_MS);
}

export function startOfKstMonth(d = new Date()): Date {
  const k = new Date(d.getTime() + KST_OFFSET_MS);
  return new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), 1) - KST_OFFSET_MS);
}

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

/** Wall-clock components in KST. */
export function kstParts(d = new Date()) {
  const k = new Date(d.getTime() + KST_OFFSET_MS);
  return {
    y: k.getUTCFullYear(),
    m: k.getUTCMonth() + 1,
    d: k.getUTCDate(),
    hh: k.getUTCHours(),
    mm: k.getUTCMinutes(),
    weekday: WEEKDAYS[k.getUTCDay()],
  };
}

export function kstDateKey(d = new Date()): string {
  const p = kstParts(d);
  return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

export function formatKst(d: Date, withDate = true): string {
  const p = kstParts(d);
  const t = `${String(p.hh).padStart(2, "0")}:${String(p.mm).padStart(2, "0")}`;
  return withDate ? `${p.m}/${p.d}(${p.weekday}) ${t}` : t;
}

/** Build a UTC Date from KST wall-clock components. */
export function fromKst(y: number, m: number, d: number, hh = 0, mm = 0): Date {
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - KST_OFFSET_MS);
}

function parseHm(s: string): number {
  const [h, m] = s.split(":").map((x) => parseInt(x, 10));
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

/** Is `d` inside the [start, end) KST window? Handles windows that cross midnight. */
export function inQuietHours(d: Date, start: string, end: string): boolean {
  const p = kstParts(d);
  const now = p.hh * 60 + p.mm;
  const s = parseHm(start);
  const e = parseHm(end);
  if (s === e) return false;
  return s < e ? now >= s && now < e : now >= s || now < e;
}

/** Next moment after `d` when the quiet window ends. */
export function quietHoursEnd(d: Date, end: string): Date {
  const p = kstParts(d);
  const e = parseHm(end);
  let candidate = fromKst(p.y, p.m, p.d, Math.floor(e / 60), e % 60);
  if (candidate.getTime() <= d.getTime()) candidate = new Date(candidate.getTime() + DAY_MS);
  return candidate;
}

export function randInt(min: number, max: number): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  return Math.floor(lo + Math.random() * (hi - lo + 1));
}

export function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
