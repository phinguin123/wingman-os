"use client";

import Link from "next/link";
import { useOptimistic, useTransition } from "react";
import { setContactProfile } from "@/app/actions";
import { runAction, Spinner, useToast } from "./feedback";

export interface ProfileOption {
  id: number;
  label: string;
  isDefault: boolean;
}

/** "Texting as: [profile]" — saves on change. `value` null = follows the default profile. */
export function ProfilePicker({
  contactId,
  name,
  value,
  profiles,
  compact = false,
}: {
  contactId: string;
  name: string;
  value: number | null;
  profiles: ProfileOption[];
  compact?: boolean;
}) {
  const toast = useToast();
  const [pending, start] = useTransition();
  const [current, setCurrent] = useOptimistic(value);
  const def = profiles.find((p) => p.isDefault);

  const change = (raw: string) => {
    const next = raw === "" ? null : Number(raw);
    const label = next === null ? `${def?.label ?? "default"} (default)` : profiles.find((p) => p.id === next)?.label;
    start(async () => {
      setCurrent(next);
      await runAction(
        () => setContactProfile(contactId, next),
        toast,
        `${name}: now texting as "${label}". New replies use that style. Refresh the strategy so the playbook matches.`,
      );
    });
  };

  return (
    <label className={`inline-flex items-center gap-2 ${compact ? "text-[11px]" : "text-xs"} text-zinc-400`}>
      {!compact && <span>Texting as</span>}
      <select
        aria-label={`Profile used for ${name}`}
        value={current === null ? "" : String(current)}
        disabled={pending}
        onChange={(e) => change(e.target.value)}
        className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-100"
      >
        <option value="">{def ? `${def.label} (default)` : "Default"}</option>
        {profiles
          .filter((p) => !p.isDefault)
          .map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
      </select>
      {pending && <Spinner className="h-3 w-3" />}
      {!compact && (
        <Link href={`/profile${current ? `?id=${current}` : ""}`} className="text-violet-300 underline">
          edit
        </Link>
      )}
    </label>
  );
}
