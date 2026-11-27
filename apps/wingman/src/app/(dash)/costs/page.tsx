import { prisma } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import { fmtKrw, fmtUsd, spendSummary } from "@/lib/spend";
import { formatKst, startOfKstMonth } from "@/lib/time";

export default async function CostsPage() {
  const [settings, spend, logs, byPurpose] = await Promise.all([
    getSettings(),
    spendSummary(),
    prisma.usageLog.findMany({ orderBy: { createdAt: "desc" }, take: 100, include: { contact: { select: { name: true } } } }),
    prisma.usageLog.groupBy({
      by: ["purpose", "model"],
      where: { createdAt: { gte: startOfKstMonth() } },
      _sum: { costUsd: true, inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheCreationTokens: true },
      _count: true,
    }),
  ]);
  const totalIn = byPurpose.reduce((a, r) => a + (r._sum.inputTokens ?? 0) + (r._sum.cacheReadTokens ?? 0) + (r._sum.cacheCreationTokens ?? 0), 0);
  const cached = byPurpose.reduce((a, r) => a + (r._sum.cacheReadTokens ?? 0), 0);
  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold">Costs</h1>
      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="Today" usd={spend.todayUsd} krw={spend.todayKrw} />
        <Stat label="This month" usd={spend.monthUsd} krw={spend.monthKrw} />
        <div className="card">
          <div className="label">Monthly cap</div>
          <div className="text-lg font-semibold">{fmtUsd(spend.capUsd)}</div>
          <div className="mt-2 h-1.5 overflow-hidden rounded bg-zinc-800">
            <div className={`h-full ${spend.capPct >= 0.8 ? "bg-amber-400" : "bg-violet-500"}`} style={{ width: `${Math.min(100, spend.capPct * 100)}%` }} />
          </div>
        </div>
        <div className="card">
          <div className="label">Prompt-cache hit (month)</div>
          <div className="text-lg font-semibold">{totalIn ? Math.round((cached / totalIn) * 100) : 0}%</div>
          <div className="text-xs text-zinc-500">of input tokens served from cache</div>
        </div>
      </div>

      <div className="card overflow-x-auto">
        <div className="label mb-2">This month by purpose</div>
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-zinc-500">
            <tr>
              <th className="py-1">Purpose</th><th>Model</th><th>Calls</th><th>Input</th><th>Cache write</th><th>Cache read</th><th>Output</th><th className="text-right">Cost</th>
            </tr>
          </thead>
          <tbody>
            {byPurpose.map((r) => (
              <tr key={`${r.purpose}-${r.model}`} className="border-t border-zinc-800">
                <td className="py-1">{r.purpose}</td>
                <td className="text-zinc-400">{r.model}</td>
                <td>{r._count}</td>
                <td>{(r._sum.inputTokens ?? 0).toLocaleString()}</td>
                <td>{(r._sum.cacheCreationTokens ?? 0).toLocaleString()}</td>
                <td>{(r._sum.cacheReadTokens ?? 0).toLocaleString()}</td>
                <td>{(r._sum.outputTokens ?? 0).toLocaleString()}</td>
                <td className="text-right">
                  {fmtUsd(r._sum.costUsd ?? 0)} <span className="text-xs text-zinc-500">{fmtKrw((r._sum.costUsd ?? 0) * settings.usdKrwRate)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card overflow-x-auto">
        <div className="label mb-2">Last 100 calls</div>
        <table className="w-full text-xs">
          <thead className="text-left text-zinc-500">
            <tr>
              <th className="py-1">When (KST)</th><th>Purpose</th><th>Contact</th><th>Model</th><th>in</th><th>c.write</th><th>c.read</th><th>out</th><th className="text-right">USD</th>
            </tr>
          </thead>
          <tbody>
            {logs.map((l) => (
              <tr key={l.id} className="border-t border-zinc-800">
                <td className="py-1 whitespace-nowrap">{formatKst(l.createdAt)}</td>
                <td>{l.purpose}</td>
                <td>{l.contact?.name ?? ""}</td>
                <td className="text-zinc-400">{l.model}</td>
                <td>{l.inputTokens}</td>
                <td>{l.cacheCreationTokens}</td>
                <td>{l.cacheReadTokens}</td>
                <td>{l.outputTokens}</td>
                <td className="text-right">{l.costUsd.toFixed(4)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Stat({ label, usd, krw }: { label: string; usd: number; krw: number }) {
  return (
    <div className="card">
      <div className="label">{label}</div>
      <div className="text-lg font-semibold">{fmtUsd(usd)}</div>
      <div className="text-xs text-zinc-500">{fmtKrw(krw)}</div>
    </div>
  );
}
