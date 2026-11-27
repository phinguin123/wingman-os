import Anthropic from "@anthropic-ai/sdk";
import { prisma } from "../db";
import { costUsd } from "../pricing";
import { enforceSpendCap } from "../spend";

let _client: Anthropic | null = null;
export function anthropic(): Anthropic {
  if (!_client) _client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, maxRetries: 3 });
  return _client;
}

export class BudgetExceededError extends Error {
  constructor() {
    super("Monthly spend cap reached: automation is Read-Only");
  }
}
export class ClaudeOutputError extends Error {}

export type Effort = "low" | "medium" | "high";

export interface StructuredCall {
  model: string;
  purpose: "reply" | "strategy" | "nightly" | "read";
  contactId?: string | null;
  /** Ordered system blocks. Put cache_control on the stable ones. */
  system: Anthropic.Beta.BetaTextBlockParam[];
  messages: Anthropic.Beta.BetaMessageParam[];
  schema: Record<string, unknown>;
  effort: Effort;
  maxTokens: number;
}

export interface StructuredResult<T> {
  data: T;
  model: string;
  costUsd: number;
  usage: { input: number; output: number; cacheWrite: number; cacheRead: number };
}

/**
 * One Claude call with:
 *  - the spend cap enforced first,
 *  - adaptive thinking (default on for Sonnet 5.5 / Opus 5.5) at the given effort,
 *  - structured JSON output via output_config.format,
 *  - server-side refusal fallback ("default" routing),
 *  - exact usage + cost written to UsageLog.
 */
export async function callStructured<T>(call: StructuredCall): Promise<StructuredResult<T>> {
  const gate = await enforceSpendCap();
  if (!gate.allowed) throw new BudgetExceededError();

  const stream = anthropic().beta.messages.stream({
    model: call.model,
    max_tokens: call.maxTokens,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    thinking: { type: "adaptive" },
    output_config: {
      effort: call.effort,
      format: { type: "json_schema", schema: call.schema },
    },
    system: call.system,
    messages: call.messages,
  });
  const msg = await stream.finalMessage();

  const u = msg.usage;
  const usageNumbers = {
    input_tokens: u.input_tokens ?? 0,
    output_tokens: u.output_tokens ?? 0,
    cache_creation_input_tokens: u.cache_creation_input_tokens ?? 0,
    cache_read_input_tokens: u.cache_read_input_tokens ?? 0,
  };
  const cost = costUsd(msg.model, usageNumbers, call.model);
  await prisma.usageLog.create({
    data: {
      model: msg.model,
      purpose: call.purpose,
      contactId: call.contactId ?? null,
      inputTokens: usageNumbers.input_tokens,
      outputTokens: usageNumbers.output_tokens,
      cacheCreationTokens: usageNumbers.cache_creation_input_tokens,
      cacheReadTokens: usageNumbers.cache_read_input_tokens,
      costUsd: cost,
      stopReason: msg.stop_reason ?? null,
    },
  });

  if (msg.stop_reason === "refusal") {
    throw new ClaudeOutputError(`Claude declined this request (${msg.stop_details?.category ?? "unspecified"})`);
  }
  if (msg.stop_reason === "max_tokens") {
    throw new ClaudeOutputError("Claude hit max_tokens before finishing the JSON");
  }

  const text = msg.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
  let data: T;
  try {
    data = JSON.parse(text) as T;
  } catch {
    throw new ClaudeOutputError(`Could not parse structured output: ${text.slice(0, 200)}`);
  }
  return {
    data,
    model: msg.model,
    costUsd: cost,
    usage: {
      input: usageNumbers.input_tokens,
      output: usageNumbers.output_tokens,
      cacheWrite: usageNumbers.cache_creation_input_tokens,
      cacheRead: usageNumbers.cache_read_input_tokens,
    },
  };
}
