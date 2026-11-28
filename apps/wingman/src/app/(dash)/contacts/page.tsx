import Link from "next/link";
import { prisma } from "@/lib/db";
import { createContact, setArchived } from "@/app/actions";
import { ActionButton } from "@/components/client";
import { ActionForm, SubmitButton } from "@/components/feedback";
import { channelsOf, ContactSidebar, PlatformBadge } from "@/components/ui";
import { ModeSwitcher } from "@/components/ModeSwitcher";
import { getSettings, listProfiles } from "@/lib/settings";
import { ProfilePicker } from "@/components/ProfilePicker";
import { GOAL_LABEL } from "@/lib/labels";

export default async function ContactsPage() {
  const [archived, active, settings, profiles] = await Promise.all([
    prisma.contact.findMany({ where: { archived: true }, orderBy: { updatedAt: "desc" } }),
    prisma.contact.findMany({
      where: { archived: false },
      orderBy: { name: "asc" },
      include: { rooms: { select: { platform: true, accountName: true } } },
    }),
    getSettings(),
    listProfiles(),
  ]);
  const profileOpts = profiles.map((p) => ({ id: p.id, label: p.label, isDefault: p.isDefault }));
  const automationOn = settings.automationActive && !settings.readOnly;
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
        {active.length > 0 && (
          <div className="card space-y-3">
            <div>
              <div className="font-semibold">Who can Wingman reply to?</div>
              <p className="text-xs text-zinc-500">
                Automation is {automationOn ? <b className="text-emerald-300">ACTIVE</b> : <b className="text-rose-300">PAUSED</b>}
                {automationOn
                  ? ". Semi-Auto and Full-Auto contacts can be sent to without you."
                  : ", so nobody gets an automatic message, whatever their mode. Copilot never sends without your click."}
              </p>
            </div>
            {active.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800 pt-3">
                <span className="flex flex-wrap items-center gap-1.5">
                  <Link href={`/contacts/${c.id}`} className="font-medium hover:text-violet-300">
                    {c.name}
                  </Link>
                  {channelsOf(c.rooms).map((ch) => (
                    <PlatformBadge key={`${ch.platform}|${ch.account ?? ""}`} platform={ch.platform} account={ch.account} />
                  ))}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {profiles.length > 1 && (
                    <ProfilePicker key={`p${c.profileId}`} contactId={c.id} name={c.name} value={c.profileId} profiles={profileOpts} compact />
                  )}
                  <ModeSwitcher key={c.automationMode} contactId={c.id} name={c.name} mode={c.automationMode} automationActive={automationOn} size="sm" showHint={false} />
                </div>
              </div>
            ))}
          </div>
        )}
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
