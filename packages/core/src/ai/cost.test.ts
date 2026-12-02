// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { estimateCost, formatCost, PRICES } from "./cost";

describe("estimateCost", () => {
  it("prices input and output per million tokens", () => {
    const price = PRICES.anthropic?.["claude-sonnet-5-5"];
    expect(price).toBeDefined();
    const cost = estimateCost("anthropic", "claude-sonnet-5-5", {
      input: 1_000_000,
      output: 500_000,
    });
    expect(cost).toBeCloseTo((price?.input ?? 0) + (price?.output ?? 0) / 2, 10);
  });

  it("is null for an unknown model or provider", () => {
    const usage = { input: 10, output: 10 };
    expect(estimateCost("anthropic", "pebble-small", usage)).toBeNull();
    expect(estimateCost("ollama", "claude-sonnet-5-5", usage)).toBeNull();
    expect(estimateCost("anthropic", "toString", usage)).toBeNull();
    expect(estimateCost("constructor", "x", usage)).toBeNull();
  });
});

describe("formatCost", () => {
  it("formats each case", () => {
    expect(formatCost(null)).toBe("unknown");
    expect(formatCost(0)).toBe("$0.00");
    expect(formatCost(0.004)).toBe("<$0.01");
    expect(formatCost(1.234)).toBe("$1.23");
  });
});
