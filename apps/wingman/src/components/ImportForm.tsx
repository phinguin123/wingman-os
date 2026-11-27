"use client";

import { useActionState, useState } from "react";
import { importKakao, type ImportState } from "@/app/actions";

export function ImportForm({ contactId }: { contactId: string }) {
  const [state, action, pending] = useActionState<ImportState | undefined, FormData>(
    importKakao.bind(null, contactId),
    undefined,
  );
  const [myName, setMyName] = useState("");
  return (
    <form action={action} className="card space-y-3">
      <div>
        <div className="font-semibold">Import KakaoTalk history</div>
        <p className="text-sm text-zinc-400">
          In KakaoTalk open the chat → ☰ menu → Settings (⚙) → <b>Export chat</b> → <b>Text only</b>, then upload the .txt here.
          Messages merge into this contact&apos;s timeline (marked KT) and feed the dossier. Re-uploading the same file never
          duplicates anything. KakaoTalk is context-only: Wingman never replies there.
        </p>
      </div>
      <input name="file" type="file" accept=".txt,text/plain" className="input" required />
      <div>
        <label className="label">Your name as it appears in the export</label>
        <input name="myName" className="input" value={myName} onChange={(e) => setMyName(e.target.value)} placeholder="e.g. 민준" />
      </div>
      {state?.senders && (
        <div className="space-y-1">
          <div className="text-sm text-amber-300">{state.error}</div>
          <div className="flex flex-wrap gap-2">
            {state.senders.map((s) => (
              <button key={s.name} type="button" className="btn" onClick={() => setMyName(s.name)}>
                {s.name} <span className="text-xs text-zinc-500">({s.count})</span>
              </button>
            ))}
          </div>
          <p className="text-xs text-zinc-500">Pick your name, then press Import again (choose the file again if your browser cleared it).</p>
        </div>
      )}
      {state?.error && !state.senders && <p className="text-sm text-rose-400">{state.error}</p>}
      {state?.ok && (
        <p className="text-sm text-emerald-300">
          Imported {state.imported} messages ({state.duplicates} already present). A strategy refresh with Opus has been queued.
        </p>
      )}
      <button className="btn btn-primary" disabled={pending}>
        {pending ? "Importing…" : "Import"}
      </button>
    </form>
  );
}
