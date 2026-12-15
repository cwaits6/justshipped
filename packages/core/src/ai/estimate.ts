// SPDX-License-Identifier: Apache-2.0
import type { Stage, TokenBudget } from "./budget";
import { estimateCost } from "./cost";

/**
 * A token is counted as about 4 bytes of UTF-8 text. No tokenizer and no network: the real
 * count depends on the model and is usually within a quarter of this for English prose.
 */
export const BYTES_PER_TOKEN = 4;
/** The low end of the range: every call made once, its reply a tenth the size of its prompt. */
export const LOW_OUTPUT_RATIO = 0.1;
/** The high end: a reply half the size of its prompt, every time the prompt is sent. */
export const HIGH_OUTPUT_RATIO = 0.5;
/**
 * The high end sends each write call again for every rewrite round the checker may ask for
 * (`MAX_REWRITES` and the translations' own limit, both 2), and each of those three twice:
 * one retry when a reply fails its schema.
 */
export const HIGH_WRITE_SENDS = 6;
/** The high end sends every other call twice: one retry when a reply fails its schema. */
export const HIGH_OTHER_SENDS = 2;

const STAGES: readonly Stage[] = ["classify", "group", "write", "rewrite", "art", "claims", "docs"];

/** Input tokens of `text` by the local approximation. */
export function approxTokens(text: string): number {
  return Math.ceil(new TextEncoder().encode(text).length / BYTES_PER_TOKEN);
}

export interface EstimatedCall {
  stage: Stage;
  /** The model id the call would name; empty when the plugin picks its own. */
  model: string;
  inputTokens: number;
}

/** Collects the calls a run would make, from the prompts it built for them. */
export class EstimateRecorder {
  readonly #calls: EstimatedCall[] = [];

  record(stage: Stage, model: string, system: string, prompt: string): void {
    this.#calls.push({ stage, model, inputTokens: approxTokens(system) + approxTokens(prompt) });
  }

  calls(): readonly EstimatedCall[] {
    return this.#calls;
  }
}

/** What the rest of a run would send to the model. An estimate: nothing here was measured. */
export interface WriteEstimate {
  /** Per stage: the first call of each piece, counted once. Rewrites are in the cost's high end only. */
  byStage: Record<Stage, { calls: number; inputTokens: number }>;
  calls: number;
  inputTokens: number;
  /** In USD. `null` when a model that would be called has no known price: none is invented. */
  cost: { low: number; high: number } | null;
  /** The provider's models that would be called and have no known price; "" is the plugin's own choice. */
  unpriced: string[];
  /** Whether `model.max_tokens` would be reached on the way: the stages after that run by rules. */
  capReached: boolean;
}

export function estimateOf(
  recorder: EstimateRecorder,
  provider: string,
  budget?: TokenBudget,
): WriteEstimate {
  const byStage = Object.fromEntries(
    STAGES.map((stage) => [stage, { calls: 0, inputTokens: 0 }]),
  ) as WriteEstimate["byStage"];
  const unpriced = new Set<string>();
  let low = 0;
  let high = 0;
  let inputTokens = 0;
  for (const call of recorder.calls()) {
    byStage[call.stage].calls++;
    byStage[call.stage].inputTokens += call.inputTokens;
    inputTokens += call.inputTokens;
    const sends = call.stage === "write" ? HIGH_WRITE_SENDS : HIGH_OTHER_SENDS;
    const once = estimateCost(provider, call.model, {
      input: call.inputTokens,
      output: call.inputTokens * LOW_OUTPUT_RATIO,
    });
    const most = estimateCost(provider, call.model, {
      input: call.inputTokens * sends,
      output: call.inputTokens * sends * HIGH_OUTPUT_RATIO,
    });
    if (once === null || most === null) {
      unpriced.add(call.model);
      continue;
    }
    low += once;
    high += most;
  }
  const remaining = budget?.remaining() ?? null;
  // The budget counts replies too, so the low end's reply is part of what would be used.
  const lowTokens = inputTokens * (1 + LOW_OUTPUT_RATIO);
  return {
    byStage,
    calls: recorder.calls().length,
    inputTokens,
    cost: unpriced.size > 0 ? null : { low, high },
    unpriced: [...unpriced].sort(),
    capReached: remaining !== null && recorder.calls().length > 0 && lowTokens >= remaining,
  };
}
