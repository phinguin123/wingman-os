import { getSettings } from "@/lib/settings";
import { prisma } from "@/lib/db";
import { saveSettings } from "@/app/actions";
import { ActionForm, SubmitButton, UnsavedHint } from "@/components/feedback";

function Num({ name, label, value, step = 1, hint }: { name: string; label: string; value: number; step?: number; hint?: string }) {
  return (
    <div>
      <label className="label">{label}</label>
      <input name={name} type="number" step={step} defaultValue={value} className="input" />
      {hint && <p className="mt-1 text-[11px] text-zinc-500">{hint}</p>}
    </div>
  );
}

function Toggle({ name, label, checked, hint }: { name: string; label: string; checked: boolean; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-zinc-800 p-3 hover:border-zinc-700">
      <input type="checkbox" name={name} defaultChecked={checked} className="mt-0.5 h-4 w-4 accent-violet-500" />
      <span>
        <span className="text-sm font-medium">{label}</span>
        {hint && <span className="block text-xs text-zinc-500">{hint}</span>}
      </span>
    </label>
  );
}

export default async function SettingsPage() {
  const [s, worker] = await Promise.all([getSettings(), prisma.workerState.findUnique({ where: { id: 1 } })]);
  const igAccounts = (Array.isArray(worker?.bridgeAccounts) ? worker.bridgeAccounts : []) as { id: string; name: string; rooms: number }[];
  const telegram = !!process.env.TELEGRAM_BOT_TOKEN && !!process.env.TELEGRAM_ADMIN_CHAT_ID;
  return (
    <ActionForm action={saveSettings} success="Settings saved" className="space-y-6" warnUnsaved>
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Settings</h1>
        <div className="flex items-center gap-3">
          <UnsavedHint />
          <SubmitButton>Save</SubmitButton>
        </div>
      </div>

      <section className="card space-y-3">
        <h2 className="font-semibold">Platforms</h2>
        <p className="text-xs text-zinc-500">The global kill switch is in the top bar. These are per-platform auto-reply switches (logging always continues).</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <Toggle name="instagramAutoReply" label="Instagram auto-reply" checked={s.instagramAutoReply} />
          <Toggle name="discordAutoReply" label="Discord auto-reply" checked={s.discordAutoReply} />
        </div>
        <div className="rounded-lg border border-zinc-800 p-3">
          <div className="text-sm font-medium">Connected Instagram accounts</div>
          {igAccounts.length === 0 ? (
            <p className="text-xs text-zinc-500">None found yet (the list refreshes every minute).</p>
          ) : (
            <ul className="mt-1 space-y-0.5 text-sm">
              {igAccounts.map((a) => (
                <li key={a.id}>
                  <span className="text-pink-300">@{a.name || a.id}</span>{" "}
                  <span className="text-xs text-zinc-500">· {a.rooms} DM{a.rooms === 1 ? "" : "s"}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1 text-[11px] text-zinc-500">
            To add another account, send <code>login</code> to the Instagram bridge bot in Element again. Each chat is tagged with the
            account it belongs to (IG @name), and replies always go out from that account.
          </p>
        </div>
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Human takeover & pacing</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <Num name="takeoverCooldownMin" label="Takeover cooldown (min)" value={s.takeoverCooldownMin} hint="0 = no pause: your own reply just cancels whatever Wingman had queued. Above 0, that contact is paused this long after you reply." />
          <Num name="debounceMinSec" label="Debounce min (s)" value={s.debounceMinSec} hint="Wait for them to finish sending bubbles." />
          <Num name="debounceMaxSec" label="Debounce max (s)" value={s.debounceMaxSec} />
          <Num name="replyDelayMinSec" label="Full-Auto shortest delay (s)" value={s.replyDelayMinSec} hint="Each reply picks its own delay from the chat's tempo (instant-ish to an hour). These are the hard limits." />
          <Num name="replyDelayMaxSec" label="Full-Auto longest delay (s)" value={s.replyDelayMaxSec} />
          <Num name="semiAutoCountdownSec" label="Semi-Auto countdown (s)" value={s.semiAutoCountdownSec} />
        </div>
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Quiet hours (KST)</h2>
        <Toggle name="quietHoursEnabled" label="Enable quiet hours" checked={s.quietHoursEnabled} />
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className="label">Start</label>
            <input name="quietStart" type="time" defaultValue={s.quietStart} className="input" />
          </div>
          <div>
            <label className="label">End</label>
            <input name="quietEnd" type="time" defaultValue={s.quietEnd} className="input" />
          </div>
          <div>
            <label className="label">Behavior</label>
            <select name="quietMode" defaultValue={s.quietMode} className="input">
              <option value="delay">Delay: send after you&apos;d wake up (+5–40 min)</option>
              <option value="pause">Pause: suggestions only, nothing auto-sends</option>
            </select>
          </div>
        </div>
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Spend & models</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <Num name="monthlyCapUsd" label="Monthly hard cap (USD)" value={s.monthlyCapUsd} step={0.5} hint="Hitting it switches everything to Read-Only. 0 = no cap." />
          <Num name="usdKrwRate" label="USD → KRW rate" value={s.usdKrwRate} step={0.1} />
          <Num name="nightlyHourKst" label="Nightly sync hour (KST, 0–23)" value={s.nightlyHourKst} />
          <div>
            <label className="label">Live reply effort (Sonnet 5.5)</label>
            <select name="replyEffort" defaultValue={s.replyEffort} className="input">
              <option value="low">low (fast, cheapest)</option>
              <option value="medium">medium</option>
            </select>
          </div>
          <div>
            <label className="label">Strategy effort (Opus 5.5)</label>
            <select name="strategyEffort" defaultValue={s.strategyEffort} className="input">
              <option value="low">low</option>
              <option value="medium">medium</option>
              <option value="high">high</option>
            </select>
          </div>
          <Num name="historyMessagesForReply" label="Messages of history per reply" value={s.historyMessagesForReply} />
          <Num name="strategyCharBudget" label="Strategy chunk size (chars)" value={s.strategyCharBudget} step={1000} hint="Big histories are folded in chunk by chunk, never truncated." />
        </div>
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Telegram companion</h2>
        <p className="text-xs text-zinc-500">
          {telegram
            ? "Connected via TELEGRAM_BOT_TOKEN / TELEGRAM_ADMIN_CHAT_ID. Commands: /pause /resume /status /read <name>."
            : "Not configured. Set TELEGRAM_BOT_TOKEN and TELEGRAM_ADMIN_CHAT_ID in .env and restart wingman-worker."}
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          <Toggle name="telegramCopilotAlerts" label="Send Copilot suggestions to Telegram" checked={s.telegramCopilotAlerts} hint="Semi-Auto cards and needs-you escalations are always sent." />
          <Toggle name="telegramTakeoverAlerts" label="Notify on manual takeover" checked={s.telegramTakeoverAlerts} />
        </div>
      </section>

      <div className="flex items-center gap-3">
        <SubmitButton>Save settings</SubmitButton>
        <UnsavedHint />
      </div>
    </ActionForm>
  );
}
