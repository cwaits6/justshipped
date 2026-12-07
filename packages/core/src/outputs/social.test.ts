// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { SOCIAL_LIMITS } from "./limits";
import { renderSocialFallback, type SocialFallbackInput } from "./social";
import { graphemeLength, graphemes } from "./text";

const FAMILY = "👨‍👩‍👧‍👦";

const input: SocialFallbackInput = {
  app: "Pebble",
  version: "1.2.0",
  items: [
    { title: "Faster check-ins", importance: 2 },
    { title: "Streak freeze.", importance: 5 },
    { title: "Dark mode", importance: 2 },
    { title: "Smaller widget", importance: 1 },
  ],
  site: "https://pebble.example.com",
};

describe("renderSocialFallback", () => {
  it("names the top three items by importance and ends with the site", () => {
    expect(renderSocialFallback(input, SOCIAL_LIMITS.x)).toBe(
      "Pebble 1.2.0 is out: Streak freeze, Faster check-ins, Dark mode. https://pebble.example.com",
    );
  });

  it("works with no items and no site", () => {
    expect(renderSocialFallback({ app: "Pebble", version: "1.2.0", items: [] }, 280)).toBe(
      "Pebble 1.2.0 is out.",
    );
  });

  it("names fewer items, then drops the site, to fit", () => {
    expect(renderSocialFallback(input, 70)).toBe(
      "Pebble 1.2.0 is out: Streak freeze. https://pebble.example.com",
    );
    expect(renderSocialFallback(input, 40)).toBe("Pebble 1.2.0 is out: Streak freeze.");
    expect(renderSocialFallback(input, 20)).toBe("Pebble 1.2.0 is out.");
    expect(renderSocialFallback(input, 8)).toBe("Pebble…");
  });

  it("never exceeds any limit with long and Unicode input", () => {
    const long: SocialFallbackInput = {
      app: `Pebble ${FAMILY}`,
      version: "1.2.0",
      items: Array.from({ length: 6 }, (_, i) => ({
        title: `${FAMILY}🇨🇦 Habit ${i} été 習慣を続ける `.repeat(8),
      })),
      site: "https://pebble.example.com",
    };
    const known = new Set([...graphemes(renderSocialFallback(long, Number.MAX_SAFE_INTEGER)), "…"]);
    for (const limit of [0, 1, 10, 50, ...Object.values(SOCIAL_LIMITS)]) {
      const out = renderSocialFallback(long, limit);
      expect(graphemeLength(out)).toBeLessThanOrEqual(limit);
      expect(out).not.toContain("\n");
      for (const g of graphemes(out)) expect(known.has(g)).toBe(true);
    }
  });
});

describe("renderSocialFallback on long runs", () => {
  it("trims a title's trailing dots and spaces in linear time", () => {
    const title = `Streaks${". ".repeat(50_000)}x`;
    const start = performance.now();
    renderSocialFallback({ app: "Pebble", version: "1.2.0", items: [{ title }] }, SOCIAL_LIMITS.x);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
