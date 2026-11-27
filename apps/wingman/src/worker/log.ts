type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MIN = ORDER[(process.env.LOG_LEVEL as Level) || "info"] ?? 20;

function emit(level: Level, msg: string, extra?: Record<string, unknown>) {
  if (ORDER[level] < MIN) return;
  const line = { t: new Date().toISOString(), level, msg, ...(extra ?? {}) };
  (level === "error" || level === "warn" ? console.error : console.log)(JSON.stringify(line));
}

export const log = {
  debug: (m: string, e?: Record<string, unknown>) => emit("debug", m, e),
  info: (m: string, e?: Record<string, unknown>) => emit("info", m, e),
  warn: (m: string, e?: Record<string, unknown>) => emit("warn", m, e),
  error: (m: string, e?: Record<string, unknown>) => emit("error", m, e),
};

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
