import Link from "next/link";
import { getSettings } from "@/lib/settings";
import { saveConversationRules } from "@/app/actions";
import { ActionForm, SubmitButton, UnsavedHint } from "@/components/feedback";
import { RulesEditor } from "@/components/RulesEditor";
import { effectiveRules } from "@/lib/claude/rules";

export default async function RulesPage() {
  const s = await getSettings();
  const neverSaved = s.conversationRules === null;
  const rules = effectiveRules(s.conversationRules);

  return (
    <ActionForm action={saveConversationRules} success="Rules saved. The next reply uses them." className="space-y-4" warnUnsaved>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">AI Rules</h1>
          <p className="text-xs text-zinc-500">How every conversation should go, for every contact.</p>
        </div>
        <div className="flex items-center gap-3">
          <UnsavedHint />
          <SubmitButton>Save rules</SubmitButton>
        </div>
      </div>

      <section className="card space-y-2 text-sm text-zinc-300">
        <p>
          Write rules the way you'd brief a friend who texts for you: <b>how you talk</b>, <b>how a chat should flow</b>, and{" "}
          <b>how to keep the back-and-forth going</b>. Every reply and every strategy refresh reads these, for all contacts.
        </p>
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-zinc-400">
          <li>One rule per line. Be concrete: "end most replies with a hook" works better than "be engaging".</li>
          <li>An example in your own words helps a lot (예: "아 나도 그거 봤는데 ㅋㅋ 결말 별로지 않았음?").</li>
          <li>
            Your rules beat the built-in style defaults, but never the safety rules (no invented facts or plans, no pressure, no
            double-texting, hand-offs to you for plans, money and serious topics).
          </li>
          <li>
            Rules for one texting style go in that profile's "My own extra rules" on{" "}
            <Link href="/profile" className="text-violet-300 underline">
              My Profiles
            </Link>
            . If the two conflict, the profile wins.
          </li>
          <li>To test: open a contact and ask for a suggestion. Changes apply to the next reply, no restart needed.</li>
        </ul>
        {neverSaved && (
          <p className="rounded-lg bg-violet-500/10 px-3 py-2 text-xs text-violet-200 ring-1 ring-violet-500/30">
            These are the starter rules, already in use. Edit them and save to make them yours. Empty the box and save to turn
            general rules off.
          </p>
        )}
      </section>

      <section className="card">
        <RulesEditor initial={rules} />
      </section>
    </ActionForm>
  );
}
