// USD per 1M tokens. Cache writes use the 5-minute TTL rate (1.25x input).
// Fallback models are listed so a server-side refusal fallback is still priced.
type Price = { input: number; output: number; cacheRead: number; cacheWrite: number };

export const MODELS = {
  reply: "claude-sonnet-5-5",
  strategy: "claude-opus-5-5",
} as const;

const PRICES: Record<string, Price> = {
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
};

export function priceFor(model: string, requested?: string): Price {
  if (PRICES[model]) return PRICES[model];
  const prefix = Object.keys(PRICES)
    .sort((a, b) => b.length - a.length)
    .find((k) => model.startsWith(k));
  if (prefix) return PRICES[prefix];
  return PRICES[requested ?? MODELS.strategy] ?? PRICES[MODELS.strategy];
}

export interface UsageNumbers {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export function costUsd(model: string, u: UsageNumbers, requested?: string): number {
  const p = priceFor(model, requested);
  return (
    (u.input_tokens * p.input +
      u.output_tokens * p.output +
      (u.cache_creation_input_tokens ?? 0) * p.cacheWrite +
      (u.cache_read_input_tokens ?? 0) * p.cacheRead) /
    1_000_000
  );
}
