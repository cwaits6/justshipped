// SPDX-License-Identifier: Apache-2.0
import type { Usage } from "@justshipped/sdk";

export interface Price {
  /** USD per million input tokens. */
  input: number;
  /** USD per million output tokens. */
  output: number;
}

/*
 * List prices in USD per million tokens (standard tier, no batch or cache discounts), read
 * from the providers' pricing pages on 2026-12-02:
 *   anthropic: https://platform.claude.com/docs/en/about-claude/pricing
 *   openai:    https://developers.openai.com/api/docs/pricing
 *   google:    https://ai.google.dev/gemini-api/docs/pricing
 * Where a model is priced by prompt size, this is the lowest tier (claude-haiku-5-5 up to
 * 100K prompt tokens, the OpenAI models up to 272K), so a long prompt is underestimated.
 * gemini-3.8-flash is listed at this price through 2026-12-31 and doubles after that.
 * Providers without a fixed price list (openrouter, ollama, claude-code, codex) have no entries.
 */
export const PRICES: Readonly<Record<string, Readonly<Record<string, Price>>>> = {
  anthropic: {
    "claude-haiku-5-5": { input: 0.1, output: 0.5 },
    "claude-haiku-4-5": { input: 1, output: 5 },
    "claude-sonnet-5-5": { input: 2, output: 10 },
    "claude-opus-5-5": { input: 4, output: 20 },
  },
  openai: {
    "gpt-6-luna": { input: 0.1, output: 0.5 },
    "gpt-6.2-sol": { input: 2, output: 10 },
  },
  google: {
    "gemini-3.1-flash-lite": { input: 0.25, output: 1.5 },
    "gemini-3.8-flash": { input: 0.75, output: 3.75 },
  },
};

/** Estimated cost in USD, or `null` when the provider or model has no known price. */
export function estimateCost(provider: string, model: string, usage: Usage): number | null {
  const models = Object.hasOwn(PRICES, provider) ? PRICES[provider] : undefined;
  const price = models && Object.hasOwn(models, model) ? models[model] : undefined;
  if (!price) return null;
  return (usage.input * price.input + usage.output * price.output) / 1_000_000;
}

export function formatCost(cost: number | null): string {
  if (cost === null) return "unknown";
  if (cost === 0) return "$0.00";
  if (cost < 0.01) return "<$0.01";
  return `$${cost.toFixed(2)}`;
}

/** A cost range for an estimate: one figure when both ends print the same. */
export function formatCostRange(low: number, high: number): string {
  const from = formatCost(low);
  const to = formatCost(high);
  return from === to ? from : `${from} to ${to}`;
}
