import { PrismaClient, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { log, errMsg } from "./log";

/**
 * Which of my Instagram logins each chat belongs to.
 *
 * The Meta bridge can hold several Instagram logins for the same Matrix user. Every portal row in
 * its database records the login it belongs to (`portal.receiver` → `user_login.id`), and
 * `user_login.remote_name` is that account's username. We read those (read-only) and copy them
 * onto MatrixRoom so the dashboard can say "IG @phin0123" vs "IG @other_account".
 */

export interface BridgeAccount {
  platform: "instagram";
  id: string;
  name: string;
  rooms: number;
}

interface Row {
  login_id: string;
  login_name: string;
  mxid: string | null;
}

function bridgeDbUrl(): string | null {
  if (process.env.IG_BRIDGE_DATABASE_URL) return process.env.IG_BRIDGE_DATABASE_URL;
  const base = process.env.DATABASE_URL;
  if (!base) return null;
  try {
    const u = new URL(base);
    u.pathname = "/mautrix_instagram";
    u.search = "";
    return u.toString();
  } catch {
    return null;
  }
}

export class AccountSync {
  private db: PrismaClient | null;
  private warned = false;

  constructor() {
    const url = bridgeDbUrl();
    // Raw queries only: a second client pointed at the bridge's own database.
    this.db = url ? new PrismaClient({ datasourceUrl: url, log: ["error"] }) : null;
  }

  private async rows(roomId?: string): Promise<Row[]> {
    if (!this.db) return [];
    const where = roomId ? Prisma.sql`AND p.mxid = ${roomId}` : Prisma.empty;
    return this.db.$queryRaw<Row[]>`
      SELECT l.id AS login_id, l.remote_name AS login_name, p.mxid
      FROM user_login l
      LEFT JOIN portal p ON p.bridge_id = l.bridge_id AND p.receiver = l.id AND p.mxid IS NOT NULL
      WHERE true ${where}`;
  }

  /** Stamp one room right away (used when a new chat appears, before the Telegram alert). */
  async forRoom(roomId: string): Promise<{ accountId: string; accountName: string } | null> {
    try {
      const r = (await this.rows(roomId)).find((x) => x.mxid === roomId);
      if (!r) return null;
      const data = { accountId: r.login_id, accountName: r.login_name };
      await prisma.matrixRoom.updateMany({ where: { id: roomId }, data });
      return data;
    } catch (e) {
      this.warn(e);
      return null;
    }
  }

  /** Full pass: every Instagram room + the list of logins shown in Settings. */
  async sync(): Promise<void> {
    let rows: Row[];
    try {
      rows = await this.rows();
    } catch (e) {
      this.warn(e);
      return;
    }
    this.warned = false;

    const byRoom = new Map<string, Row>();
    const logins = new Map<string, string>();
    for (const r of rows) {
      logins.set(r.login_id, r.login_name);
      if (r.mxid) byRoom.set(r.mxid, r);
    }

    const rooms = await prisma.matrixRoom.findMany({
      where: { id: { in: [...byRoom.keys()] } },
      select: { id: true, accountId: true, accountName: true },
    });
    for (const room of rooms) {
      const r = byRoom.get(room.id)!;
      if (room.accountId === r.login_id && room.accountName === r.login_name) continue;
      await prisma.matrixRoom.update({
        where: { id: room.id },
        data: { accountId: r.login_id, accountName: r.login_name },
      });
    }

    const counts = await prisma.matrixRoom.groupBy({
      by: ["accountId"],
      where: { platform: "instagram", kind: "DM", accountId: { not: null } },
      _count: { _all: true },
    });
    const accounts: BridgeAccount[] = [...logins].map(([id, name]) => ({
      platform: "instagram",
      id,
      name,
      rooms: counts.find((c) => c.accountId === id)?._count._all ?? 0,
    }));
    await prisma.workerState.update({
      where: { id: 1 },
      data: { bridgeAccounts: accounts as unknown as Prisma.InputJsonValue },
    });
  }

  private warn(e: unknown) {
    if (this.warned) return;
    this.warned = true;
    log.warn("could not read Instagram logins from the bridge database", { e: errMsg(e) });
  }
}
