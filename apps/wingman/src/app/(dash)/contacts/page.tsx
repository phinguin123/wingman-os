import Link from "next/link";
import { prisma } from "@/lib/db";
import { createContact, setArchived } from "@/app/actions";
import { ActionButton } from "@/components/client";
import { ActionForm, SubmitButton } from "@/components/feedback";
import { ContactSidebar } from "@/components/ui";
import { GOAL_LABEL } from "@/lib/labels";

export default async function ContactsPage() {
  const archived = await prisma.contact.findMany({ where: { archived: true }, orderBy: { updatedAt: "desc" } });
  return (
    <div className="grid gap-6 md:grid-cols-[320px_1fr]">
      <ContactSidebar />
      <div className="space-y-4">
        <ActionForm action={createContact} className="card flex gap-2">
          <input name="name" className="input" placeholder="New contact name (e.g. 지수)" required />
          <SubmitButton className="btn btn-primary shrink-0" pendingText="Adding…" doneText={null}>
            Add contact
          </SubmitButton>
        </ActionForm>
        <div className="card text-sm text-zinc-400">
          <p>
            Contacts are people, not chats. Link an Instagram room and a Discord room to the same contact to merge both into one
            timeline and one brain. New chats appear in{" "}
            <Link href="/unlinked" className="text-violet-300 underline">
              Unlinked
            </Link>
            . KakaoTalk history can be imported from a contact&apos;s Import tab.
          </p>
        </div>
        {archived.length > 0 && (
          <div className="card space-y-2">
            <div className="label">Archived</div>
            {archived.map((c) => (
              <div key={c.id} className="flex items-center justify-between text-sm">
                <span>
                  {c.name} <span className="text-xs text-zinc-500">{GOAL_LABEL[c.relationshipGoal]}</span>
                </span>
                <ActionButton action={setArchived.bind(null, c.id, false)} success="Contact restored">Restore</ActionButton>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
