// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { roughly } from "./counts";
import { countKind, countNumbers, itemImpact, scaleFits } from "./impact";

describe("roughly", () => {
  it("keeps two significant digits from 100 up", () => {
    expect([7, 99, 100, 987, 1234, 1250, 15_499, 2_345_678].map(roughly)).toEqual([
      7, 99, 100, 990, 1200, 1300, 15_000, 2_300_000,
    ]);
  });
});

describe("itemImpact", () => {
  it("takes the change that reached the most people, rounded, and says whether it crashed", () => {
    expect(
      itemImpact([
        {},
        { impact: { users: 40, events: 90, level: "error" } },
        { impact: { users: 1234, events: 5873, level: "fatal" } },
      ]),
    ).toEqual({ people: 1200, events: 5900, crash: true });
  });

  it("is undefined when no change has an impact", () => {
    expect(itemImpact([{}, {}])).toBeUndefined();
  });
});

describe("countNumbers, scaleFits and countKind", () => {
  it("back a count exactly and rounded", () => {
    expect(countNumbers(1234)).toEqual(["1234", "1200", "1000"]);
    expect(countNumbers(42)).toEqual(["42", "40"]);
  });

  it("fit each word of scale to its own range only", () => {
    expect(scaleFits("hundreds", 250)).toBe(true);
    expect(scaleFits("thousands", 250)).toBe(false);
    expect(scaleFits("millions", 250)).toBe(false);
    expect(scaleFits("hundreds", 1234)).toBe(false);
    expect(scaleFits("thousands", 1234)).toBe(true);
    expect(scaleFits("thousands", 1_000_000)).toBe(false);
    expect(scaleFits("millions", 1_000_000)).toBe(true);
    expect(scaleFits("hundreds", 99)).toBe(false);
  });

  it("tells people words from event words", () => {
    expect(countKind(" people")).toBe("users");
    expect(countKind(" of Pebble users")).toBe("users");
    expect(countKind(" of you")).toBe("users");
    expect(countKind(" times a day")).toBe("events");
    expect(countKind(" of crashes")).toBe("events");
    expect(countKind(" habits")).toBeUndefined();
    expect(countKind(".")).toBeUndefined();
  });
});
