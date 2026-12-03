// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "vitest";
import { brandWarnings, contrastRatio } from "./contrast.js";

const ratio = (a: string, b: string) => contrastRatio(a, b)?.toFixed(1);

test("gives the ratios the brand guide lists", () => {
  expect(ratio("#f5f6f7", "#101214")).toBe("17.3");
  expect(ratio("#3ee08f", "#101214")).toBe("11.0");
  expect(ratio("#0a7f4a", "#ffffff")).toBe("5.1");
  expect(ratio("#3ee08f", "#ffffff")).toBe("1.7");
});

test("reads short hex colors and refuses anything else", () => {
  expect(ratio("#fff", "#000")).toBe("21.0");
  expect(contrastRatio("mint", "#000")).toBeUndefined();
});

test("warns for each color below AA on the ink background", () => {
  expect(brandWarnings({})).toEqual([]);
  expect(brandWarnings({ ink: "#101214", accent: "#0a7f4a" })).toEqual([
    "Accent on ink has a contrast of 3.7:1. WCAG AA needs at least 4.5:1 for text.",
  ]);
  // Unset colors fall back to the default palette, so a light ink clashes with the default paper.
  expect(brandWarnings({ ink: "#ffffff" })).toHaveLength(3);
  expect(brandWarnings({ accent: "not a color" })).toEqual([]);
});
