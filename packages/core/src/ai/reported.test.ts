// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { ReportedTotals } from "./reported";

describe("ReportedTotals", () => {
  it("adds up the costs and keeps each model id once, by side", () => {
    const totals = new ReportedTotals();
    totals.add("classify", { costUsd: 0.01, model: "claude-haiku-5-5" });
    totals.add("group", { costUsd: 0.02, model: "claude-haiku-5-5" });
    totals.add("write", { costUsd: 0.1, model: "claude-sonnet-5-5" });
    totals.add("claims", { model: "claude-haiku-5-5" });
    totals.add("docs", { costUsd: 0.05 });

    expect(totals.cost()).toBeCloseTo(0.18);
    expect(totals.models()).toEqual({
      classify: ["claude-haiku-5-5"],
      write: ["claude-sonnet-5-5"],
    });
  });

  it("is unknown, not zero, when nothing was reported", () => {
    const totals = new ReportedTotals();
    totals.add("write", undefined);
    totals.add("write", {});
    expect(totals.cost()).toBe(null);
    expect(totals.models()).toBe(null);
  });

  it("takes a number and a model id only, whatever else a plugin returns", () => {
    const totals = new ReportedTotals();
    for (const reported of [
      "claude-sonnet-5-5",
      { costUsd: "0.10", model: "pebble-team@example.com" },
      { costUsd: Number.NaN, model: "Pebble Team" },
      { costUsd: -1, model: "sk-pebble-placeholder" },
      { costUsd: Number.POSITIVE_INFINITY, model: "a".repeat(40) },
      { model: { id: "claude-sonnet-5-5" } },
      { model: `model-${"x".repeat(90)}` },
    ]) {
      totals.add("write", reported);
    }
    expect(totals.cost()).toBe(null);
    expect(totals.models()).toBe(null);

    totals.add("write", { costUsd: 0, model: "gpt-6.2-sol", account: "pebble-team@example.com" });
    expect(totals.cost()).toBe(0);
    expect(totals.models()).toEqual({ classify: [], write: ["gpt-6.2-sol"] });
  });

  it("takes no id that holds one of the run's secret values", () => {
    const totals = new ReportedTotals();
    // Shaped like a model id, so only the value itself tells it apart.
    const secret = "pebble-habit-key";
    totals.add("write", { model: secret }, [secret]);
    totals.add("write", { model: `${secret}-v2`, costUsd: 0.01 }, ["", secret]);
    expect(totals.models()).toBeNull();
    expect(totals.cost()).toBe(0.01);
    totals.add("write", { model: "claude-sonnet-5-5" }, [secret]);
    expect(totals.models()).toEqual({ classify: [], write: ["claude-sonnet-5-5"] });
  });

  it("keeps at most eight ids per side", () => {
    const totals = new ReportedTotals();
    for (let i = 0; i < 12; i++) totals.add("write", { model: `pebble-model-${i}` });
    expect(totals.models()?.write).toHaveLength(8);
  });
});
