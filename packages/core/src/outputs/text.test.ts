// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { graphemeLength, graphemes, oneLine, truncateGraphemes } from "./text";

const FAMILY = "👨‍👩‍👧‍👦";

describe("graphemes", () => {
  it("counts an emoji family, a flag, and a combined letter as one each", () => {
    expect(graphemeLength(`${FAMILY}🇨🇦é`)).toBe(3);
    expect(graphemeLength("習慣")).toBe(2);
    expect(graphemeLength("")).toBe(0);
  });
});

describe("truncateGraphemes", () => {
  it("returns text that already fits unchanged", () => {
    expect(truncateGraphemes("Pebble", 6)).toBe("Pebble");
  });

  it("never exceeds the limit and never splits a grapheme", () => {
    const text = `${FAMILY}🇨🇦 Pebble été 習慣 `.repeat(4);
    const parts = graphemes(text);
    for (let limit = 0; limit <= parts.length + 1; limit++) {
      const out = truncateGraphemes(text, limit);
      expect(graphemeLength(out)).toBeLessThanOrEqual(limit);
      const kept = graphemes(out.replace(/…$/, ""));
      expect(kept).toEqual(parts.slice(0, kept.length));
    }
  });

  it("ends a cut with the ellipsis, inside the limit", () => {
    expect(truncateGraphemes("Streak freeze", 7)).toBe("Streak…");
    expect(truncateGraphemes("Streak", 1)).toBe("S");
    expect(truncateGraphemes("Streak", 0)).toBe("");
  });
});

describe("oneLine", () => {
  it("collapses whitespace and line breaks", () => {
    expect(oneLine("  a\n\n b\t c ")).toBe("a b c");
  });
});
