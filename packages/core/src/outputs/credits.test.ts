// SPDX-License-Identifier: Apache-2.0
import { Change } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { collectCredits, onlyMaintainers, renderCredits } from "./credits";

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

describe("collectCredits with pull requests", () => {
  const pr = (number: number, author: string, linked: string[]): Change =>
    Change.parse({
      ...change(`pr${number}`, author),
      id: `pr:github:${number}`,
      source: "github",
      linked,
    });

  it("credits a commit through its pull request, so one person is thanked once", () => {
    const commit = { ...change("abc", "Robin Vale"), linked: ["pr:github:7"] };
    expect(collectCredits([commit, pr(7, "robinv", ["commit:abc"])])).toEqual(["robinv"]);
    // Linked from the request's side only.
    expect(collectCredits([change("abc", "Robin Vale"), pr(7, "robinv", ["commit:abc"])])).toEqual([
      "robinv",
    ]);
  });

  it("still credits a commit pushed without a pull request", () => {
    expect(
      collectCredits([change("direct", "Kit Marsh"), pr(7, "robinv", ["commit:abc"])]),
    ).toEqual(["Kit Marsh", "robinv"]);
  });

  it("keeps the commit author when its pull request has no author", () => {
    const commit = { ...change("abc", "Robin Vale"), linked: ["pr:github:7"] };
    const authorless = Change.parse({ ...pr(7, "x", ["commit:abc"]), author: undefined });
    expect(collectCredits([commit, authorless])).toEqual(["Robin Vale"]);
  });

  it("thanks the commit authors when the pull request is opened by a bot or an internal author", () => {
    const commit = { ...change("abc", "Outside Contributor"), linked: ["pr:github:7"] };
    expect(collectCredits([commit, pr(7, "renovate[bot]", ["commit:abc"])])).toEqual([
      "Outside Contributor",
    ]);
    expect(
      collectCredits([commit, pr(7, "maintainer", ["commit:abc"])], {
        internalAuthors: ["maintainer"],
      }),
    ).toEqual(["Outside Contributor"]);
  });

  it("does not reveal who wrote the commits of a security pull request", () => {
    const commit = { ...change("abc", "Robin Vale"), linked: ["pr:github:7"] };
    const security = Change.parse({
      ...pr(7, "robinv", ["commit:abc"]),
      classification: { ...pr(7, "robinv", []).classification, security: true },
    });
    expect(collectCredits([commit, security])).toEqual([]);
  });

  it("does not let a ticket stand in for a commit's author", () => {
    const ticket = Change.parse({
      ...change("t", "Ticket Owner"),
      id: "ticket:linear:PEB-1",
      linked: ["commit:abc"],
    });
    expect(collectCredits([change("abc", "Robin Vale"), ticket])).toEqual([
      "Robin Vale",
      "Ticket Owner",
    ]);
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

describe("onlyMaintainers", () => {
  const as = (role: "maintainer" | "outside" | undefined, base: Change): Change =>
    role === undefined ? base : { ...base, authorRole: role };

  it("is true when every author thanked is a known maintainer", () => {
    expect(
      onlyMaintainers([
        as("maintainer", change("1", "river")),
        as("maintainer", change("2", "river")),
        change("3", "renovate[bot]"),
      ]),
    ).toBe(true);
  });

  it("is false with an outside contributor among them", () => {
    expect(
      onlyMaintainers([as("maintainer", change("1", "river")), as("outside", change("2", "sam"))]),
    ).toBe(false);
  });

  it("is false when an author's role is unknown", () => {
    expect(onlyMaintainers([as("maintainer", change("1", "river")), change("2", "sam")])).toBe(
      false,
    );
  });

  it("is false when there is no one to thank", () => {
    expect(onlyMaintainers([change("1", "renovate[bot]")])).toBe(false);
  });

  it("leaves out the authors credits leave out: internal, hidden and bots", () => {
    expect(
      onlyMaintainers(
        [
          as("maintainer", change("1", "river")),
          as("outside", change("2", "Pebble Release Team")),
          as("outside", change("3", "quinn", { security: true })),
        ],
        { internalAuthors: ["pebble release team"] },
      ),
    ).toBe(true);
  });
});
