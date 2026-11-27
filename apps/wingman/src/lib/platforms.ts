import type { Platform } from "@prisma/client";

/**
 * Connector registry. Instagram + Discord are live through mautrix bridges
 * (Matrix ghosts with a localpart prefix). KakaoTalk is import-only in v1 but
 * shares every downstream path (timeline, memory, strategy). A future live
 * KakaoTalk bridge only needs `live: true` + its ghost prefix / bot localpart.
 */
export interface ConnectorSpec {
  platform: Platform;
  label: string;
  short: string;
  live: boolean;
  ghostPrefix?: string; // Matrix ghost localpart prefix, e.g. "instagram_"
  botLocalpart?: string; // bridge bot localpart
  color: string; // tailwind classes for badges
}

export const CONNECTORS: Record<Platform, ConnectorSpec> = {
  instagram: {
    platform: "instagram",
    label: "Instagram",
    short: "IG",
    live: true,
    ghostPrefix: "instagram_",
    botLocalpart: "instagrambot",
    color: "bg-pink-500/15 text-pink-300 ring-pink-500/30",
  },
  discord: {
    platform: "discord",
    label: "Discord",
    short: "DC",
    live: true,
    ghostPrefix: "discord_",
    botLocalpart: "discordbot",
    color: "bg-indigo-500/15 text-indigo-300 ring-indigo-500/30",
  },
  kakaotalk: {
    platform: "kakaotalk",
    label: "KakaoTalk",
    short: "KT",
    live: false,
    color: "bg-yellow-500/15 text-yellow-200 ring-yellow-500/30",
  },
};

export function localpart(mxid: string): string {
  return mxid.replace(/^@/, "").split(":")[0];
}

export function platformForGhost(mxid: string): Platform | null {
  const lp = localpart(mxid);
  for (const c of Object.values(CONNECTORS)) {
    if (c.ghostPrefix && lp.startsWith(c.ghostPrefix)) return c.platform;
  }
  return null;
}

export function isBridgeBot(mxid: string): Platform | null {
  const lp = localpart(mxid);
  for (const c of Object.values(CONNECTORS)) if (c.botLocalpart && lp === c.botLocalpart) return c.platform;
  return null;
}
