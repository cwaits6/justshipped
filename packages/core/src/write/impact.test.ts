// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { impactNumbers, impactWords, itemImpact, roughly } from "./impact";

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

describe("impactNumbers and impactWords", () => {
  it("back the exact and rounded counts and the words of scale", () => {
    expect(impactNumbers({ users: 1234, events: 5873 })).toEqual([
      "1234",
      "1200",
      "1000",
      "5873",
      "5900",
      "6000",
    ]);
    expect(impactWords({ users: 1234, events: 5873 })).toEqual(["hundreds", "thousands"]);
    expect(impactWords({ users: 12, events: 40 })).toEqual([]);
  });
});
