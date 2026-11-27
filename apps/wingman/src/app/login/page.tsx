"use client";

import { useActionState } from "react";
import { login } from "../actions";

export default function LoginPage() {
  const [state, action, pending] = useActionState(login, undefined);
  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <form action={action} className="card w-full max-w-xs space-y-4">
        <div className="text-center">
          <div className="text-lg font-semibold">Wingman OS</div>
          <div className="text-xs text-zinc-500">Enter your dashboard PIN</div>
        </div>
        <input
          name="pin"
          type="password"
          inputMode="numeric"
          autoComplete="current-password"
          autoFocus
          className="input text-center text-lg tracking-[0.4em]"
          placeholder="••••••"
        />
        {state?.error && <p className="text-center text-sm text-rose-400">{state.error}</p>}
        <button className="btn btn-primary w-full" disabled={pending}>
          {pending ? "Checking…" : "Unlock"}
        </button>
      </form>
    </main>
  );
}
