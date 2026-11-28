import Link from "next/link";
import { notFound } from "next/navigation";
import type { Platform } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSettings, listProfiles } from "@/lib/settings";
import { ProfilePicker } from "@/components/ProfilePicker";
import { BLOCKER_LABEL, evaluateGates, takeoverActive } from "@/lib/gates";
import { GOAL_LABEL, MODE_LABEL, MOMENTUM_LABEL, SPEECH_LABEL } from "@/lib/labels";
import { formatKst, kstDateKey } from "@/lib/time";
import type { StrategyOutput } from "@/lib/claude/prompts";
import { addMemory, deleteContact, deleteMemory, setArchived, unlinkRoom, updateContact } from "@/app/actions";
import {
  ActionButton,
  AutoRefresh,
  ClearTakeoverButton,
  Composer,
  JobPanel,
  RefreshStrategyButton,
} from "@/components/client";
import { ImportForm } from "@/components/ImportForm";
import { ModeSwitcher } from "@/components/ModeSwitcher";
import { ActionForm, SubmitButton, UnsavedHint } from "@/components/feedback";
import { channelsOf, ContactBadges, ContactSidebar, PlatformBadge, roomLabel, TakeoverBadge, toJobView } from "@/components/ui";

const TABS = ["timeline", "strategy", "memory", "settings", "import"] as const;
type Tab = (typeof TABS)[number];

const ORIGIN_TAG: Record<string, string> = {
  NATIVE_APP: "you · app",
  WINGMAN_AUTO: "auto",
  WINGMAN_APPROVED: "approved",
  WINGMAN_DASHBOARD: "you · dashboard",
  IMPORT: "import",
};

const KIND_TAG: Record<string, string> = {
  story_reply: "story reply",
  reel_share: "reel",
  post_share: "post",
  image: "photo",
  video: "video",
  audio: "voice",
  file: "file",
  sticker: "sticker",
};

export default async function ContactPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string; limit?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const tab: Tab = (TABS as readonly string[]).includes(sp.tab ?? "") ? (sp.tab as Tab) : "timeline";
  const contact = await prisma.contact.findUnique({
    where: { id },
    include: { rooms: true, memories: { orderBy: [{ category: "asc" }, { createdAt: "asc" }] } },
  });
  if (!contact) notFound();
  const [settings, profiles] = await Promise.all([getSettings(), listProfiles()]);
  const counts = await prisma.message.groupBy({ by: ["platform"], where: { contactId: id }, _count: true });
  const kakaoCount = counts.find((c) => c.platform === "kakaotalk")?._count ?? 0;
  const badgeChannels = channelsOf(contact.rooms);
  if (kakaoCount) badgeChannels.push({ platform: "kakaotalk" });
  const primaryPlatform = contact.rooms.find((r) => r.platform)?.platform ?? "instagram";
  const gates = evaluateGates(settings, contact, primaryPlatform);

  return (
    <div className="grid gap-6 md:grid-cols-[280px_1fr]">
      <div className="hidden md:block">
        <ContactSidebar activeId={id} />
      </div>
      <div className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-xl font-semibold">{contact.name}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
              <ContactBadges c={contact} channels={badgeChannels} />
              <span>
                {GOAL_LABEL[contact.relationshipGoal]} · {SPEECH_LABEL[contact.speechLevel]}
              </span>
            </div>
          </div>
          <div className="space-y-1 text-xs sm:text-right">
            <ModeSwitcher
              key={contact.automationMode}
              contactId={contact.id}
              name={contact.name}
              mode={contact.automationMode}
              automationActive={settings.automationActive && !settings.readOnly}
            />
            <div>
              <ProfilePicker
                key={`p${contact.profileId}`}
                contactId={contact.id}
                name={contact.name}
                value={contact.profileId}
                profiles={profiles.map((p) => ({ id: p.id, label: p.label, isDefault: p.isDefault }))}
              />
            </div>
            {gates.blockers.length > 0 && contact.automationMode !== "OFF" && contact.automationMode !== "COPILOT" && (
              <div className="text-amber-300">Acting as Copilot right now: {gates.blockers.map((b) => BLOCKER_LABEL[b]).join(", ")}</div>
            )}
          </div>
        </div>
        {takeoverActive(contact) && contact.takeoverUntil && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-700/50 bg-amber-500/10 px-3 py-2 text-sm">
            <TakeoverBadge until={contact.takeoverUntil} />
            <span className="text-amber-100">
              You replied yourself, so automation for {contact.name} is paused until {formatKst(contact.takeoverUntil, false)}.
            </span>
            <ClearTakeoverButton contactId={id} />
          </div>
        )}

        <nav className="flex gap-1 overflow-x-auto">
          {TABS.map((t) => (
            <Link key={t} href={`/contacts/${id}?tab=${t}`} className={`tab capitalize ${tab === t ? "tab-active" : ""}`}>
              {t}
            </Link>
          ))}
        </nav>

        {tab === "timeline" && <Timeline contactId={id} name={contact.name} limit={Number(sp.limit) || 150} rooms={contact.rooms} />}
        {tab === "strategy" && <StrategyTab contact={contact} />}
        {tab === "memory" && <MemoryTab contactId={id} memories={contact.memories} />}
        {tab === "settings" && <SettingsTab contact={contact} />}
        {tab === "import" && <ImportForm contactId={id} />}
      </div>
    </div>
  );
}

async function Timeline({
  contactId,
  name,
  limit,
  rooms,
}: {
  contactId: string;
  name: string;
  limit: number;
  rooms: { id: string; platform: Platform | null; displayName: string; accountName: string }[];
}) {
  const [msgs, total, job] = await Promise.all([
    prisma.message.findMany({ where: { contactId }, orderBy: { ts: "desc" }, take: limit }),
    prisma.message.count({ where: { contactId } }),
    prisma.replyJob.findFirst({
      where: { contactId, status: { in: ["DEBOUNCING", "GENERATING", "AWAITING_APPROVAL", "SCHEDULED", "SENDING"] } },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  msgs.reverse();
  // Only label each bubble with my account when this person is on more than one of my IG accounts.
  const accountByRoom = new Map(rooms.map((r) => [r.id, r.accountName]));
  const multiAccount = new Set(rooms.filter((r) => r.platform === "instagram" && r.accountName).map((r) => r.accountName)).size > 1;
  let lastDay = "";
  return (
    <div className="space-y-3">
      <AutoRefresh ms={4000} />
      {total > msgs.length && (
        <Link href={`/contacts/${contactId}?tab=timeline&limit=${limit + 300}`} className="btn w-full">
          Load older ({total - msgs.length} more)
        </Link>
      )}
      <div className="card space-y-1.5">
        {msgs.length === 0 && <p className="text-sm text-zinc-500">No messages yet.</p>}
        {msgs.map((m) => {
          const day = kstDateKey(m.ts);
          const sep = day !== lastDay;
          lastDay = day;
          const out = m.direction === "OUT";
          return (
            <div key={m.id}>
              {sep && <div className="my-3 text-center text-[11px] text-zinc-500">{day}</div>}
              <div className={`flex ${out ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[85%] sm:max-w-[70%]`}>
                  <div
                    className={`whitespace-pre-wrap break-words rounded-2xl px-3 py-1.5 text-sm ${
                      out
                        ? m.origin === "WINGMAN_AUTO"
                          ? "rounded-br-sm bg-emerald-700/70"
                          : "rounded-br-sm bg-violet-600/80"
                        : "rounded-bl-sm bg-zinc-800"
                    } ${m.deleted ? "line-through opacity-50" : ""}`}
                  >
                    {KIND_TAG[m.kind] && <span className="mr-1 text-[10px] uppercase opacity-70">[{KIND_TAG[m.kind]}]</span>}
                    {m.body || <span className="opacity-60">({m.kind})</span>}
                  </div>
                  <div className={`mt-0.5 flex items-center gap-1 text-[10px] text-zinc-500 ${out ? "justify-end" : ""}`}>
                    <PlatformBadge platform={m.platform} account={multiAccount && m.roomId ? accountByRoom.get(m.roomId) : null} />
                    {formatKst(m.ts, false)}
                    {out && ORIGIN_TAG[m.origin] && <span>· {ORIGIN_TAG[m.origin]}</span>}
                    {m.edited && <span>· edited</span>}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
      {job && <JobPanel job={toJobView(job)} />}
      <Composer
        contactId={contactId}
        rooms={rooms.filter((r) => r.platform).map((r) => ({ id: r.id, label: roomLabel(r) }))}
      />
      {rooms.length === 0 && (
        <p className="text-sm text-zinc-500">
          {name} has no live Instagram/Discord room linked yet. Link one from{" "}
          <Link className="text-violet-300 underline" href="/unlinked">
            Unlinked
          </Link>
          .
        </p>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="label">{title}</div>
      <div className="whitespace-pre-wrap text-sm text-zinc-200">{children}</div>
    </div>
  );
}

function StrategyTab({
  contact,
}: {
  contact: {
    id: string;
    strategy: unknown;
    dossier: string;
    strategyUpdatedAt: Date | null;
    strategyRequestedAt: Date | null;
    strategyError: string | null;
    momentum: keyof typeof MOMENTUM_LABEL;
  };
}) {
  const s = contact.strategy as StrategyOutput | null;
  return (
    <div className="space-y-4">
      {contact.strategyRequestedAt && <AutoRefresh ms={5000} />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-zinc-500">
          {contact.strategyUpdatedAt ? `Updated ${formatKst(contact.strategyUpdatedAt)} KST` : "No strategy yet"} · nightly
          auto-sync + on demand · claude-opus-5-5
        </div>
        <RefreshStrategyButton contactId={contact.id} queued={!!contact.strategyRequestedAt} />
      </div>
      {contact.strategyError && <p className="rounded-lg bg-rose-900/30 px-3 py-2 text-sm text-rose-300">{contact.strategyError}</p>}
      {!s && <p className="text-sm text-zinc-500">Press refresh to build the first dossier and playbook from the full history.</p>}
      {s && (
        <>
          <div className="card space-y-3">
            <div className="flex items-center gap-2">
              <h3 className="font-semibold">Live Playbook</h3>
              <span className="text-xs text-zinc-500">momentum: {MOMENTUM_LABEL[contact.momentum]}</span>
            </div>
            <Section title="Current stage">{s.playbook.stage}</Section>
            <Section title="Positioning (how to show up now)">{s.playbook.positioning}</Section>
            <Section title="Pacing & push-pull (밀당) calibration">{s.playbook.pacing}</Section>
            <div className="space-y-1">
              <div className="label">Next 3 concrete moves</div>
              <ol className="space-y-2">
                {s.playbook.next_moves.map((m, i) => (
                  <li key={i} className="rounded-lg border border-zinc-800 p-2 text-sm">
                    <span className="mr-1 font-semibold text-violet-300">{i + 1}.</span>
                    {m.move}
                    <div className="text-xs text-zinc-500">{m.why}</div>
                  </li>
                ))}
              </ol>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <List title="Do" items={s.playbook.dos} color="text-emerald-300" />
              <List title="Don't" items={s.playbook.donts} color="text-rose-300" />
              <List title="Personal traps" items={s.playbook.traps} color="text-amber-300" />
            </div>
          </div>
          <div className="card space-y-3">
            <h3 className="font-semibold">Compatibility & psychology read</h3>
            <Section title="Summary">{s.compatibility.summary}</Section>
            <div className="grid gap-3 sm:grid-cols-2">
              <Section title="Reply cadence">{s.compatibility.reply_cadence}</Section>
              <Section title="Investment ratio">{s.compatibility.investment_ratio}</Section>
              <Section title="Emotional cues">{s.compatibility.emotional_cues}</Section>
              <Section title="Humor style">{s.compatibility.humor_style}</Section>
              <Section title="Attachment signals">{s.compatibility.attachment_signals}</Section>
              <Section title="Where you align">{s.compatibility.alignment}</Section>
            </div>
            <Section title="Friction points">{s.compatibility.friction_points}</Section>
          </div>
        </>
      )}
      {contact.dossier && (
        <details className="card">
          <summary className="cursor-pointer font-semibold">Dossier (what the live model reads)</summary>
          <div className="mt-3 whitespace-pre-wrap text-sm text-zinc-300">{contact.dossier}</div>
        </details>
      )}
    </div>
  );
}

function List({ title, items, color }: { title: string; items: string[]; color: string }) {
  return (
    <div>
      <div className={`label ${color}`}>{title}</div>
      <ul className="list-disc space-y-1 pl-4 text-sm">
        {items.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </div>
  );
}

const CATS = ["food", "pet", "schedule", "people", "inside_joke", "preference", "life", "boundary", "other"];

function MemoryTab({
  contactId,
  memories,
}: {
  contactId: string;
  memories: { id: string; category: string; content: string; source: string }[];
}) {
  const grouped = CATS.map((c) => ({ c, items: memories.filter((m) => m.category === c) })).filter((g) => g.items.length);
  return (
    <div className="space-y-4">
      <ActionForm action={addMemory.bind(null, contactId)} success="Pinned. Claude will remember this." className="card flex flex-wrap gap-2" resetOnSuccess>
        <select name="category" className="input w-auto">
          {CATS.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <input name="content" className="input flex-1" placeholder="e.g. 고양이 이름은 보리, 12/14 기말고사 끝남" required />
        <SubmitButton pendingText="Pinning…" doneText={null}>Pin detail</SubmitButton>
      </ActionForm>
      <p className="text-xs text-zinc-500">
        Auto items are re-extracted by Opus on every strategy refresh. Pinned items (yours) are never removed automatically.
      </p>
      {grouped.length === 0 && <p className="text-sm text-zinc-500">The memory vault is empty.</p>}
      {grouped.map((g) => (
        <div key={g.c} className="card space-y-1">
          <div className="label">{g.c.replace("_", " ")}</div>
          {g.items.map((m) => (
            <div key={m.id} className="flex items-start justify-between gap-2 text-sm">
              <span>
                {m.source === "MANUAL" && <span className="mr-1 text-amber-300">📌</span>}
                {m.content}
              </span>
              <ActionButton action={deleteMemory.bind(null, m.id)} className="btn btn-ghost px-2 py-0.5 text-xs" success="Removed">
                ✕
              </ActionButton>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function SettingsTab({
  contact,
}: {
  contact: {
    id: string;
    name: string;
    relationshipGoal: string;
    momentum: string;
    speechLevel: string;
    automationMode: string;
    notes: string;
    archived: boolean;
    rooms: { id: string; platform: Platform | null; displayName: string; remoteUserId: string | null; accountName: string }[];
  };
}) {
  return (
    <div className="space-y-4">
      <ActionForm action={updateContact.bind(null, contact.id)} success="Contact saved" className="card grid gap-3 sm:grid-cols-2" warnUnsaved>
        <div className="sm:col-span-2">
          <label className="label">Name</label>
          <input name="name" defaultValue={contact.name} className="input" />
        </div>
        <Select key={contact.automationMode} name="automationMode" label="Automation mode" value={contact.automationMode} options={MODE_LABEL} />
        <Select name="relationshipGoal" label="Relationship goal" value={contact.relationshipGoal} options={GOAL_LABEL} />
        <Select name="momentum" label="Momentum (Opus updates this nightly)" value={contact.momentum} options={MOMENTUM_LABEL} />
        <Select name="speechLevel" label="Speech level" value={contact.speechLevel} options={SPEECH_LABEL} />
        <div className="sm:col-span-2">
          <label className="label">Private notes (fed to Claude)</label>
          <textarea name="notes" defaultValue={contact.notes} className="input min-h-[80px]" placeholder="How you met, what you know, what to avoid…" />
        </div>
        <div className="space-y-1 text-xs text-zinc-500 sm:col-span-2">
          <p><b>Off</b>: log + learn only. <b>Copilot</b>: subtext read + 3 options, you click Send.</p>
          <p><b>Semi-Auto</b>: best option queued with a countdown (edit / hold / skip, or Telegram buttons).</p>
          <p><b>Full-Auto</b>: waits for them to stop typing, then a human-like delay, then sends.</p>
        </div>
        <div className="flex items-center gap-3 sm:col-span-2">
          <SubmitButton>Save</SubmitButton>
          <UnsavedHint />
        </div>
      </ActionForm>

      <div className="card space-y-2">
        <div className="label">Linked chats</div>
        {contact.rooms.length === 0 && <p className="text-sm text-zinc-500">None yet.</p>}
        {contact.rooms.map((r) => (
          <div key={r.id} className="flex items-center justify-between gap-2 text-sm">
            <span className="flex items-center gap-2">
              {r.platform && <PlatformBadge platform={r.platform} account={r.accountName} />}
              {r.displayName}
              <span className="hidden text-xs text-zinc-600 sm:inline">{r.remoteUserId}</span>
            </span>
            <ActionButton action={unlinkRoom.bind(null, r.id)} confirm="Unlink this chat? Its messages move back to Unlinked." success="Chat unlinked. It's back in Unlinked.">
              Unlink
            </ActionButton>
          </div>
        ))}
        <Link href="/unlinked" className="text-sm text-violet-300 underline">
          + Link another chat
        </Link>
      </div>

      <div className="card flex flex-wrap gap-2">
        <ActionButton
          action={setArchived.bind(null, contact.id, !contact.archived)}
          success={contact.archived ? "Contact restored" : "Contact archived. Pending replies cancelled."}
        >
          {contact.archived ? "Restore contact" : "Archive contact"}
        </ActionButton>
        <ActionButton
          action={deleteContact.bind(null, contact.id)}
          className="btn btn-danger"
          confirm="Delete this contact, its dossier, memory and imported KakaoTalk history? Linked IG/Discord chats return to Unlinked."
        >
          Delete
        </ActionButton>
      </div>
    </div>
  );
}

function Select({ name, label, value, options }: { name: string; label: string; value: string; options: Record<string, string> }) {
  return (
    <div>
      <label className="label">{label}</label>
      <select name={name} defaultValue={value} className="input">
        {Object.entries(options).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
    </div>
  );
}
