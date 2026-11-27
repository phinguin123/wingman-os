import { randomUUID } from "node:crypto";
import { log } from "./log";

/**
 * Minimal Matrix Client-Server API client (fetch only, no SDK, no E2EE).
 * The bridges run with encryption disabled, so every portal room is plaintext.
 */

export interface MatrixEvent {
  event_id: string;
  type: string;
  sender: string;
  origin_server_ts: number;
  state_key?: string;
  content: Record<string, unknown>;
  unsigned?: Record<string, unknown>;
  redacts?: string;
}

export interface JoinedRoom {
  timeline?: { events?: MatrixEvent[]; limited?: boolean; prev_batch?: string };
  state?: { events?: MatrixEvent[] };
}

export interface SyncResponse {
  next_batch: string;
  rooms?: {
    join?: Record<string, JoinedRoom>;
    invite?: Record<string, { invite_state?: { events?: MatrixEvent[] } }>;
    leave?: Record<string, unknown>;
  };
}

export class MatrixError extends Error {
  constructor(
    public status: number,
    public errcode: string | undefined,
    message: string,
  ) {
    super(message);
  }
}

/** Marker put on every event Wingman sends, so sync can tell it apart from my manual messages. */
export const WINGMAN_MARKER = "com.wingman.origin";

export class MatrixClient {
  constructor(
    public baseUrl: string,
    public accessToken: string | null = null,
    public userId: string | null = null,
  ) {}

  private async req<T>(
    method: string,
    path: string,
    body?: unknown,
    opts: { query?: Record<string, string>; timeoutMs?: number; auth?: boolean } = {},
  ): Promise<T> {
    const url = new URL(this.baseUrl.replace(/\/$/, "") + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 30000);
    try {
      const res = await fetch(url, {
        method,
        headers: {
          "content-type": "application/json",
          ...(opts.auth !== false && this.accessToken ? { authorization: `Bearer ${this.accessToken}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
      const text = await res.text();
      const json = text ? JSON.parse(text) : {};
      if (!res.ok) {
        if (res.status === 429) {
          const wait = Number(json.retry_after_ms ?? 2000);
          log.warn("matrix rate limited", { path, wait });
          await new Promise((r) => setTimeout(r, wait));
          return this.req<T>(method, path, body, opts);
        }
        throw new MatrixError(res.status, json.errcode, `${method} ${path}: ${res.status} ${json.errcode ?? ""} ${json.error ?? ""}`);
      }
      return json as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async login(user: string, password: string, deviceId?: string | null) {
    const res = await this.req<{ access_token: string; user_id: string; device_id: string }>(
      "POST",
      "/_matrix/client/v3/login",
      {
        type: "m.login.password",
        identifier: { type: "m.id.user", user },
        password,
        device_id: deviceId ?? undefined,
        initial_device_display_name: "Wingman Worker",
      },
      { auth: false },
    );
    this.accessToken = res.access_token;
    this.userId = res.user_id;
    return res;
  }

  whoami() {
    return this.req<{ user_id: string; device_id?: string }>("GET", "/_matrix/client/v3/account/whoami");
  }

  sync(since: string | null, timeoutMs = 30000) {
    const filter = {
      presence: { types: [] },
      account_data: { types: [] },
      room: {
        account_data: { types: [] },
        ephemeral: { types: [] },
        state: { types: ["m.room.member", "m.room.name", "m.bridge", "uk.half-shot.bridge"], lazy_load_members: false },
        timeline: {
          limit: 50,
          types: ["m.room.message", "m.room.member", "m.room.name", "m.room.redaction", "m.sticker"],
        },
      },
    };
    const query: Record<string, string> = { timeout: String(since ? timeoutMs : 0), filter: JSON.stringify(filter) };
    if (since) query.since = since;
    return this.req<SyncResponse>("GET", "/_matrix/client/v3/sync", undefined, {
      query,
      timeoutMs: timeoutMs + 30000,
    });
  }

  joinRoom(roomId: string) {
    return this.req<{ room_id: string }>("POST", `/_matrix/client/v3/join/${encodeURIComponent(roomId)}`, {});
  }

  joinedMembers(roomId: string) {
    return this.req<{ joined: Record<string, { display_name?: string; avatar_url?: string }> }>(
      "GET",
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/joined_members`,
    );
  }

  async roomName(roomId: string): Promise<string | null> {
    try {
      const r = await this.req<{ name?: string }>(
        "GET",
        `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.name/`,
      );
      return r.name ?? null;
    } catch {
      return null;
    }
  }

  messages(roomId: string, from: string | undefined, limit = 100) {
    const query: Record<string, string> = {
      dir: "b",
      limit: String(limit),
      filter: JSON.stringify({ types: ["m.room.message", "m.sticker"] }),
    };
    if (from) query.from = from;
    return this.req<{ chunk: MatrixEvent[]; end?: string; start: string }>(
      "GET",
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages`,
      undefined,
      { query },
    );
  }

  async sendText(roomId: string, body: string, origin: string): Promise<string> {
    const txn = randomUUID();
    const res = await this.req<{ event_id: string }>(
      "PUT",
      `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txn}`,
      { msgtype: "m.text", body, [WINGMAN_MARKER]: origin },
    );
    return res.event_id;
  }

  async typing(roomId: string, typing: boolean, timeoutMs = 5000) {
    if (!this.userId) return;
    try {
      await this.req(
        "PUT",
        `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/typing/${encodeURIComponent(this.userId)}`,
        typing ? { typing: true, timeout: timeoutMs } : { typing: false },
      );
    } catch (e) {
      log.debug("typing failed", { roomId, e: String(e) });
    }
  }

  async readReceipt(roomId: string, eventId: string) {
    try {
      await this.req(
        "POST",
        `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/receipt/m.read/${encodeURIComponent(eventId)}`,
        {},
      );
    } catch (e) {
      log.debug("receipt failed", { roomId, e: String(e) });
    }
  }
}
