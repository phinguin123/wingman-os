"use client";

import { useRef, useState } from "react";
import { DEFAULT_CONVERSATION_RULES, RULE_EXAMPLES } from "@/lib/claude/rules";

const MAX = 8000;
const norm = (t: string) => t.replace(/^[-*•]\s*/, "").trim().toLowerCase();

/** The rules textarea plus click-to-add example rules. Lives inside an <ActionForm>. */
export function RulesEditor({ initial }: { initial: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(initial);
  const have = new Set(text.split("\n").map(norm).filter(Boolean));

  /** Change the box the same way typing would, so the form notices unsaved edits. */
  function setValue(v: string) {
    const el = ref.current;
    if (!el) return;
    el.value = v;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    setText(v);
  }

  function add(rule: string) {
    const cur = ref.current?.value ?? "";
    setValue(cur.trim() ? `${cur.replace(/\s+$/, "")}\n- ${rule}` : `- ${rule}`);
    ref.current?.focus();
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <div className="space-y-2">
        <textarea
          ref={ref}
          name="conversationRules"
          defaultValue={initial}
          onInput={(e) => setText(e.currentTarget.value)}
          rows={26}
          maxLength={MAX}
          spellCheck={false}
          placeholder="- Every reply should leave them something easy to answer&#10;- Have opinions, don't just agree"
          className="input font-mono text-[13px] leading-relaxed placeholder:italic placeholder:text-zinc-600"
        />
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
          <span>
            {text.length.toLocaleString()} / {MAX.toLocaleString()} characters · Korean or English both work · <code># headings</code> are fine
          </span>
          <button
            type="button"
            className="btn btn-ghost px-2 py-1 text-xs"
            onClick={() => {
              if (text.trim() && text.trim() !== DEFAULT_CONVERSATION_RULES && !confirm("Replace your rules with the starter rules?")) return;
              setValue(DEFAULT_CONVERSATION_RULES);
            }}
          >
            Reset to starter rules
          </button>
        </div>
      </div>

      <aside className="space-y-4">
        <div>
          <h3 className="text-sm font-semibold">Ideas to add</h3>
          <p className="text-xs text-zinc-500">Click one to add it to the end of your rules, then edit the wording to sound like you.</p>
        </div>
        {RULE_EXAMPLES.map((g) => (
          <div key={g.group} className="space-y-1.5">
            <div className="label">{g.group}</div>
            {g.rules.map((r) => {
              const added = have.has(norm(r));
              return (
                <button
                  key={r}
                  type="button"
                  disabled={added}
                  onClick={() => add(r)}
                  className="flex w-full items-start gap-2 rounded-lg border border-zinc-800 px-2.5 py-1.5 text-left text-xs text-zinc-300 transition hover:border-violet-500/60 hover:bg-zinc-800/60 disabled:cursor-default disabled:opacity-40 disabled:hover:border-zinc-800 disabled:hover:bg-transparent"
                >
                  <span className="mt-px shrink-0 text-violet-300">{added ? "✓" : "+"}</span>
                  <span>{r}</span>
                </button>
              );
            })}
          </div>
        ))}
      </aside>
    </div>
  );
}
