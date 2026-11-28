"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { AutomationMode } from "@prisma/client";
import {
  approveJob,
  clearTakeover,
  holdJob,
  requestStrategy,
  requestSuggestion,
  restartCountdown,
  sendManual,
  setAutomation,
  skipJob,
} from "@/app/actions";
import { runAction, Spinner, useToast } from "./feedback";

/** Re-renders server components on an interval so new messages / jobs appear. */
export function AutoRefresh({ ms = 5000 }: { ms?: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, ms);
    return () => clearInterval(t);
  }, [ms, router]);
  return null;
}

export function KillSwitch({ active, readOnly }: { active: boolean; readOnly: boolean }) {
  const [pending, start] = useTransition();
  const toast = useToast();
  const on = active && !readOnly;
  return (
    <button
      onClick={() =>
        start(async () => {
          await runAction(
            () => setAutomation(!active),
            toast,
            active ? "Automation paused. Nothing will be sent automatically." : "Automation is ACTIVE. Semi/Full-Auto contacts can now send.",
          );
        })
      }
      disabled={pending}
      title={readOnly ? "Read-only: monthly spend cap reached" : "Master switch. Each contact's own mode (Off / Copilot / Semi / Full) decides what happens; Copilot never sends without your click."}
      className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-bold tracking-wide ring-1 transition ${
        on
          ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/40 hover:bg-emerald-500/25"
          : "bg-rose-500/15 text-rose-300 ring-rose-500/40 hover:bg-rose-500/25"
      }`}
    >
      {pending ? <Spinner /> : <span className={`h-2 w-2 rounded-full ${on ? "animate-pulse bg-emerald-400" : "bg-rose-400"}`} />}
      {readOnly ? "READ-ONLY" : active ? "AUTOMATION: ACTIVE" : "AUTOMATION: PAUSED"}
    </button>
  );
}

function Countdown({ to }: { to: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, Math.round((new Date(to).getTime() - now) / 1000));
  return <span className="tabular-nums">{left}s</span>;
}

export interface JobView {
  id: string;
  status: string;
  mode: AutomationMode;
  origin: string;
  countdownActive: boolean;
  sendAt: string | null;
  subtext: { read: string; mood: string; interest: string; what_they_want: string; timing?: string } | null;
  options: { label: string; bubbles: string[]; why: string }[];
  recommended: number;
  needsHuman: boolean;
  needsHumanReason: string | null;
  finalBubbles: string[];
  note: string | null;
  error: string | null;
}

/** A pending suggestion: subtext read, 3 options, editable text, countdown controls. */
export function JobPanel({ job, compact = false }: { job: JobView; compact?: boolean }) {
  const [pending, start] = useTransition();
  const toast = useToast();
  const act = (fn: () => Promise<unknown>, ok?: string) => start(async () => void (await runAction(fn, toast, ok)));
  const [sel, setSel] = useState(job.recommended ?? 0);
  const [text, setText] = useState((job.finalBubbles.length ? job.finalBubbles : job.options[job.recommended]?.bubbles ?? []).join("\n"));
  const [dirty, setDirty] = useState(false);

  const pick = (i: number) => {
    setSel(i);
    setText(job.options[i]?.bubbles.join("\n") ?? "");
    setDirty(true);
    if (job.countdownActive) act(() => holdJob(job.id), "Countdown paused while you choose");
  };
  const bubbles = text.split("\n").map((x) => x.trim()).filter(Boolean);
  const open = job.status === "AWAITING_APPROVAL";

  if (job.status === "DEBOUNCING" || job.status === "GENERATING") {
    return (
      <div className="card flex items-center gap-2 text-sm text-zinc-400">
        <span className="h-2 w-2 animate-pulse rounded-full bg-violet-400" />
        {job.status === "DEBOUNCING" ? "Waiting for them to finish typing…" : "Reading the conversation…"}
      </div>
    );
  }
  if (job.status === "SCHEDULED" || job.status === "SENDING") {
    return (
      <div className="card space-y-2 text-sm">
        <div className="flex items-center justify-between">
          <span className="text-emerald-300">
            {job.status === "SENDING" ? "Typing & sending…" : "Full-Auto reply scheduled"}
            {job.status === "SCHEDULED" && job.sendAt && (
              <>
                {" "}in <Countdown to={job.sendAt} />
              </>
            )}
          </span>
          {job.status === "SCHEDULED" && (
            <button className="btn btn-danger" disabled={pending} onClick={() => act(() => skipJob(job.id), "Scheduled reply cancelled")}>
              {pending ? <Spinner /> : "Cancel"}
            </button>
          )}
        </div>
        {job.subtext?.timing && <p className="text-xs text-zinc-500">⏱ {job.subtext.timing}</p>}
        <div className="space-y-1">
          {job.finalBubbles.map((b, i) => (
            <div key={i} className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-violet-600/80 px-3 py-1.5">
              {b}
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className={`card space-y-3 ${job.needsHuman ? "border-amber-600/60" : ""}`}>
      {job.needsHuman && (
        <div className="rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-200">⚠️ Needs you: {job.needsHumanReason}</div>
      )}
      {job.subtext && (
        <div className="space-y-1 text-sm">
          <div className="text-xs font-semibold uppercase tracking-wide text-violet-300">Subtext read</div>
          <p className="text-zinc-200">{job.subtext.read}</p>
          <p className="text-xs text-zinc-500">
            mood: {job.subtext.mood} · interest: {job.subtext.interest} · wants: {job.subtext.what_they_want}
          </p>
        </div>
      )}
      {!compact && (
        <div className="grid gap-2 sm:grid-cols-3">
          {job.options.map((o, i) => (
            <button
              key={i}
              onClick={() => pick(i)}
              disabled={!open}
              className={`rounded-lg border p-2 text-left text-sm transition ${
                sel === i ? "border-violet-500 bg-violet-500/10" : "border-zinc-800 hover:border-zinc-600"
              }`}
            >
              <div className="mb-1 flex items-center gap-1 text-xs text-zinc-400">
                {i === job.recommended && <span className="text-amber-300">★</span>}
                {o.label}
              </div>
              {o.bubbles.map((b, j) => (
                <div key={j} className="mb-1 w-fit rounded-2xl bg-zinc-800 px-2.5 py-1">
                  {b}
                </div>
              ))}
              <div className="mt-1 text-[11px] text-zinc-500">{o.why}</div>
            </button>
          ))}
        </div>
      )}
      {open && (
        <>
          <textarea
            className="input min-h-[64px]"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (!dirty && job.countdownActive) act(() => holdJob(job.id), "Countdown paused while you edit");
              setDirty(true);
            }}
            placeholder="One line per bubble"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              className="btn btn-primary"
              disabled={pending || !bubbles.length}
              onClick={() => act(() => approveJob(job.id, bubbles), "Sending now. It shows up in the chat within a few seconds.")}
            >
              {pending ? <Spinner /> : null} Send {bubbles.length > 1 ? `(${bubbles.length} bubbles)` : ""}
            </button>
            {job.countdownActive && job.sendAt ? (
              <>
                <span className="text-sm text-amber-300">
                  Auto-sends in <Countdown to={job.sendAt} />
                </span>
                <button className="btn" disabled={pending} onClick={() => act(() => holdJob(job.id), "Countdown held. It won't send until you press Send.")}>
                  Hold
                </button>
                <button className="btn" disabled={pending} onClick={() => act(() => restartCountdown(job.id, 30 + Math.max(0, (new Date(job.sendAt!).getTime() - Date.now()) / 1000)), "+30 seconds")}>
                  +30s
                </button>
              </>
            ) : job.mode === "SEMI_AUTO" ? (
              <button className="btn" disabled={pending} onClick={() => act(() => restartCountdown(job.id, 90, bubbles), "Countdown restarted: sends in 90s unless you stop it")}>
                Restart 90s countdown
              </button>
            ) : null}
            <button className="btn btn-ghost" disabled={pending} onClick={() => act(() => skipJob(job.id), "Skipped. Nothing will be sent.")}>
              Skip
            </button>
          </div>
          {job.note && <p className="text-xs text-zinc-500">{job.note}</p>}
        </>
      )}
      {job.error && <p className="text-xs text-rose-400">{job.error}</p>}
    </div>
  );
}

export function Composer({ contactId, rooms }: { contactId: string; rooms: { id: string; label: string }[] }) {
  const [text, setText] = useState("");
  const [room, setRoom] = useState(rooms[0]?.id ?? "");
  const [steer, setSteer] = useState("");
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<"send" | "suggest" | null>(null);
  const toast = useToast();
  if (!rooms.length) return null;
  return (
    <div className="card space-y-2">
      <div className="flex gap-2">
        {rooms.length > 1 && (
          <select className="input w-auto" value={room} onChange={(e) => setRoom(e.target.value)}>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        )}
        <textarea
          className="input min-h-[42px]"
          placeholder="Write it yourself (one line per bubble). Sending pauses automation for this contact."
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          className="btn btn-primary shrink-0"
          disabled={pending || !text.trim()}
          onClick={() =>
            start(async () => {
              setBusy("send");
              if (await runAction(() => sendManual(contactId, room, text), toast, "Sent. Automation is paused for this contact for a while (takeover).")) setText("");
              setBusy(null);
            })
          }
        >
          {busy === "send" ? <Spinner /> : null} Send
        </button>
      </div>
      <div className="flex gap-2">
        <input
          className="input"
          placeholder='Optional steer for Claude, e.g. "더 짧게", "장난스럽게", "약속 잡는 쪽으로"'
          value={steer}
          onChange={(e) => setSteer(e.target.value)}
        />
        <button
          className="btn shrink-0"
          disabled={pending}
          onClick={() =>
            start(async () => {
              setBusy("suggest");
              if (await runAction(() => requestSuggestion(contactId, steer), toast, "Asking Claude… the suggestion appears above in about 10–20 seconds.")) setSteer("");
              setBusy(null);
            })
          }
        >
          {busy === "suggest" ? <Spinner /> : "✨"} Suggest now
        </button>
      </div>
    </div>
  );
}

export function ActionButton({
  action,
  children,
  className = "btn",
  confirm: confirmText,
  success,
}: {
  action: () => Promise<unknown>;
  children: React.ReactNode;
  className?: string;
  confirm?: string;
  /** Toast shown when the action succeeds. */
  success?: string;
}) {
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <button
      className={className}
      disabled={pending}
      aria-busy={pending}
      onClick={() => {
        if (confirmText && !window.confirm(confirmText)) return;
        start(async () => void (await runAction(action, toast, success)));
      }}
    >
      {pending && <Spinner />}
      {children}
    </button>
  );
}

export function RefreshStrategyButton({ contactId, queued }: { contactId: string; queued: boolean }) {
  return queued ? (
    <span className="btn cursor-wait opacity-70">
      <span className="h-2 w-2 animate-pulse rounded-full bg-violet-400" /> Opus is thinking…
    </span>
  ) : (
    <ActionButton
      action={() => requestStrategy(contactId)}
      className="btn btn-primary"
      success="Strategy refresh queued. Opus usually takes 30–90 seconds."
    >
      ↻ Refresh strategy (Opus)
    </ActionButton>
  );
}

export function ClearTakeoverButton({ contactId }: { contactId: string }) {
  return (
    <ActionButton action={() => clearTakeover(contactId)} className="btn" success="Takeover ended. Automation can reply to this contact again.">
      End takeover now
    </ActionButton>
  );
}
