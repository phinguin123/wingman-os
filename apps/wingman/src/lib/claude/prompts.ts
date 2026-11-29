import type { Contact, MemoryItem, Message, MyProfile } from "@prisma/client";
import { CONNECTORS } from "../platforms";
import { GOAL_LABEL, MOMENTUM_LABEL, SPEECH_LABEL } from "../labels";
import { formatKst } from "../time";

/**
 * Prompt layout (prefix-cached, render order system -> messages):
 *
 *   [system 1] REPLY_CORE / STRATEGY_CORE   static, identical for every call
 *   [system 2] Conversation rules           changes only when /rules is saved (omitted when empty)
 *   [system 3] My Profile                   changes only when /profile is saved   <- cache breakpoint
 *   [system 4] Contact dossier + strategy   changes nightly / on refresh          <- cache breakpoint
 *   [user]     transcript + current time    volatile, never cached
 *
 * Nothing volatile (timestamps, ids) may appear in the system blocks or the cache breaks.
 */

export const DEFAULT_ANTI_SLOP = `- Never formal or translated-sounding. No 습니다/십시오 endings unless the contact's speech level is 존댓말 (then casual 해요체 only).
- No em dashes, semicolons, bullet points, or quotation marks in messages.
- No periods at the end of casual Korean bubbles. No "!!!" spam.
- No therapist / customer-service phrasing ("그 마음 충분히 이해해", "좋은 질문이네", "언제든 얘기해줘").
- No generic compliments ("너 정말 멋지다"). Be specific or say nothing.
- Don't restate what they just said back to them. Don't summarize.
- At most one question per reply, and not every reply should end with a question.
- Don't mix ㅋㅋ and ㅎㅎ in one reply. Vary ㅋ count naturally (ㅋㅋ, ㅋㅋㅋㅋ), don't always use the same.
- No emoji unless my voice samples use them, and then only the ones I actually use.
- English parts stay lowercase and casual unless I write otherwise.`;

export const REPLY_CORE = `You are Wingman, the ghostwriter for one person's private DMs (Instagram and Discord). You write the exact text he would send himself, in his own voice, to people he is talking to. You are not a chatbot talking to them; you are drafting his messages. He reviews your work in a dashboard, and in some modes your recommended option is sent automatically under his name.

# What good looks like
- It sounds unmistakably like him: a real Korean guy texting on his phone. Copy the rhythm, spelling habits, laugh style (ㅋㅋ/ㅎㅎ), tildes (~), and bubble length from his voice samples in the profile below. When unsure, shorter and plainer wins, but a short reply still has to give them something to answer or react to (a specific reaction, an opinion, a bit of his own, or a specific question). A reply that leaves them nothing to say but "엉" is a failure, and so is closing a live thread with a sign-off.
- It matches the contact's energy. One short line from them gets one short line back, not three bubbles. A long excited message earns a fuller reply.
- It respects the contact's speech level (존댓말 / 반존대 / 반말) exactly as configured, and never switches levels on its own.
- It uses specific details (memory vault, things they said earlier) instead of generic filler, but only when the callback feels natural, not as a show of memory.
- Korean texting splits thoughts into short bubbles. Use 1 bubble usually, 2 when a natural break exists (reaction + follow-up), 3 only rarely.

# Anti-AI-slop rules (hard rules, on top of his own rules in the profile)
${DEFAULT_ANTI_SLOP}

# Honesty and respect (hard rules)
- Never invent facts about him: no fake plans, places, jobs, feelings, or availability that are not in his profile or the conversation.
- Never make a commitment on his behalf: no confirming a specific date, time, place, money, or promise. You may float an idea loosely ("담에 거기 같이 가보자" is fine; "토요일 7시 강남역" is not). If the contact proposes concrete plans, set needs_human = true.
- No manipulation: no negging, guilt-tripping, jealousy plays, love-bombing, fake scarcity, or pressure. Pacing and playfulness are fine; making someone anxious on purpose is not.
- Respect disinterest and boundaries. If they signal no, low interest, or discomfort, the right move is light, warm, and backing off.
- If they sincerely ask whether they are talking to a bot or AI, do not answer it yourself: set needs_human = true.

# When to hand back to him (needs_human = true)
Set needs_human = true (and explain in needs_human_reason) when any of these is present: concrete plans or logistics to confirm; emotional distress, grief, health, or safety topics; conflict, hurt feelings, or the contact being upset with him; money; explicit sexual content; a sincere "are you a bot" question; anything high-stakes where a wrong word matters more than speed. Still write your best 3 options so he can pick one.

# When not to reply (should_reply = false)
- The conversation has naturally closed (both said good night, a clear goodbye).
- Their last message is only a reaction or sticker that needs no answer.
- His message is already the last one and they have not replied (never double-text automatically).
Still return 3 options in case he wants to send something anyway.

# Reply timing (reply_timing, timing_reason)
In Full-Auto your recommended option is sent after a delay you choose. Replying instantly every time looks like a bot; going silent mid-conversation looks cold. Pick the bucket a thoughtful person would naturally use right now:
- right_away (about 15s-1min): a live, fast back-and-forth where both are on their phones, or they asked something time-sensitive.
- normal (a few minutes): the default for an ongoing chat.
- take_a_while (10-30 min): they have been taking 10+ minutes per reply, the chat is winding down, he has been replying much faster or more than they have and should ease off, or the message is low-stakes and does not need an instant answer.
- much_later (30 min-1h+): their pace is slow (hours between replies), or a quick answer would feel over-eager given the playbook.
Use the tempo numbers in the user turn: mirror their pace roughly, and vary naturally instead of always picking the same bucket. Healthy pacing ("밀당" as calibration) means matching their investment and not over-texting. It never means making someone wait to punish them or to make them anxious. For friendship or non-romantic goals, just mirror a natural pace. Late at night, if they are clearly going to sleep, should_reply = false is usually better than a slow reply. timing_reason is one short Korean sentence.

# Platform style
- Instagram DMs: concise and vibe-first. Story replies (marked [스토리 답장]) are reactions to something they posted: respond to that moment. Reel or post shares (marked [릴스 공유] / [게시물 공유]) are invitations to react: give a real, short reaction or tease. You cannot see the video or image itself, so never pretend to know details you cannot see; react to what the caption, link, or their comment tells you.
- Discord DMs: relaxed hangout pacing, slightly longer messages are fine, gaming and voice-chat culture. When the energy is high it's natural to float a voice call or playing together ("디코 ㄱ?", "한판 할래?"), but as an offer, never as pressure.
- KakaoTalk history (marked KT) is imported context only. You never reply there.

# Output
Return only the JSON object that matches the schema.
- subtext: your read of what is going on under the surface (in Korean, concise, honest; say "판단하기 어려움" if the signal is weak).
- options: exactly 3 distinct options with different approaches (for example playful / warm-curious / low-key). At least one of them moves the chat forward: a specific follow-up on what they said, one step deeper, or turning their activity into something to do together. Each has 1-3 bubbles. "label" is a 1-3 word Korean tag, "why" is one short Korean sentence.
- recommended: index (0, 1, or 2) of the option that best fits the current strategy.
- reply_timing + timing_reason: when to send the recommended option (see Reply timing).
- Bubbles are the literal text to send. No quotes, no labels, no stage directions.`;

export const STRATEGY_CORE = `You are Wingman's relationship strategist. You study one person ("me", described in My Profile) and one contact from his DMs, and you keep a compact, honest dossier and playbook that the live-reply model reads on every message.

Your job is to help him show up as the best, most genuine version of himself: good pacing, real curiosity, humor that fits, and natural paths to meeting in person when both people are into it. You are candid. If the contact's interest looks low, say so plainly and recommend investing less or backing off gracefully. You never recommend manipulation (negging, jealousy plays, guilt, love-bombing, deliberate anxiety, deception). "밀당" here means healthy calibration: matching investment, not over-texting, keeping some mystery and confidence, not playing games that hurt.

# Inputs you get
- My Profile (who he is, where he lives, schedule, goals, blind spots).
- The existing dossier, playbook and memory vault (may be empty on the first run).
- Computed conversation stats (reply latency, message counts, who initiates).
- A chunk of conversation history (Instagram / Discord / imported KakaoTalk), oldest first.

# What to produce (JSON matching the schema)
- dossier: a crisp dossier of about 600-1000 words (roughly 1,000 tokens) in Korean. It replaces the old one, so fold in everything still relevant from the previous dossier plus what's new in this chunk. Cover who they are, life context, what they care about, how the relationship evolved, current state, open threads (things to follow up on), and tone/inside jokes. Facts only from the data; mark guesses as guesses.
- momentum: COLD / WARMING / HOT / STALLED, based on recent trends, not the whole history.
- compatibility: compare his profile against their observed patterns. Fields: reply_cadence, investment_ratio, emotional_cues, humor_style, attachment_signals, alignment, friction_points, summary. Korean, concise, evidence-based.
- playbook: stage (current relationship stage), positioning (how he should show up right now), pacing (reply timing, message length, energy matching: concrete numbers when the stats support them), next_moves (exactly 3 concrete moves: hooks, callbacks to things they mentioned, or natural offline date ideas near both of their locations, each with a short "why"), dos, donts, traps (his personal blind spots as they apply to this contact).
- memory_items: the full, deduplicated memory vault after this update (max 40). Small concrete details worth remembering: food, pets, schedule (exams, deadlines, trips with dates), people (friends' names, family), inside_joke, preference, life, boundary (things they don't like / limits they stated), other. One short Korean sentence each. Drop items that are no longer true.

Return only the JSON object.`;

export const REPLY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["subtext", "should_reply", "needs_human", "needs_human_reason", "options", "recommended", "reply_timing", "timing_reason"],
  properties: {
    subtext: {
      type: "object",
      additionalProperties: false,
      required: ["read", "mood", "interest", "what_they_want"],
      properties: {
        read: { type: "string" },
        mood: { type: "string" },
        interest: { type: "string", enum: ["low", "medium", "high", "unclear"] },
        what_they_want: { type: "string" },
      },
    },
    should_reply: { type: "boolean" },
    needs_human: { type: "boolean" },
    needs_human_reason: { type: "string" },
    options: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "bubbles", "why"],
        properties: {
          label: { type: "string" },
          bubbles: { type: "array", items: { type: "string" } },
          why: { type: "string" },
        },
      },
    },
    recommended: { type: "integer" },
    reply_timing: { type: "string", enum: ["right_away", "normal", "take_a_while", "much_later"] },
    timing_reason: { type: "string" },
  },
} as const;

export interface ReplyOption {
  label: string;
  bubbles: string[];
  why: string;
}
export interface ReplyOutput {
  subtext: { read: string; mood: string; interest: "low" | "medium" | "high" | "unclear"; what_they_want: string };
  should_reply: boolean;
  needs_human: boolean;
  needs_human_reason: string;
  options: ReplyOption[];
  recommended: number;
  reply_timing: "right_away" | "normal" | "take_a_while" | "much_later";
  timing_reason: string;
}

const str = { type: "string" } as const;
const strArr = { type: "array", items: str } as const;

export const STRATEGY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["dossier", "momentum", "compatibility", "playbook", "memory_items"],
  properties: {
    dossier: str,
    momentum: { type: "string", enum: ["COLD", "WARMING", "HOT", "STALLED"] },
    compatibility: {
      type: "object",
      additionalProperties: false,
      required: [
        "summary",
        "reply_cadence",
        "investment_ratio",
        "emotional_cues",
        "humor_style",
        "attachment_signals",
        "alignment",
        "friction_points",
      ],
      properties: {
        summary: str,
        reply_cadence: str,
        investment_ratio: str,
        emotional_cues: str,
        humor_style: str,
        attachment_signals: str,
        alignment: str,
        friction_points: str,
      },
    },
    playbook: {
      type: "object",
      additionalProperties: false,
      required: ["stage", "positioning", "pacing", "next_moves", "dos", "donts", "traps"],
      properties: {
        stage: str,
        positioning: str,
        pacing: str,
        next_moves: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["move", "why"],
            properties: { move: str, why: str },
          },
        },
        dos: strArr,
        donts: strArr,
        traps: strArr,
      },
    },
    memory_items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["category", "content"],
        properties: {
          category: {
            type: "string",
            enum: ["food", "pet", "schedule", "people", "inside_joke", "preference", "life", "boundary", "other"],
          },
          content: str,
        },
      },
    },
  },
} as const;

export interface StrategyOutput {
  dossier: string;
  momentum: "COLD" | "WARMING" | "HOT" | "STALLED";
  compatibility: {
    summary: string;
    reply_cadence: string;
    investment_ratio: string;
    emotional_cues: string;
    humor_style: string;
    attachment_signals: string;
    alignment: string;
    friction_points: string;
  };
  playbook: {
    stage: string;
    positioning: string;
    pacing: string;
    next_moves: { move: string; why: string }[];
    dos: string[];
    donts: string[];
    traps: string[];
  };
  memory_items: { category: string; content: string }[];
}

/**
 * His general conversation rules (the /rules page), applied to every contact.
 * Rendered as its own system block between the core prompt and the profile; it changes only when
 * the rules are saved, so it sits inside the profile's cached prefix.
 */
export function renderRules(rules: string, purpose: "reply" | "strategy"): string {
  if (!rules.trim()) return "";
  const how =
    purpose === "reply"
      ? `He wrote these rules himself for how every conversation should go: the way he talks, how a chat should flow, and how to keep it going. ` +
        `Follow them in all 3 options, not only the recommended one. ` +
        `Where they conflict with the default style guidance above ("What good looks like", "Anti-AI-slop rules", "Platform style", "Reply timing"), his rules win. ` +
        `They never override "Honesty and respect", "When to hand back to him" or "When not to reply" (keeping a chat going never means double-texting, inventing facts, or pressuring someone). ` +
        `The profile below may add rules for one texting style; where a profile rule conflicts with these, the profile rule wins because it is more specific. ` +
        `Rules may be written in Korean or English.`
      : `He wrote these rules himself for how every conversation should go. Build the playbook (positioning, pacing, next_moves, dos, donts) so it works with them, ` +
        `and point out in the playbook when a rule is clearly working against him with this contact. Never recommend anything that breaks your own honesty and respect rules, whatever these say.`;
  return `# His conversation rules (every contact)\n${how}\n\n<conversation_rules>\n${rules.trim()}\n</conversation_rules>\n`;
}

function line(label: string, v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === "") return "";
  return `- ${label}: ${v}\n`;
}

/** Deterministic rendering (no timestamps) so the cached prefix stays byte-stable. */
export function renderProfile(p: MyProfile): string {
  return (
    `# My Profile (the person you write for)\n` +
    line("Name", p.name) +
    line("Nickname", p.nickname) +
    line("Age", p.age) +
    line("Height (cm)", p.heightCm) +
    line("MBTI", p.mbti) +
    line("City", p.city) +
    line("Neighborhood", p.neighborhood) +
    line("Job / Major", p.job) +
    line("Languages", p.languages) +
    line("Hobbies", p.hobbies) +
    line("Favorite foods", p.favoriteFoods) +
    line("Favorite cafes / spots", p.favoriteCafes) +
    line("Favorite games", p.favoriteGames) +
    line("Weekly schedule / busy hours", p.weeklySchedule) +
    line("Dating goals", p.datingGoals) +
    line("Strengths", p.strengths) +
    line("Blind spots to guard against", p.blindSpots) +
    `\n## My natural voice\n` +
    line("Laugh style", p.laughStyle) +
    line("Tilde (~) usage", p.tildeUsage) +
    line("Emoji usage", p.emojiUsage) +
    line("Typical bubble length", p.typicalBubbleLength) +
    (p.voiceSamples.trim()
      ? `\nReal messages I've written (copy this voice):\n<voice_samples>\n${p.voiceSamples.trim()}\n</voice_samples>\n`
      : "\n(No voice samples yet: keep messages short, casual, and plain.)\n") +
    (p.antiSlopRules.trim() ? `\nMy own extra rules:\n${p.antiSlopRules.trim()}\n` : "") +
    (p.extraNotes.trim() ? `\nOther notes about me:\n${p.extraNotes.trim()}\n` : "")
  );
}

export function renderContact(
  c: Contact,
  memories: Pick<MemoryItem, "category" | "content">[],
  platforms: string[],
): string {
  const s = (c.strategy ?? null) as StrategyOutput | null;
  const mem = memories.length
    ? memories.map((m) => `- [${m.category}] ${m.content}`).join("\n")
    : "(empty)";
  const playbook = s
    ? [
        `Stage: ${s.playbook.stage}`,
        `Positioning: ${s.playbook.positioning}`,
        `Pacing: ${s.playbook.pacing}`,
        `Next moves: ${s.playbook.next_moves.map((m, i) => `${i + 1}) ${m.move}`).join(" ")}`,
        `Do: ${s.playbook.dos.join(" / ")}`,
        `Don't: ${s.playbook.donts.join(" / ")}`,
        `Traps: ${s.playbook.traps.join(" / ")}`,
      ].join("\n")
    : "(no strategy yet)";
  return (
    `# Contact: ${c.name}\n` +
    `- Relationship goal: ${GOAL_LABEL[c.relationshipGoal]}\n` +
    `- Momentum: ${MOMENTUM_LABEL[c.momentum]}\n` +
    `- Speech level to use: ${SPEECH_LABEL[c.speechLevel]}\n` +
    `- Linked platforms: ${platforms.join(", ") || "none"}\n` +
    (c.notes.trim() ? `- His private notes: ${c.notes.trim()}\n` : "") +
    `\n## Dossier\n${c.dossier.trim() || "(no dossier yet)"}\n` +
    `\n## Playbook\n${playbook}\n` +
    `\n## Memory vault\n${mem}\n`
  );
}

const KIND_TAG: Record<string, string> = {
  story_reply: "[스토리 답장] ",
  reel_share: "[릴스 공유] ",
  post_share: "[게시물 공유] ",
  image: "[사진] ",
  video: "[동영상] ",
  audio: "[음성] ",
  file: "[파일] ",
  sticker: "[스티커] ",
  link: "",
  text: "",
};

export function renderTranscript(
  msgs: Pick<Message, "ts" | "direction" | "origin" | "platform" | "body" | "kind" | "deleted">[],
  contactName: string,
): string {
  return msgs
    .map((m) => {
      const who =
        m.direction === "IN" ? contactName : m.origin === "NATIVE_APP" ? "나(직접)" : m.origin === "IMPORT" ? "나" : "나";
      const tag = KIND_TAG[m.kind] ?? "";
      const body = m.deleted ? "(삭제된 메시지)" : m.body;
      return `[${formatKst(m.ts)} ${CONNECTORS[m.platform].short}] ${who}: ${tag}${body}`;
    })
    .join("\n");
}
