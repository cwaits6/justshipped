// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { contrast, isColorful, parseColor, tint } from "./color";

describe("parseColor", () => {
  it.each([
    ["#ABC", "#aabbcc"],
    ["#aabbccdd", "#aabbcc"],
    ["#abcd", "#aabbcc"],
    ["rgb(108, 76, 245)", "#6c4cf5"],
    ["rgb(108 76 245 / 50%)", "#6c4cf5"],
    ["hsl(0 100% 50%)", "#ff0000"],
    ["hsla(120, 100%, 25%, 0.5)", "#008000"],
    ["222.2 47.4% 11.2%", "#0f172a"],
    ["oklch(1 0 0)", "#ffffff"],
    ["oklch(0.628 0.2577 29.23)", "#ff0000"],
    ["white", "#ffffff"],
    ["#6c4cf5 !important", "#6c4cf5"],
  ])("reads %s", (input, hex) => {
    expect(parseColor(input)).toBe(hex);
  });

  it.each(["var(--brand)", "red", "url(x)", "#12345", "rgb(1, 2)", "", "javascript:alert(1)"])(
    "refuses %s",
    (input) => {
      expect(parseColor(input)).toBeUndefined();
    },
  );
});

describe("helpers", () => {
  it("tells a brand color from a neutral", () => {
    expect(isColorful("#6c4cf5")).toBe(true);
    expect(isColorful("#ffffff")).toBe(false);
    expect(isColorful("#0f172a")).toBe(false);
  });

  it("derives tints that read against each other", () => {
    for (const base of ["#6c4cf5", "#f5a623", "#12a37f", "#000000"]) {
      expect(contrast(tint(base, "dark"), tint(base, "light"))).toBeGreaterThan(4.5);
    }
  });
});
