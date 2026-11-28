import { prisma } from "@/lib/db";
import { linkRoom, setRoomIgnored } from "@/app/actions";
import { ActionButton, AutoRefresh } from "@/components/client";
import { ActionForm, SubmitButton } from "@/components/feedback";
import { PlatformBadge, relTime } from "@/components/ui";

export default async function UnlinkedPage() {
  const [rooms, ignored, contacts, other] = await Promise.all([
    prisma.matrixRoom.findMany({
      where: { contactId: null, kind: "DM", ignored: false },
      orderBy: { lastMessageAt: { sort: "desc", nulls: "last" } },
      include: { _count: { select: { messages: true } } },
    }),
    prisma.matrixRoom.findMany({ where: { contactId: null, ignored: true }, orderBy: { updatedAt: "desc" }, take: 50 }),
    prisma.contact.findMany({ where: { archived: false }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.matrixRoom.groupBy({ by: ["kind"], _count: true, where: { kind: { in: ["GROUP", "MANAGEMENT", "UNKNOWN"] } } }),
  ]);
  return (
    <div className="space-y-4">
      <AutoRefresh ms={8000} />
      <div>
        <h1 className="text-lg font-semibold">Unlinked Chats</h1>
        <p className="text-sm text-zinc-400">
          DM rooms discovered from the Instagram and Discord bridges. Assign each to a contact; assign an IG room and a Discord room
          to the same person to merge them into one timeline and one strategy. Nothing is ever auto-replied in an unlinked chat.
        </p>
      </div>
      {rooms.length === 0 && (
        <div className="card text-sm text-zinc-500">
          No unlinked DMs. If you just logged in to a bridge, give it a minute to sync; new DMs also appear here as people message you.
        </div>
      )}
      {rooms.map((r) => (
        <div key={r.id} className="card space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {r.platform && <PlatformBadge platform={r.platform} account={r.accountName} />}
              <span className="font-semibold">{r.displayName || r.remoteUserId}</span>
              <span className="text-xs text-zinc-500">
                {r._count.messages} msgs · {relTime(r.lastMessageAt)}
              </span>
            </div>
            <ActionButton action={setRoomIgnored.bind(null, r.id, true)} className="btn btn-ghost text-xs" success="Ignored. Moved to the hidden list below.">
              Ignore
            </ActionButton>
          </div>
          {r.lastPreview && <p className="truncate text-sm text-zinc-400">“{r.lastPreview}”</p>}
          <ActionForm action={linkRoom.bind(null, r.id)} success="Linked" className="flex flex-wrap gap-2">
            <select name="contactId" className="input w-auto min-w-40" defaultValue="">
              <option value="">New contact →</option>
              {contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  Link to {c.name}
                </option>
              ))}
            </select>
            <input name="newName" className="input flex-1" defaultValue={r.displayName} placeholder="Name for a new contact" />
            <SubmitButton pendingText="Linking…" doneText={null}>Link</SubmitButton>
          </ActionForm>
        </div>
      ))}
      {ignored.length > 0 && (
        <details className="card">
          <summary className="cursor-pointer text-sm text-zinc-400">Ignored ({ignored.length})</summary>
          <div className="mt-2 space-y-1">
            {ignored.map((r) => (
              <div key={r.id} className="flex items-center justify-between text-sm">
                <span>
                  {r.platform && <PlatformBadge platform={r.platform} account={r.accountName} />} {r.displayName}
                </span>
                <ActionButton action={setRoomIgnored.bind(null, r.id, false)} className="btn text-xs" success="Restored to Unlinked">
                  Restore
                </ActionButton>
              </div>
            ))}
          </div>
        </details>
      )}
      {other.length > 0 && (
        <p className="text-xs text-zinc-600">
          Also seen (not shown, v1 handles 1:1 DMs only): {other.map((o) => `${o._count} ${o.kind.toLowerCase()}`).join(", ")} room(s).
        </p>
      )}
    </div>
  );
}
