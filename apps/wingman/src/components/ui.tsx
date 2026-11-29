import Link from "next/link";
import type { Contact, MatrixRoom, ReplyJob } from "@prisma/client";
import { prisma } from "@/lib/db";
import { CONNECTORS } from "@/lib/platforms";
import { MODE_COLOR, MODE_SHORT, MOMENTUM_COLOR, MOMENTUM_LABEL } from "@/lib/labels";
import { takeoverActive } from "@/lib/gates";
import { fmtKrw, fmtUsd, spendSummary } from "@/lib/spend";
import { getSettings } from "@/lib/settings";
import { logout } from "@/app/actions";
import { KillSwitch, type JobView } from "./client";

export function Badge({ className, children }: { className: string; children: React.ReactNode }) {
  return <span className={`badge ${className}`}>{children}</span>;
}

/** `account` = which of my logins (e.g. Instagram username) the chat is on. */
export function PlatformBadge({ platform, account }: { platform: keyof typeof CONNECTORS; account?: string | null }) {
  const c = CONNECTORS[platform];
  return (
    <Badge className={c.color}>
      {c.short}
      {account ? <span className="font-normal opacity-80"> @{account}</span> : null}
    </Badge>
  );
}

export interface Channel {
  platform: keyof typeof CONNECTORS;
  account?: string | null;
}

/** One badge per platform + my account (an IG chat on each of two accounts gives two badges). */
export function channelsOf(rooms: { platform: MatrixRoom["platform"]; accountName?: string | null }[]): Channel[] {
  const seen = new Map<string, Channel>();
  for (const r of rooms) {
    if (!r.platform) continue;
    const account = r.accountName || null;
    seen.set(`${r.platform}|${account ?? ""}`, { platform: r.platform, account });
  }
  return [...seen.values()];
}

export function TakeoverBadge({ until }: { until: Date }) {
  const min = Math.max(1, Math.round((until.getTime() - Date.now()) / 60000));
  return <Badge className="bg-amber-500/15 text-amber-300 ring-amber-500/40">✋ Manual Takeover Active · {min}m</Badge>;
}

export function ContactBadges({ c, channels }: { c: Contact; channels: Channel[] }) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      {channels.map((ch) => (
        <PlatformBadge key={`${ch.platform}|${ch.account ?? ""}`} platform={ch.platform} account={ch.account} />
      ))}
      <Badge className={MODE_COLOR[c.automationMode]}>{MODE_SHORT[c.automationMode]}</Badge>
      <Badge className={MOMENTUM_COLOR[c.momentum]}>{MOMENTUM_LABEL[c.momentum]}</Badge>
      {takeoverActive(c) && c.takeoverUntil && <TakeoverBadge until={c.takeoverUntil} />}
    </div>
  );
}

export function relTime(d: Date | null | undefined): string {
  if (!d) return "";
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function toJobView(j: ReplyJob): JobView {
  return {
    id: j.id,
    status: j.status,
    mode: j.mode,
    origin: j.origin,
    countdownActive: j.countdownActive,
    sendAt: j.sendAt ? j.sendAt.toISOString() : null,
    subtext: (j.subtext as JobView["subtext"]) ?? null,
    options: (j.options as JobView["options"]) ?? [],
    recommended: j.recommended ?? 0,
    needsHuman: j.needsHuman,
    needsHumanReason: j.needsHumanReason,
    finalBubbles: (j.finalBubbles as string[] | null) ?? [],
    note: j.cancelReason,
    error: j.error,
  };
}

const NAV = [
  { href: "/", label: "Home" },
  { href: "/contacts", label: "Contacts" },
  { href: "/unlinked", label: "Unlinked" },
  { href: "/profile", label: "My Profiles" },
  { href: "/rules", label: "AI Rules" },
  { href: "/settings", label: "Settings" },
  { href: "/costs", label: "Costs" },
];

export async function Header() {
  const [settings, spend, unlinked, worker] = await Promise.all([
    getSettings(),
    spendSummary(),
    prisma.matrixRoom.count({ where: { contactId: null, kind: "DM", ignored: false } }),
    prisma.workerState.findUnique({ where: { id: 1 } }),
  ]);
  const workerOnline = !!worker?.heartbeatAt && Date.now() - worker.heartbeatAt.getTime() < 60_000;
  return (
    <header className="sticky top-0 z-20 border-b border-zinc-800 bg-zinc-950/90 backdrop-blur">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
        <Link href="/" className="flex items-center gap-2 font-semibold">
          <span className="grid h-6 w-6 place-items-center rounded-md bg-violet-600 text-xs">W</span>
          <span className="hidden sm:inline">Wingman OS</span>
        </Link>
        <KillSwitch active={settings.automationActive} readOnly={settings.readOnly} />
        <div className="ml-auto flex items-center gap-3 text-xs">
          <div className="text-right leading-tight" title="Claude API spend (KST day / month)">
            <div>
              <span className="text-zinc-500">Today </span>
              <span className="font-semibold">{fmtUsd(spend.todayUsd)}</span>
              <span className="text-zinc-500"> · {fmtKrw(spend.todayKrw)}</span>
            </div>
            <div>
              <span className="text-zinc-500">Month </span>
              <span className={`font-semibold ${spend.capPct >= 0.8 ? "text-amber-300" : ""}`}>{fmtUsd(spend.monthUsd)}</span>
              <span className="text-zinc-500">
                {" "}/ {fmtUsd(spend.capUsd)} · {fmtKrw(spend.monthKrw)}
              </span>
            </div>
          </div>
          <span
            className={`h-2.5 w-2.5 rounded-full ${workerOnline && worker?.matrixOk ? "bg-emerald-400" : "bg-rose-500"}`}
            title={workerOnline ? (worker?.matrixOk ? "Worker online, Matrix connected" : `Matrix: ${worker?.lastError ?? "connecting"}`) : "Worker offline"}
          />
        </div>
      </div>
      <nav className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-3 pb-2 text-sm">
        {NAV.map((n) => (
          <Link key={n.href} href={n.href} className="tab whitespace-nowrap">
            {n.label}
            {n.href === "/unlinked" && unlinked > 0 && (
              <span className="ml-1 rounded-full bg-violet-600 px-1.5 text-[10px] font-bold text-white">{unlinked}</span>
            )}
          </Link>
        ))}
        <form action={logout} className="ml-auto">
          <button className="tab whitespace-nowrap">Lock</button>
        </form>
      </nav>
      {settings.readOnly && (
        <div className="bg-rose-900/40 px-4 py-1.5 text-center text-xs text-rose-200">
          Read-Only: the monthly spend cap ({fmtUsd(settings.monthlyCapUsd)}) is reached. Messages are still logged; no Claude calls
          or auto-sends until next month or a higher cap in Settings.
        </div>
      )}
    </header>
  );
}

export async function ContactSidebar({ activeId }: { activeId?: string }) {
  const contacts = await prisma.contact.findMany({
    where: { archived: false },
    orderBy: [{ lastInboundAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    include: {
      rooms: { select: { platform: true, accountName: true } },
      jobs: { where: { status: "AWAITING_APPROVAL" }, select: { id: true } },
    },
  });
  return (
    <aside className="space-y-1">
      {contacts.map((c) => {
        return (
          <Link
            key={c.id}
            href={`/contacts/${c.id}`}
            className={`block rounded-lg border px-3 py-2 transition ${
              c.id === activeId ? "border-violet-600 bg-violet-600/10" : "border-zinc-800 hover:border-zinc-700 hover:bg-zinc-900"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-medium">{c.name}</span>
              <span className="flex items-center gap-1 text-xs text-zinc-500">
                {c.jobs.length > 0 && <span className="h-2 w-2 rounded-full bg-violet-400" title="Suggestion waiting" />}
                {relTime(c.lastInboundAt)}
              </span>
            </div>
            <div className="mt-1">
              <ContactBadges c={c} channels={channelsOf(c.rooms)} />
            </div>
          </Link>
        );
      })}
      {contacts.length === 0 && (
        <p className="px-1 text-sm text-zinc-500">
          No contacts yet. Link a chat from <Link className="text-violet-300 underline" href="/unlinked">Unlinked</Link>.
        </p>
      )}
    </aside>
  );
}

export function roomLabel(r: Pick<MatrixRoom, "platform" | "displayName"> & { accountName?: string | null }): string {
  const via = r.accountName ? ` @${r.accountName}` : "";
  return `${r.platform ? CONNECTORS[r.platform].short : "?"}${via} · ${r.displayName}`;
}
