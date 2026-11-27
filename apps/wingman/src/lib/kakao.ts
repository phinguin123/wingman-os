import { createHash } from "node:crypto";
import { fromKst } from "./time";

/**
 * KakaoTalk chat-export (.txt) parser. Handles the common export layouts:
 *
 *  PC / mobile (KO):  --------------- 2024년 1월 5일 금요일 ---------------
 *                     [지수] [오후 3:15] 오늘 뭐해
 *  PC (EN):           --------------- Friday, January 5, 2024 ---------------
 *                     [Jisoo] [3:15 PM] hey
 *  Android (KO):      2024년 1월 5일 오후 3:15, 지수 : 오늘 뭐해
 *  iOS (KO):          2024. 1. 5. 오후 3:15, 지수 : 오늘 뭐해
 *  iOS / Android(EN): Jan 5, 2024 at 3:15 PM, Jisoo : hey    |  January 5, 2024, 3:15 PM, Jisoo : hey
 *
 * Lines that match nothing are continuation lines of the previous (multi-line) message.
 * Times are KST wall-clock.
 */

export interface KakaoMessage {
  ts: Date;
  sender: string;
  body: string;
  kind: string;
}

export interface KakaoParseResult {
  messages: KakaoMessage[];
  senders: { name: string; count: number }[];
  title: string | null;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function monthFromName(s: string): number | null {
  return MONTHS[s.slice(0, 3).toLowerCase()] ?? null;
}

function to24h(h: number, ampm?: string | null): number {
  if (!ampm) return h;
  const pm = ampm === "오후" || ampm.toUpperCase() === "PM";
  const am = ampm === "오전" || ampm.toUpperCase() === "AM";
  if (pm && h < 12) return h + 12;
  if (am && h === 12) return 0;
  return h;
}

const MEDIA: Record<string, string> = {
  사진: "image",
  동영상: "video",
  이모티콘: "sticker",
  음성메시지: "audio",
  파일: "file",
  Photo: "image",
  Photos: "image",
  Video: "video",
  Emoticons: "sticker",
  Emoticon: "sticker",
  "Voice Note": "audio",
};

function kindOf(body: string): string {
  const t = body.trim();
  if (MEDIA[t]) return MEDIA[t];
  if (/^사진 \d+장$/.test(t) || /^\d+ photos?$/i.test(t)) return "image";
  if (/^https?:\/\//.test(t)) return "link";
  return "text";
}

const RE = {
  dateKo: /^-{3,}\s*(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일.*-{3,}\s*$/,
  dateEn: /^-{3,}\s*(?:[A-Za-z]+,\s*)?([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})\s*-{3,}\s*$/,
  dateKoBare: /^(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일\s*[월화수목금토일]요일\s*$/,
  bracket: /^\[(.+?)\]\s\[(오전|오후|AM|PM)?\s?(\d{1,2}):(\d{2})\s?(AM|PM)?\]\s?(.*)$/,
  androidKo: /^(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일\s*(오전|오후)?\s*(\d{1,2}):(\d{2}),\s(.+?)\s:\s(.*)$/,
  iosDots: /^(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?\s*(오전|오후)?\s*(\d{1,2}):(\d{2}),\s(.+?)\s:\s(.*)$/,
  en: /^([A-Za-z]{3,9})\s+(\d{1,2}),\s*(\d{4})(?:\s+at|,)\s+(\d{1,2}):(\d{2})\s?(AM|PM)?,\s(.+?)\s:\s(.*)$/,
  header: /(님과 카카오톡 대화|Talk_|KakaoTalk Chats with|저장한 날짜|Date Saved)/,
};

export function parseKakaoExport(raw: string): KakaoParseResult {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const out: KakaoMessage[] = [];
  let title: string | null = null;
  let cur: { y: number; m: number; d: number } | null = null;

  const push = (y: number, m: number, d: number, hh: number, mm: number, sender: string, body: string) => {
    out.push({ ts: fromKst(y, m, d, hh, mm), sender: sender.trim(), body, kind: kindOf(body) });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i < 3 && RE.header.test(line)) {
      if (!title) title = line.trim();
      continue;
    }
    if (!line.trim()) {
      // blank line inside a multi-line message is preserved; trailing blanks are trimmed later
      if (out.length) out[out.length - 1].body += "\n";
      continue;
    }
    let m: RegExpMatchArray | null;
    if ((m = line.match(RE.dateKo)) || (m = line.match(RE.dateKoBare))) {
      cur = { y: +m[1], m: +m[2], d: +m[3] };
      continue;
    }
    if ((m = line.match(RE.dateEn))) {
      const mo = monthFromName(m[1]);
      if (mo) {
        cur = { y: +m[3], m: mo, d: +m[2] };
        continue;
      }
    }
    if ((m = line.match(RE.bracket)) && cur) {
      const h = to24h(+m[3], m[2] || m[5]);
      push(cur.y, cur.m, cur.d, h, +m[4], m[1], m[6]);
      continue;
    }
    if ((m = line.match(RE.androidKo)) || (m = line.match(RE.iosDots))) {
      push(+m[1], +m[2], +m[3], to24h(+m[5], m[4]), +m[6], m[7], m[8]);
      continue;
    }
    if ((m = line.match(RE.en))) {
      const mo = monthFromName(m[1]);
      if (mo) {
        push(+m[3], mo, +m[2], to24h(+m[4], m[6]), +m[5], m[7], m[8]);
        continue;
      }
    }
    // System lines like "2024년 1월 5일 오후 3:15, 지수님이 들어왔습니다." have no " : " -> skip them.
    if (/^\d{4}[.년]/.test(line) && !line.includes(" : ")) continue;
    if (out.length) out[out.length - 1].body += "\n" + line;
  }

  for (const msg of out) msg.body = msg.body.replace(/\n+$/g, "");
  const counts = new Map<string, number>();
  for (const msg of out) counts.set(msg.sender, (counts.get(msg.sender) ?? 0) + 1);
  const senders = Array.from(counts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
  return { messages: out.filter((x) => x.body.trim().length > 0), senders, title };
}

/** Stable id so re-importing the same file never duplicates messages. */
export function kakaoEventId(contactId: string, m: KakaoMessage, ordinal: number): string {
  const h = createHash("sha256")
    .update(`${contactId}|${m.ts.toISOString()}|${m.sender}|${m.body}|${ordinal}`)
    .digest("hex")
    .slice(0, 32);
  return `kakao:${h}`;
}
