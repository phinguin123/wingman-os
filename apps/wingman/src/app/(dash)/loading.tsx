/** Shown instantly while a dashboard page loads, so clicks on the nav never look dead. */
export default function Loading() {
  return (
    <div className="flex items-center gap-3 py-10 text-sm text-zinc-400" role="status">
      <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-violet-400 border-r-transparent" />
      Loading…
    </div>
  );
}
