// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { isSpace, trimEndChars, trimEndDotsAndSpace } from "./trim";

const RUN = 100_000;
const BUDGET_MS = 250;

function timed<T>(run: () => T): { result: T; ms: number } {
  const start = performance.now();
  const result = run();
  return { result, ms: performance.now() - start };
}

describe("trimEndChars", () => {
  it.each([
    ["", ".", ""],
    ["...", ".", ""],
    ["Streaks", ".", "Streaks"],
    ["Streaks.!?。", ".!?。", "Streaks"],
    ["Streaks. Done.", ".", "Streaks. Done"],
    ["a.b", ".", "a.b"],
  ])("trims %j by %j to %j", (text, chars, expected) => {
    expect(trimEndChars(text, chars)).toBe(expected);
  });

  it("stays linear on a long run that does not reach the end", () => {
    const text = `a${".".repeat(RUN)}x`;
    const { result, ms } = timed(() => trimEndChars(text, "."));
    expect(result).toBe(text);
    expect(ms).toBeLessThan(BUDGET_MS);
  });
});

describe("trimEndDotsAndSpace", () => {
  it("trims dots and every kind of whitespace a regex `\\s` matches", () => {
    expect(trimEndDotsAndSpace("Streak freeze. \t\n 　﻿")).toBe("Streak freeze");
    expect(trimEndDotsAndSpace(" . ")).toBe("");
    expect(trimEndDotsAndSpace("Dark mode")).toBe("Dark mode");
  });

  it("stays linear on a long mixed run that does not reach the end", () => {
    const text = `a${". ".repeat(RUN / 2)}x`;
    const { result, ms } = timed(() => trimEndDotsAndSpace(text));
    expect(result).toBe(text);
    expect(ms).toBeLessThan(BUDGET_MS);
  });
});

describe("isSpace", () => {
  it("matches one whitespace character", () => {
    expect([" ", "\t", "\n", " ", "　"].every(isSpace)).toBe(true);
    expect(["a", ".", "​", ""].some(isSpace)).toBe(false);
  });
});
