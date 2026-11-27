"use client";

/**
 * Click feedback for the whole dashboard:
 *  - <ToastProvider> + useToast(): small success / error popups, bottom-right.
 *  - runAction(): calls a server action, turns `{ error }` results and thrown errors into toasts.
 *  - <ActionForm> + <SubmitButton>: forms that show "Saving…" → "✓ Saved", flag unsaved
 *    changes, never wipe your input on an error, and warn before leaving with unsaved edits.
 */

import { createContext, useCallback, useContext, useEffect, useRef, useState, useTransition } from "react";

// ---------------------------------------------------------------- toasts

type Tone = "success" | "error" | "info";
interface Toast {
  id: number;
  tone: Tone;
  text: string;
}
export interface ToastApi {
  success: (text: string) => void;
  error: (text: string) => void;
  info: (text: string) => void;
}

const noop: ToastApi = { success: () => {}, error: () => {}, info: () => {} };
const ToastCtx = createContext<ToastApi>(noop);
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const push = useCallback((tone: Tone, text: string) => {
    const id = ++seq.current;
    setToasts((t) => [...t.slice(-3), { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === "error" ? 7000 : 3500);
  }, []);
  const api = useRef<ToastApi>({
    success: (t) => push("success", t),
    error: (t) => push("error", t),
    info: (t) => push("info", t),
  }).current;

  return (
    <ToastCtx.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex flex-col items-end gap-2 sm:left-auto" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.tone === "error" ? "alert" : "status"}
            onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))}
            className={`toast-in pointer-events-auto flex max-w-sm cursor-pointer items-start gap-2 rounded-xl px-4 py-3 text-sm shadow-2xl ring-1 ${
              t.tone === "success"
                ? "bg-emerald-950/95 text-emerald-100 ring-emerald-500/50"
                : t.tone === "error"
                  ? "bg-rose-950/95 text-rose-100 ring-rose-500/50"
                  : "bg-zinc-900/95 text-zinc-100 ring-zinc-600"
            }`}
          >
            <span className="mt-px shrink-0">{t.tone === "success" ? "✓" : t.tone === "error" ? "⚠" : "•"}</span>
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------------------------------------------------------------- running actions

/** Next's redirect()/notFound() travel as errors; they must keep propagating. */
function isNavigation(e: unknown): boolean {
  const d = (e as { digest?: unknown })?.digest;
  return typeof d === "string" && (d.startsWith("NEXT_REDIRECT") || d.startsWith("NEXT_NOT_FOUND") || d.startsWith("NEXT_HTTP_ERROR"));
}

function friendly(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/Server Action/i.test(msg)) return "The app was just updated. Reload the page (Ctrl+R) and try again.";
  if (/Unauthorized/i.test(msg)) return "Your session expired. Reload the page and enter your PIN.";
  if (/fetch|network|Failed to fetch|Load failed/i.test(msg)) return "Can't reach the server. Is the SSH tunnel still open?";
  return "Something went wrong. Reload the page and try again.";
}

export type ActionResult = void | undefined | { error?: string; ok?: string };

/** Runs a server action and reports the outcome. Returns true on success. */
export async function runAction(fn: () => Promise<unknown>, toast: ToastApi, success?: string): Promise<boolean> {
  try {
    const r = (await fn()) as ActionResult;
    if (r && typeof r === "object" && r.error) {
      toast.error(r.error);
      return false;
    }
    const msg = (r && typeof r === "object" && r.ok) || success;
    if (msg) toast.success(msg);
    return true;
  } catch (e) {
    if (isNavigation(e)) throw e;
    console.error(e);
    toast.error(friendly(e));
    return false;
  }
}

// ---------------------------------------------------------------- forms

interface FormState {
  pending: boolean;
  dirty: boolean;
  savedAt: number;
}
const FormCtx = createContext<FormState>({ pending: false, dirty: false, savedAt: 0 });

export function ActionForm({
  action,
  success,
  className,
  children,
  resetOnSuccess = false,
  warnUnsaved = false,
}: {
  action: (form: FormData) => Promise<unknown>;
  success?: string;
  className?: string;
  children: React.ReactNode;
  resetOnSuccess?: boolean;
  /** Ask before leaving the page with unsaved edits (long forms). */
  warnUnsaved?: boolean;
}) {
  const toast = useToast();
  const [pending, start] = useTransition();
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState(0);

  useEffect(() => {
    if (!warnUnsaved || !dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [warnUnsaved, dirty]);

  return (
    <FormCtx.Provider value={{ pending, dirty, savedAt }}>
      <form
        className={className}
        onInput={() => setDirty(true)}
        onChange={() => setDirty(true)}
        onSubmit={(e) => {
          e.preventDefault();
          if (pending) return;
          const el = e.currentTarget;
          const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLElement | null;
          const fd = new FormData(el, submitter);
          start(async () => {
            const ok = await runAction(() => action(fd), toast, success);
            if (ok) {
              setDirty(false);
              setSavedAt(Date.now());
              if (resetOnSuccess) el.reset();
            }
          });
        }}
      >
        {children}
      </form>
    </FormCtx.Provider>
  );
}

export function Spinner({ className = "" }: { className?: string }) {
  return <span className={`inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-r-transparent ${className}`} aria-hidden />;
}

/** Submit button for <ActionForm>: Saving… while pending, ✓ Saved briefly after, a dot when there are unsaved edits. */
export function SubmitButton({
  children,
  pendingText = "Saving…",
  doneText = "✓ Saved",
  className = "btn btn-primary",
}: {
  children: React.ReactNode;
  pendingText?: string;
  doneText?: string | null;
  className?: string;
}) {
  const { pending, dirty, savedAt } = useContext(FormCtx);
  const [justSaved, setJustSaved] = useState(false);
  useEffect(() => {
    if (!savedAt) return;
    setJustSaved(true);
    const t = setTimeout(() => setJustSaved(false), 2200);
    return () => clearTimeout(t);
  }, [savedAt]);

  return (
    <button type="submit" className={`${className} relative`} disabled={pending} aria-busy={pending}>
      {pending ? (
        <>
          <Spinner /> {pendingText}
        </>
      ) : justSaved && doneText && !dirty ? (
        doneText
      ) : (
        <>
          {children}
          {dirty && <span className="ml-1 inline-block h-2 w-2 rounded-full bg-amber-400" title="Unsaved changes" />}
        </>
      )}
    </button>
  );
}

/** Small "Unsaved changes" hint to put next to a form's title. */
export function UnsavedHint() {
  const { dirty, pending } = useContext(FormCtx);
  if (!dirty || pending) return null;
  return <span className="text-xs text-amber-300">● Unsaved changes</span>;
}
