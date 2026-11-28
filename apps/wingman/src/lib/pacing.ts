import type { Message } from "@prisma/client";
import { randInt } from "./time";

/**
 * Dynamic Full-Auto reply timing.
 *
 * Claude picks a timing bucket for each reply (it sees the conversation, the playbook's pacing
 * advice and the tempo numbers below). The code then picks an exact delay inside that bucket,
 * pulled toward how fast the contact has been replying lately so his pace mirrors hers, and
 * clamped to the min / max in Settings.
 */

export const REPLY_TIMINGS = ["right_away", "normal", "take_a_while", "much_later"] as const;
export type ReplyTiming = (typeof REPLY_TIMINGS)[number];

/** Seconds, counted from her last message. */
const RANGE: Record<ReplyTiming, [number, number]> = {
  right_away: [15, 75],
  normal: [60, 360],
  take_a_while: [600, 1800],
  much_later: [1800, 4500],
};

export const TIMING_LABEL: Record<ReplyTiming, string> = {
  right_away: "바로",
  normal: "몇 분 뒤",
  take_a_while: "10~30분 뒤",
  much_later: "30분~1시간+ 뒤",
};

const SESSION_GAP_MS = 6 * 60 * 60 * 1000;

export interface Tempo {
  /** Her recent reply latencies to my messages, ms, newest last (same session only). */
  herRecent: number[];
  /** My recent reply latencies to her, ms. */
  myRecent: number[];
  herMedianMs: number | null;
  myMedianMs: number | null;
  /** Her last message came within 3 min of my previous one: a live back-and-forth. */
  live: boolean;
  /** How many bubbles she sent in a row at the end (unanswered). */
  herStreak: number;
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** `msgs` oldest first. A "reply" is the first message after the other side's last bubble. */
export function computeTempo(msgs: Pick<Message, "ts" | "direction">[], window = 8): Tempo {
  const her: number[] = [];
  const mine: number[] = [];
  for (let i = 1; i < msgs.length; i++) {
    const m = msgs[i];
    const prev = msgs[i - 1];
    if (m.direction === prev.direction) continue;
    const dt = m.ts.getTime() - prev.ts.getTime();
    if (dt > SESSION_GAP_MS) continue;
    (m.direction === "IN" ? her : mine).push(dt);
  }
  let herStreak = 0;
  for (let i = msgs.length - 1; i >= 0 && msgs[i].direction === "IN"; i--) herStreak++;

  let live = false;
  const firstOfStreak = msgs.length - herStreak;
  if (herStreak > 0 && firstOfStreak > 0) {
    live = msgs[firstOfStreak].ts.getTime() - msgs[firstOfStreak - 1].ts.getTime() < 3 * 60 * 1000;
  }
  const herRecent = her.slice(-window);
  const myRecent = mine.slice(-window);
  return { herRecent, myRecent, herMedianMs: median(herRecent), myMedianMs: median(myRecent), live, herStreak };
}

function fmt(ms: number | null): string {
  if (ms === null) return "n/a";
  const s = ms / 1000;
  if (s < 90) return `${Math.round(s)}초`;
  const m = s / 60;
  return m < 90 ? `${Math.round(m)}분` : `${(m / 60).toFixed(1)}시간`;
}

/** Volatile, goes in the user turn (never the cached system prompt). */
export function renderTempo(t: Tempo, minutesSinceHerLast: number): string {
  return (
    `Tempo: contact's recent reply times to him: ${t.herRecent.map((x) => fmt(x)).join(", ") || "n/a"} (median ${fmt(t.herMedianMs)}). ` +
    `His recent reply times: ${t.myRecent.map((x) => fmt(x)).join(", ") || "n/a"} (median ${fmt(t.myMedianMs)}). ` +
    `${t.live ? "Right now it is a live back-and-forth." : "Not a rapid back-and-forth right now."} ` +
    `The contact has sent ${t.herStreak} unanswered bubble(s); the last one was ${minutesSinceHerLast < 1 ? "just now" : `${Math.round(minutesSinceHerLast)} min ago`}.`
  );
}

function logUniform(lo: number, hi: number): number {
  return Math.exp(Math.log(lo) + Math.random() * (Math.log(hi) - Math.log(lo)));
}

/**
 * Exact delay in seconds (from her last message) for a timing bucket.
 * Inside the bucket, half the weight goes to mirroring her recent pace.
 */
export function pickDelaySec(timing: ReplyTiming, tempo: Tempo, floorSec: number, ceilSec: number): number {
  const [lo, hi] = RANGE[timing] ?? RANGE.normal;
  let sec = logUniform(lo, hi);
  if (tempo.herMedianMs !== null) {
    const mirror = Math.min(hi, Math.max(lo, (tempo.herMedianMs / 1000) * (0.7 + Math.random() * 0.6)));
    sec = Math.sqrt(sec * mirror);
  }
  // A live back-and-forth never suddenly goes quiet unless Claude explicitly asked for a long gap.
  if (tempo.live && (timing === "right_away" || timing === "normal")) sec = Math.min(sec, 150 + randInt(0, 60));
  const ceil = Math.max(floorSec, ceilSec);
  return Math.round(Math.min(ceil, Math.max(floorSec, sec)));
}
