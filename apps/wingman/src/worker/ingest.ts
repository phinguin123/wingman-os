import { Prisma, type Direction, type MatrixRoom, type MessageOrigin, type Platform, type RoomKind } from "@prisma/client";
import { prisma } from "@/lib/db";
import { isBridgeBot, platformForGhost } from "@/lib/platforms";
import type { AccountSync } from "./accounts";
import { log, errMsg } from "./log";
import { WINGMAN_MARKER, type MatrixClient, type MatrixEvent } from "./matrix";

/** Events older than this never trigger replies or takeover (bridge backfill, restarts). */
const LIVE_WINDOW_MS = 3 * 60 * 1000;

export interface IngestHooks {
  onInbound(contactId: string, roomId: string, platform: Platform, eventId: string): Promise<void>;
  onManualOutbound(contactId: string, roomId: string, platform: Platform): Promise<void>;
  onNewUnlinkedRoom(room: MatrixRoom): Promise<void>;
}

const ORIGIN_BY_MARKER: Record<string, MessageOrigin> = {
  auto: "WINGMAN_AUTO",
  approved: "WINGMAN_APPROVED",
  dashboard: "WINGMAN_DASHBOARD",
};

function detectKind(ev: MatrixEvent): string {
  if (ev.type === "m.sticker") return "sticker";
  const c = ev.content as { msgtype?: string; body?: string };
  switch (c.msgtype) {
    case "m.image":
      return "image";
    case "m.video":
      return "video";
    case "m.audio":
      return "audio";
    case "m.file":
      return "file";
  }
  const body = c.body ?? "";
  if (/replied to your story|reacted to your story|스토리에 답장|스토리에 반응|instagram\.com\/stories\//i.test(body))
    return "story_reply";
  if (/instagram\.com\/(reel|reels)\//i.test(body)) return "reel_share";
  if (/instagram\.com\/p\//i.test(body)) return "post_share";
  if (/^https?:\/\/\S+$/.test(body.trim())) return "link";
  return "text";
}

function bodyOf(ev: MatrixEvent, kind: string): string {
  const c = ev.content as { body?: string; filename?: string };
  const body = (c.body ?? "").trim();
  if (["image", "video", "audio", "file", "sticker"].includes(kind)) {
    // media events put the filename in `body`; keep a caption only if a separate filename exists
    if (c.filename && body && body !== c.filename) return body;
    return "";
  }
  return body;
}

export class Ingestor {
  /** Room rows are cached briefly: the dashboard links / unlinks / ignores rooms in the DB, so a
   *  stale copy would keep filing a newly linked chat's messages under "no contact". */
  private cache = new Map<string, { room: MatrixRoom; at: number }>();
  private static readonly CACHE_MS = 5_000;
  private dirty = new Set<string>();

  constructor(
    private mx: MatrixClient,
    private me: string,
    private hooks: IngestHooks,
    private accounts?: AccountSync,
  ) {}

  async classify(roomId: string): Promise<{
    kind: RoomKind;
    platform: Platform | null;
    remoteUserId: string | null;
    displayName: string;
  }> {
    const { joined } = await this.mx.joinedMembers(roomId);
    const ids = Object.keys(joined).filter((id) => id !== this.me);
    const ghosts = ids.filter((id) => platformForGhost(id));
    const bots = ids.filter((id) => isBridgeBot(id));
    const others = ids.filter((id) => !platformForGhost(id) && !isBridgeBot(id));
    if (ghosts.length === 0 && bots.length >= 1 && others.length === 0) {
      return { kind: "MANAGEMENT", platform: isBridgeBot(bots[0]), remoteUserId: null, displayName: "bridge bot" };
    }
    if (ghosts.length === 1 && others.length === 0) {
      const ghost = ghosts[0];
      const name = joined[ghost]?.display_name || (await this.mx.roomName(roomId)) || ghost;
      return { kind: "DM", platform: platformForGhost(ghost), remoteUserId: ghost, displayName: name };
    }
    if (ghosts.length > 1) {
      const name = (await this.mx.roomName(roomId)) || `Group (${ghosts.length})`;
      return { kind: "GROUP", platform: platformForGhost(ghosts[0]), remoteUserId: null, displayName: name };
    }
    return { kind: "UNKNOWN", platform: null, remoteUserId: null, displayName: (await this.mx.roomName(roomId)) || "" };
  }

  async ensureRoom(roomId: string): Promise<MatrixRoom> {
    const cached = this.cache.get(roomId);
    if (cached && !this.dirty.has(roomId) && Date.now() - cached.at < Ingestor.CACHE_MS) return cached.room;
    let room = await prisma.matrixRoom.findUnique({ where: { id: roomId } });
    const needsClassify = !room || room.kind === "UNKNOWN" || (this.dirty.has(roomId) && !room.contactId);
    if (needsClassify) {
      try {
        const c = await this.classify(roomId);
        room = await prisma.matrixRoom.upsert({
          where: { id: roomId },
          create: { id: roomId, ...c },
          update: { kind: c.kind, platform: c.platform, remoteUserId: c.remoteUserId, displayName: c.displayName || undefined },
        });
      } catch (e) {
        log.warn("classify failed", { roomId, e: errMsg(e) });
        room = room ?? (await prisma.matrixRoom.upsert({ where: { id: roomId }, create: { id: roomId }, update: {} }));
      }
    }
    if (room && room.platform === "instagram" && !room.accountId && this.accounts) {
      const acct = await this.accounts.forRoom(roomId);
      if (acct) room = { ...room, ...acct };
    }
    this.dirty.delete(roomId);
    this.remember(room!);
    return room!;
  }

  invalidate(roomId: string) {
    this.cache.delete(roomId);
  }

  private remember(room: MatrixRoom) {
    this.cache.set(room.id, { room, at: Date.now() });
  }

  /** Process one timeline event. `live` = came from an incremental sync (not initial / backfill). */
  async handleEvent(roomId: string, ev: MatrixEvent, live: boolean): Promise<void> {
    if (ev.type === "m.room.member" || ev.type === "m.room.name") {
      this.dirty.add(roomId);
      return;
    }
    if (ev.type === "m.room.redaction") {
      if (ev.redacts) await prisma.message.updateMany({ where: { eventId: ev.redacts }, data: { deleted: true } });
      return;
    }
    if (ev.type !== "m.room.message" && ev.type !== "m.sticker") return;
    if (ev.unsigned && "redacted_because" in ev.unsigned) return;

    const room = await this.ensureRoom(roomId);
    if (room.kind !== "DM" || room.ignored || !room.platform) return;

    const content = ev.content as {
      msgtype?: string;
      body?: string;
      "m.relates_to"?: { rel_type?: string; event_id?: string };
      "m.new_content"?: { body?: string };
    };

    // Edits: update the original message in place.
    if (content["m.relates_to"]?.rel_type === "m.replace" && content["m.relates_to"].event_id) {
      const newBody = content["m.new_content"]?.body;
      if (newBody !== undefined)
        await prisma.message.updateMany({
          where: { eventId: content["m.relates_to"].event_id },
          data: { body: newBody, edited: true },
        });
      return;
    }
    if (content.msgtype === "m.notice") return; // bridge status notices

    let direction: Direction;
    let origin: MessageOrigin;
    if (ev.sender === this.me) {
      direction = "OUT";
      const marker = content[WINGMAN_MARKER as keyof typeof content];
      origin = typeof marker === "string" ? (ORIGIN_BY_MARKER[marker] ?? "WINGMAN_AUTO") : "NATIVE_APP";
    } else if (ev.sender === room.remoteUserId || platformForGhost(ev.sender)) {
      direction = "IN";
      origin = "CONTACT";
    } else {
      return;
    }

    const kind = detectKind(ev);
    const body = bodyOf(ev, kind);
    const ts = new Date(ev.origin_server_ts);

    try {
      await prisma.message.create({
        data: {
          eventId: ev.event_id,
          roomId,
          contactId: room.contactId,
          platform: room.platform,
          direction,
          origin,
          senderName: direction === "IN" ? room.displayName : "me",
          body,
          kind,
          ts,
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return; // already stored
      throw e;
    }

    const preview = body || `[${kind}]`;
    if (!room.lastMessageAt || ts > room.lastMessageAt) {
      const updated = await prisma.matrixRoom.update({
        where: { id: roomId },
        data: { lastMessageAt: ts, lastPreview: preview.slice(0, 140) },
      });
      this.remember(updated);
    }
    if (room.contactId) {
      await prisma.contact.update({
        where: { id: room.contactId },
        data: direction === "IN" ? { lastInboundAt: ts } : { lastOutboundAt: ts },
      });
    }

    if (!live || Date.now() - ts.getTime() > LIVE_WINDOW_MS) return;

    if (!room.contactId) {
      if (direction === "IN" && !room.notifiedNew) {
        const r = await prisma.matrixRoom.update({ where: { id: roomId }, data: { notifiedNew: true } });
        this.remember(r);
        await this.hooks.onNewUnlinkedRoom(r);
      }
      return;
    }
    if (direction === "OUT" && origin === "NATIVE_APP") {
      await this.hooks.onManualOutbound(room.contactId, roomId, room.platform);
    } else if (direction === "IN") {
      await this.hooks.onInbound(room.contactId, roomId, room.platform, ev.event_id);
    }
  }

  /** Pull older history for a freshly discovered DM, up to 30k events (never triggers replies). */
  async backfill(roomId: string, from?: string, maxPages = 300): Promise<number> {
    const room = await this.ensureRoom(roomId);
    if (room.kind !== "DM" || room.backfilled) return 0;
    let token = from;
    let n = 0;
    for (let page = 0; page < maxPages; page++) {
      const res = await this.mx.messages(roomId, token, 100);
      for (const ev of res.chunk) {
        await this.handleEvent(roomId, ev, false);
        n++;
      }
      if (!res.end || res.chunk.length === 0) break;
      token = res.end;
    }
    const r = await prisma.matrixRoom.update({ where: { id: roomId }, data: { backfilled: true } });
    this.remember(r);
    if (n) log.info("backfilled room", { roomId, events: n });
    return n;
  }
}
