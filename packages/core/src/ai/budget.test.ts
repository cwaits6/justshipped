// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { TokenBudget } from "./budget";

describe("TokenBudget", () => {
  it("keeps exact totals per stage", () => {
    const budget = new TokenBudget(1000);
    budget.record("classify", { input: 100, output: 20 });
    budget.record("classify", { input: 50, output: 5 });
    budget.record("write", { input: 300, output: 125 });

    expect(budget.byStage()).toEqual({
      classify: { input: 150, output: 25 },
      group: { input: 0, output: 0 },
      write: { input: 300, output: 125 },
      rewrite: { input: 0, output: 0 },
      art: { input: 0, output: 0 },
      claims: { input: 0, output: 0 },
      docs: { input: 0, output: 0 },
    });
    expect(budget.totals()).toEqual({ input: 450, output: 150 });
    expect(budget.remaining()).toBe(400);
    expect(budget.wouldExceed(400)).toBe(false);
    expect(budget.wouldExceed(401)).toBe(true);
    expect(budget.exhausted()).toBe(false);
  });

  it("is exhausted at the cap and never reports negative remaining", () => {
    const budget = new TokenBudget(100);
    budget.record("group", { input: 60, output: 40 });
    expect(budget.exhausted()).toBe(true);
    expect(budget.remaining()).toBe(0);
    budget.record("group", { input: 10, output: 0 });
    expect(budget.remaining()).toBe(0);
  });

  it("has no limit without a cap", () => {
    const budget = new TokenBudget();
    budget.record("rewrite", { input: 1_000_000, output: 1_000_000 });
    expect(budget.remaining()).toBeNull();
    expect(budget.wouldExceed(1_000_000)).toBe(false);
    expect(budget.exhausted()).toBe(false);
  });

  it("returns copies from byStage", () => {
    const budget = new TokenBudget();
    budget.byStage().classify.input = 99;
    expect(budget.byStage().classify.input).toBe(0);
  });

  it("rejects usage that is not a non-negative finite count", () => {
    const budget = new TokenBudget(100);
    expect(() => budget.record("write", { input: Number.NaN, output: 0 })).toThrow(RangeError);
    expect(() => budget.record("write", { input: 1, output: -1 })).toThrow(RangeError);
    expect(() =>
      budget.record("write", { input: 1 } as unknown as { input: number; output: number }),
    ).toThrow(RangeError);
    expect(budget.totals()).toEqual({ input: 0, output: 0 });
  });

  it("rejects an invalid cap", () => {
    expect(() => new TokenBudget(Number.NaN)).toThrow(RangeError);
    expect(() => new TokenBudget(-1)).toThrow(RangeError);
    expect(new TokenBudget(0).exhausted()).toBe(true);
  });
});
