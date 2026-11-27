"use client";

import { useOptimistic, useTransition } from "react";
import type { AutomationMode } from "@prisma/client";
import { setContactMode } from "@/app/actions";
import { runAction, Spinner, useToast } from "./feedback";

const ORDER: AutomationMode[] = ["OFF", "COPILOT", "SEMI_AUTO", "FULL_AUTO"];

const SHORT: Record<AutomationMode, string> = {
  OFF: "Off",
  COPILOT: "Copilot",
  SEMI_AUTO: "Semi-Auto",
  FULL_AUTO: "Full-Auto",
};

const ACTIVE_STYLE: Record<AutomationMode, string> = {
  OFF: "bg-zinc-600 text-white",
  COPILOT: "bg-sky-600 text-white",
  SEMI_AUTO: "bg-amber-500 text-zinc-950",
  FULL_AUTO: "bg-emerald-500 text-zinc-950",
};

/** What the mode does right now, given the global kill switch. */
export function modeExplainer(mode: AutomationMode, automationActive: boolean): string {
  switch (mode) {
    case "OFF":
      return "Reads and learns only. No suggestions, nothing sent.";
    case "COPILOT":
      return "Suggests replies. Nothing is sent until you click Send.";
    case "SEMI_AUTO":
      return automationActive
        ? "Picks a reply and sends it after a countdown unless you edit, hold or skip it."
        : "Would send after a countdown, but automation is PAUSED, so for now it only suggests.";
    case "FULL_AUTO":
      return automationActive
        ? "Replies by itself after a human-like delay. You can still cancel or reply yourself."
        : "Would reply by itself, but automation is PAUSED, so for now it only suggests.";
  }
}

export function ModeSwitcher({
  contactId,
  name,
  mode,
  automationActive,
  size = "md",
  showHint = true,
}: {
  contactId: string;
  name: string;
  mode: AutomationMode;
  automationActive: boolean;
  size?: "sm" | "md";
  showHint?: boolean;
}) {
  const toast = useToast();
  const [pending, start] = useTransition();
  const [current, setCurrent] = useOptimistic(mode);

  const choose = (next: AutomationMode) => {
    if (next === current || pending) return;
    if (
      next === "FULL_AUTO" &&
      !window.confirm(
        `Full-Auto for ${name}: Wingman will reply to ${name} by itself, without asking you, whenever automation is ACTIVE.\n\nContinue?`,
      )
    )
      return;
    start(async () => {
      setCurrent(next);
      await runAction(() => setContactMode(contactId, next), toast, `${name}: ${SHORT[next]}. ${modeExplainer(next, automationActive)}`);
    });
  };

  const pad = size === "sm" ? "px-2 py-1 text-[11px]" : "px-3 py-1.5 text-xs";
  return (
    <div className="space-y-1">
      <div role="radiogroup" aria-label={`Automation mode for ${name}`} className="inline-flex rounded-lg border border-zinc-700 bg-zinc-900 p-0.5">
        {ORDER.map((m) => {
          const on = m === current;
          return (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={pending}
              onClick={() => choose(m)}
              className={`flex items-center gap-1 rounded-md font-semibold transition ${pad} ${
                on ? ACTIVE_STYLE[m] : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              }`}
            >
              {pending && on && <Spinner className="h-3 w-3" />}
              {SHORT[m]}
            </button>
          );
        })}
      </div>
      {showHint && <p className="text-xs text-zinc-500">{modeExplainer(current, automationActive)}</p>}
    </div>
  );
}
