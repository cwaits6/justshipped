// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { contentStems, stem, stemsOf } from "./stems";

describe("stem", () => {
  it.each([
    ["faster", "fast"],
    ["fastest", "fast"],
    ["opens", "open"],
    ["opened", "open"],
    ["opening", "open"],
    ["weekly", "week"],
    ["habits", "habit"],
    ["histories", "history"],
    ["easier", "easy"],
    ["paused", "paus"],
    ["pause", "paus"],
    ["bigger", "big"],
    ["running", "run"],
    ["inns", "inn"],
    ["ebbs", "ebb"],
  ])("%s is %s", (word, expected) => {
    expect(stem(word)).toBe(expected);
  });

  it("leaves short words, words it does not know and other scripts as they are", () => {
    expect(stem("is")).toBe("is");
    expect(stem("status")).toBe("status");
    expect(stem("Schnell")).toBe("schnell");
    expect(stem("習慣")).toBe("習慣");
    expect(stem("v2")).toBe("v2");
  });
});

describe("contentStems", () => {
  it("drops common words, numbers and commit types", () => {
    expect([...contentStems("perf: the weekly review opens faster with 40 habits")]).toEqual([
      "week",
      "review",
      "open",
      "fast",
      "habit",
    ]);
  });

  it("reads an accent written as its own mark as the one letter it is", () => {
    const composed = "Café décor".normalize("NFC");
    const decomposed = composed.normalize("NFD");
    expect(decomposed).not.toBe(composed);
    expect([...contentStems(decomposed)]).toEqual([...contentStems(composed)]);
    expect([...stemsOf(decomposed)]).toEqual([...stemsOf(composed)]);
  });

  it("keeps a word whole when its letters carry marks no composed form holds", () => {
    expect([...contentStems("नमस्ते नमस्कार")]).toEqual(["नमस्ते", "नमस्कार"]);
    expect([...stemsOf("नमस्ते")]).toEqual(["नमस्ते"]);
  });

  it("stemsOf keeps every word", () => {
    expect(stemsOf("Opens faster").has("fast")).toBe(true);
    expect(stemsOf("Opens faster").has("open")).toBe(true);
  });
});
