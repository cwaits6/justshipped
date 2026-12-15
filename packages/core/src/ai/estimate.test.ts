// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { MAX_REWRITES } from "../write/write";
import { TokenBudget } from "./budget";
import { formatCostRange, PRICES } from "./cost";
import {
  approxTokens,
  BYTES_PER_TOKEN,
  EstimateRecorder,
  estimateOf,
  HIGH_OTHER_SENDS,
  HIGH_OUTPUT_RATIO,
  HIGH_WRITE_SENDS,
  LOW_OUTPUT_RATIO,
} from "./estimate";

const HAIKU = "claude-haiku-5-5";
const SONNET = "claude-sonnet-5-5";
const text = (tokens: number) => "a".repeat(tokens * BYTES_PER_TOKEN);

describe("approxTokens", () => {
  it("counts about four bytes of UTF-8 per token, rounded up", () => {
    expect(BYTES_PER_TOKEN).toBe(4);
    expect(approxTokens("")).toBe(0);
    expect(approxTokens("abcd")).toBe(1);
    expect(approxTokens("abcde")).toBe(2);
    // Bytes, not characters: each of these is three bytes.
    expect(approxTokens("日本語日")).toBe(3);
  });
});

describe("estimateOf", () => {
  it("counts the system text and the prompt of each call under its stage", () => {
    const recorder = new EstimateRecorder();
    recorder.record("write", SONNET, text(10), text(90));
    recorder.record("write", SONNET, text(10), text(40));
    recorder.record("claims", HAIKU, text(5), text(15));

    const estimate = estimateOf(recorder, "anthropic");
    expect(estimate.byStage.write).toEqual({ calls: 2, inputTokens: 150 });
    expect(estimate.byStage.claims).toEqual({ calls: 1, inputTokens: 20 });
    expect(estimate.byStage.docs).toEqual({ calls: 0, inputTokens: 0 });
    expect(estimate).toMatchObject({ calls: 3, inputTokens: 170, unpriced: [], capReached: false });
  });

  it("gives a range from each call's own model price: once with a short reply, to every rewrite round with a long one", () => {
    expect([LOW_OUTPUT_RATIO, HIGH_OUTPUT_RATIO, HIGH_OTHER_SENDS]).toEqual([0.1, 0.5, 2]);
    // One first call and every rewrite round the checker may ask for, each with its one retry.
    expect(HIGH_WRITE_SENDS).toBe((1 + MAX_REWRITES) * 2);
    const recorder = new EstimateRecorder();
    recorder.record("write", SONNET, "", text(1_000_000));
    recorder.record("claims", HAIKU, "", text(1_000_000));

    const sonnet = PRICES.anthropic?.[SONNET] ?? { input: 0, output: 0 };
    const haiku = PRICES.anthropic?.[HAIKU] ?? { input: 0, output: 0 };
    const { cost } = estimateOf(recorder, "anthropic");
    expect(cost?.low).toBeCloseTo(
      sonnet.input + 0.1 * sonnet.output + haiku.input + 0.1 * haiku.output,
    );
    expect(cost?.high).toBeCloseTo(
      6 * sonnet.input + 3 * sonnet.output + 2 * haiku.input + haiku.output,
    );
    expect(cost?.low).toBeLessThan(cost?.high ?? 0);
  });

  it("gives no cost, and names the model, when one that would be called has no known price", () => {
    const recorder = new EstimateRecorder();
    recorder.record("write", SONNET, "", text(100));
    recorder.record("write", "pebble-own-model", "", text(100));
    expect(estimateOf(recorder, "anthropic")).toMatchObject({
      cost: null,
      unpriced: ["pebble-own-model"],
      inputTokens: 200,
    });

    // An agent CLI picks its own model: the id is empty and nothing prices it.
    const cli = new EstimateRecorder();
    cli.record("write", "", "", text(100));
    expect(estimateOf(cli, "claude-code")).toMatchObject({ cost: null, unpriced: [""] });
  });

  it("costs nothing when no call is left", () => {
    expect(estimateOf(new EstimateRecorder(), "anthropic")).toMatchObject({
      calls: 0,
      cost: { low: 0, high: 0 },
      capReached: false,
    });
  });

  it("says when the token cap would be reached on the way, and leaves the budget alone", () => {
    const budget = new TokenBudget(1000);
    budget.record("classify", { input: 600, output: 100 });
    const recorder = new EstimateRecorder();
    recorder.record("write", SONNET, "", text(200));
    expect(estimateOf(recorder, "anthropic", budget).capReached).toBe(false);
    recorder.record("write", SONNET, "", text(100));
    expect(estimateOf(recorder, "anthropic", budget).capReached).toBe(true);
    expect(budget.totals()).toEqual({ input: 600, output: 100 });
  });

  it("counts the replies toward the token cap, as the budget does", () => {
    const budget = new TokenBudget(1000);
    budget.record("classify", { input: 690, output: 100 });
    const recorder = new EstimateRecorder();
    // 200 input tokens fit in the 210 left; with the low end's 20 of reply they do not.
    recorder.record("write", SONNET, "", text(200));
    expect(estimateOf(recorder, "anthropic", budget).capReached).toBe(true);
  });
});

describe("formatCostRange", () => {
  it("prints both ends, or one figure when they print the same", () => {
    expect(formatCostRange(0.081, 0.312)).toBe("$0.08 to $0.31");
    expect(formatCostRange(0.001, 0.02)).toBe("<$0.01 to $0.02");
    expect(formatCostRange(0.001, 0.002)).toBe("<$0.01");
    expect(formatCostRange(0, 0)).toBe("$0.00");
  });
});
