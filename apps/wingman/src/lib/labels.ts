import type { AutomationMode, Momentum, RelationshipGoal, SpeechLevel } from "@prisma/client";

export const MODE_LABEL: Record<AutomationMode, string> = {
  OFF: "Off (Context Only)",
  COPILOT: "Copilot (Suggest Only)",
  SEMI_AUTO: "Semi-Auto (Countdown)",
  FULL_AUTO: "Full-Auto",
};

export const MODE_SHORT: Record<AutomationMode, string> = {
  OFF: "Off",
  COPILOT: "Copilot",
  SEMI_AUTO: "Semi",
  FULL_AUTO: "Auto",
};

export const MODE_COLOR: Record<AutomationMode, string> = {
  OFF: "bg-zinc-500/15 text-zinc-300 ring-zinc-500/30",
  COPILOT: "bg-sky-500/15 text-sky-300 ring-sky-500/30",
  SEMI_AUTO: "bg-amber-500/15 text-amber-300 ring-amber-500/30",
  FULL_AUTO: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30",
};

export const GOAL_LABEL: Record<RelationshipGoal, string> = {
  SERIOUS: "Serious Dating",
  CLOSER: "Getting Closer",
  CASUAL: "Casual",
  FRIEND: "Friend",
};

export const MOMENTUM_LABEL: Record<Momentum, string> = {
  COLD: "Cold",
  WARMING: "Warming",
  HOT: "Hot",
  STALLED: "Stalled",
};

export const MOMENTUM_COLOR: Record<Momentum, string> = {
  COLD: "bg-blue-500/15 text-blue-300 ring-blue-500/30",
  WARMING: "bg-orange-500/15 text-orange-300 ring-orange-500/30",
  HOT: "bg-rose-500/15 text-rose-300 ring-rose-500/30",
  STALLED: "bg-zinc-500/15 text-zinc-400 ring-zinc-500/30",
};

export const SPEECH_LABEL: Record<SpeechLevel, string> = {
  JONDAETMAL: "존댓말",
  BANJONDAE: "반존대",
  BANMAL: "반말",
};
