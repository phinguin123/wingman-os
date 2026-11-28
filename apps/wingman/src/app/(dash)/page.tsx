import Link from "next/link";
import { prisma } from "@/lib/db";
import { getProfile, getSettings } from "@/lib/settings";
import { BLOCKER_LABEL, evaluateGates } from "@/lib/gates";
import { MODE_LABEL } from "@/lib/labels";
import { AutoRefresh, JobPanel } from "@/components/client";
import { channelsOf, ContactBadges, PlatformBadge, relTime, toJobView } from "@/components/ui";
import { formatKst } from "@/lib/time";

export default async function Home() {
  const [settings, profile, jobs, takeovers, unlinked, worker, contactCount] = await Promise.all([
    getSettings(),
    getProfile(),
    prisma.replyJob.findMany({
      where: { status: { in: ["DEBOUNCING", "GENERATING", "AWAITING_APPROVAL", "SCHEDULED", "SENDING"] } },
      orderBy: { createdAt: "desc" },
      include: { contact: { include: { rooms: { select: { id: true, platform: true, accountName: true } } } } },
      take: 30,
    }),
    prisma.contact.findMany({ where: { takeoverUntil: { gt: new Date() } } }),
    prisma.matrixRoom.count({ where: { contactId: null, kind: "DM", ignored: false } }),
    prisma.workerState.findUnique({ where: { id: 1 } }),
    prisma.contact.count({ where: { archived: false } }),
  ]);

  const checklist = [
    { done: !!worker?.matrixOk, label: "Worker connected to Matrix", hint: worker?.lastError ?? "Start wingman-worker and Synapse" },
    { done: !!process.env.ANTHROPIC_API_KEY, label: "ANTHROPIC_API_KEY set", hint: "Add it to .env and restart" },
    { done: !!profile.name && profile.voiceSamples.length > 50, label: "My Profile + voice samples filled", hint: "/profile" },
    { done: contactCount > 0, label: "At least one contact linked", hint: "Log in to the bridges, then link chats in Unlinked" },
  ];

  return (
    <div className="space-y-6">
      <AutoRefresh ms={4000} />

      {checklist.some((c) => !c.done) && (
        <section className="card space-y-2">
          <h2 className="text-sm font-semibold">Setup checklist</h2>
          {checklist.map((c) => (
            <div key={c.label} className="flex items-start gap-2 text-sm">
              <span>{c.done ? "✅" : "⬜"}</span>
              <span className={c.done ? "text-zinc-400" : ""}>
                {c.label}
                {!c.done && <span className="block text-xs text-zinc-500">{c.hint}</span>}
              </span>
            </div>
          ))}
        </section>
      )}

      <section className="grid gap-3 sm:grid-cols-3">
        <div className="card">
          <div className="label">Automation</div>
          <div className="text-lg font-semibold">{settings.automationActive ? "Active" : "Paused"}</div>
          <div className="text-xs text-zinc-500">
            IG {settings.instagramAutoReply ? "on" : "off"} · Discord {settings.discordAutoReply ? "on" : "off"}
            {settings.quietHoursEnabled && ` · quiet ${settings.quietStart}–${settings.quietEnd} KST (${settings.quietMode})`}
          </div>
        </div>
        <Link href="/unlinked" className="card hover:border-zinc-700">
          <div className="label">Unlinked chats</div>
          <div className="text-lg font-semibold">{unlinked}</div>
          <div className="text-xs text-zinc-500">New IG / Discord DMs waiting to be assigned</div>
        </Link>
        <div className="card">
          <div className="label">Manual takeover</div>
          <div className="text-lg font-semibold">{takeovers.length}</div>
          <div className="truncate text-xs text-zinc-500">
            {takeovers.map((t) => `${t.name} (until ${formatKst(t.takeoverUntil!, false)})`).join(", ") || "None. You're not typing anywhere."}
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-zinc-300">Queue</h2>
        {jobs.length === 0 && <p className="text-sm text-zinc-500">Nothing pending. New messages show up here.</p>}
        {jobs.map((j) => {
          const g = evaluateGates(settings, j.contact, j.platform);
          const jobAccount = j.contact.rooms.find((r) => r.id === j.roomId)?.accountName;
          return (
            <div key={j.id} className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Link href={`/contacts/${j.contactId}`} className="font-semibold hover:underline">
                  {j.contact.name}
                </Link>
                <PlatformBadge platform={j.platform} account={jobAccount} />
                <span className="text-xs text-zinc-500">
                  {MODE_LABEL[j.contact.automationMode]} · {relTime(j.createdAt)} ago
                  {g.blockers.length > 0 && ` · ${g.blockers.map((b) => BLOCKER_LABEL[b]).join(", ")}`}
                </span>
                <span className="hidden sm:block">
                  <ContactBadges c={j.contact} channels={channelsOf(j.contact.rooms)} />
                </span>
              </div>
              <JobPanel job={toJobView(j)} />
            </div>
          );
        })}
      </section>
    </div>
  );
}
