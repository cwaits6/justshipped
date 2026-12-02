// SPDX-License-Identifier: Apache-2.0
import { Change } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { collectCredits, renderCredits } from "./credits";

function change(
  id: string,
  author: string | undefined,
  flags: { security?: boolean; excluded?: boolean; embargoed?: boolean } = {},
): Change {
  return Change.parse({
    id: `commit:${id}`,
    source: "git",
    title: `Change ${id}`,
    ...(author === undefined ? {} : { author }),
    folded: false,
    classification: {
      audience: "public",
      kind: "fixed",
      importance: 2,
      decidedBy: "rule",
      reason: "Test fixture.",
      ...flags,
    },
  });
}

const changes = [
  change("1", "Robin Vale"),
  change("2", "renovate[bot]"),
  change("3", "Pebble Release Team"),
  change("4", "Excluded Author", { excluded: true }),
  change("5", "Embargoed Author", { excluded: true, embargoed: true }),
  change("6", undefined),
  change("7", "Sam Security", { security: true }),
  change("8", "Kit Marsh"),
  change("9", "Robin Vale"),
  change("10", "some-app[BOT]"),
  change("11", "Kit Marsh", { security: true }),
];

describe("collectCredits", () => {
  it("returns unique human authors in first-seen order", () => {
    expect(collectCredits(changes, { internalAuthors: ["pebble release team"] })).toEqual([
      "Robin Vale",
      "Kit Marsh",
    ]);
  });

  it("credits an internal author only when not configured", () => {
    expect(collectCredits(changes)).toEqual(["Robin Vale", "Pebble Release Team", "Kit Marsh"]);
  });

  it("does not reveal the author of a security, excluded, or embargoed change", () => {
    const authors = collectCredits(changes);
    const line = renderCredits(authors) ?? "";
    for (const hidden of ["Sam Security", "Excluded Author", "Embargoed Author"]) {
      expect(authors).not.toContain(hidden);
      expect(line).not.toContain(hidden);
    }
    expect(collectCredits([change("1", "Sam Security", { security: true })])).toEqual([]);
  });
});

describe("renderCredits", () => {
  it("returns null with no one to thank", () => {
    expect(renderCredits([])).toBeNull();
    expect(renderCredits(collectCredits([change("1", "dependabot[bot]")]))).toBeNull();
  });

  it("joins one, two, and many names", () => {
    expect(renderCredits(["Robin Vale"])).toBe("Thanks to Robin Vale.");
    expect(renderCredits(["Robin Vale", "Kit Marsh"])).toBe("Thanks to Robin Vale and Kit Marsh.");
    expect(renderCredits(["Robin Vale", "Kit Marsh", "Ada 習慣"])).toBe(
      "Thanks to Robin Vale, Kit Marsh, and Ada 習慣.",
    );
  });

  it("keeps a name on one line and escapes Markdown and mentions", () => {
    expect(renderCredits(["@robin\n[x](https://pebble.example.com) *bold*"])).toBe(
      "Thanks to \\@robin \\[x\\](https://pebble.example.com) \\*bold\\*.",
    );
  });
});
