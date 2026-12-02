// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { SOCIAL_LIMITS, STORE_LIMITS } from "./limits";
import { renderStoreText, type StoreTextInput } from "./store";
import { graphemeLength, graphemes } from "./text";

const FAMILY = "👨‍👩‍👧‍👦";

const input: StoreTextInput = {
  items: [
    { title: "Streak freeze", summary: "Miss a day without\nlosing your streak." },
    { title: "Faster check-ins", summary: "" },
  ],
  genericLine: "Bug fixes and performance improvements.",
  securityLine: "Security improvements.",
};

const long: StoreTextInput = {
  items: Array.from({ length: 40 }, (_, i) => ({
    title: `${FAMILY}🇨🇦 Habit ${i} été 習慣を続ける `.repeat(3),
    summary: i % 2 === 0 ? `Pebble ${FAMILY} `.repeat(20) : "",
  })),
  genericLine: "Bug fixes and performance improvements.",
  securityLine: "Security improvements.",
};

describe("renderStoreText", () => {
  it("lists items as plain lines, then the generic and security lines", () => {
    expect(renderStoreText(input, STORE_LIMITS.app_store)).toBe(
      [
        "• Streak freeze: Miss a day without losing your streak.",
        "• Faster check-ins",
        "Bug fixes and performance improvements.",
        "Security improvements.",
      ].join("\n"),
    );
  });

  it("leaves out null lines and returns nothing for nothing", () => {
    expect(renderStoreText({ ...input, genericLine: null, securityLine: null }, 4000)).toBe(
      "• Streak freeze: Miss a day without losing your streak.\n• Faster check-ins",
    );
    expect(renderStoreText({ items: [], genericLine: null, securityLine: null }, 4000)).toBe("");
  });

  it("drops whole item lines, last first, and keeps the closing lines", () => {
    expect(renderStoreText(input, 100)).toBe(
      "Bug fixes and performance improvements.\nSecurity improvements.",
    );
    expect(renderStoreText(input, 120)).toBe(
      [
        "• Streak freeze: Miss a day without losing your streak.",
        "Bug fixes and performance improvements.",
        "Security improvements.",
      ].join("\n"),
    );
  });

  it("never exceeds any limit with long and Unicode input, cutting at line boundaries", () => {
    const full = renderStoreText(long, Number.MAX_SAFE_INTEGER);
    const fullLines = full.split("\n");
    const known = new Set([...graphemes(full), "…"]);
    const limits = [
      0,
      1,
      2,
      10,
      50,
      61,
      ...Object.values(STORE_LIMITS),
      ...Object.values(SOCIAL_LIMITS),
    ];
    for (const limit of limits) {
      const out = renderStoreText(long, limit);
      expect(graphemeLength(out)).toBeLessThanOrEqual(limit);
      for (const g of graphemes(out)) expect(known.has(g)).toBe(true);
      const lines = out === "" ? [] : out.split("\n");
      if (lines.length > 1) for (const line of lines) expect(fullLines).toContain(line);
    }
    expect(renderStoreText(long, STORE_LIMITS.play)).toContain("Security improvements.");
  });

  it("cuts a single line that is too long on its own", () => {
    const out = renderStoreText(
      {
        items: [{ title: "Streak freeze for everyone", summary: "" }],
        genericLine: null,
        securityLine: null,
      },
      10,
    );
    expect(out).toBe("• Streak…");
  });
});
