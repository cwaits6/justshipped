// SPDX-License-Identifier: Apache-2.0
import type { Change, Item } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import type { DocsPage } from "./pages";
import { globTerms, pagesForItems, titleTerms } from "./select";

const page = (path: string, text: string): DocsPage => ({ path, text, mdx: path.endsWith(".mdx") });

const PAGES = [
  page("docs/guide/reminders.md", "# Reminders\n\nPebble reminds you once a day.\n"),
  page("docs/account/settings.md", "# Your account\n\nChange your email and password here.\n"),
  page("docs/guide/invites.md", "# Invites\n\nShare an invite link with a friend.\n"),
  page("docs/guide/streaks.mdx", "# Streaks\n\nKeep a habit going.\n"),
];

function change(id: string, title: string, extra: Partial<Change> = {}): Change {
  return {
    id,
    source: "git",
    title,
    labels: [],
    paths: [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    classification: {
      audience: "public",
      kind: "new",
      importance: 3,
      decidedBy: "rule",
      reason: "A feat commit is public.",
      security: false,
      embargoed: false,
      excluded: false,
    },
    folded: false,
    itemId: `item:${id}`,
    ...extra,
  } as Change;
}

function item(id: string, title: string, changeIds: string[]): Item {
  return {
    id,
    title,
    summary: "",
    kind: "new",
    importance: 3,
    audience: "public",
    changeIds,
  } as Item;
}

describe("pagesForItems", () => {
  it("finds pages by the item's area (its scope) and title words", () => {
    const changes = [change("c1", "feat(reminders): weekday reminders", { scope: "reminders" })];
    const picked = pagesForItems([item("item:c1", "Weekday reminders", ["c1"])], changes, PAGES, {
      docsPaths: [],
      maxPages: 10,
    });
    expect(picked.map((entry) => entry.page.path)).toEqual(["docs/guide/reminders.md"]);
    expect(picked[0]?.itemIds).toEqual(["item:c1"]);
  });

  it("finds pages through release.docs_paths when a change touches one", () => {
    const changes = [
      change("c1", "feat: two-step sign-in", { paths: ["app/settings/security.ts"] }),
    ];
    const items = [item("item:c1", "Two-step sign-in", ["c1"])];
    expect(pagesForItems(items, changes, PAGES, { docsPaths: [], maxPages: 10 })).toEqual([]);
    const picked = pagesForItems(items, changes, PAGES, {
      docsPaths: ["app/settings/**"],
      maxPages: 10,
    });
    expect(picked.map((entry) => entry.page.path)).toEqual(["docs/account/settings.md"]);
  });

  it("reads a release.docs_paths folder as everything inside it, as justshipped check does", () => {
    const changes = [
      change("c1", "feat: two-step sign-in", { paths: ["app/settings/security.ts"] }),
    ];
    const items = [item("item:c1", "Two-step sign-in", ["c1"])];
    const picked = pagesForItems(items, changes, PAGES, {
      docsPaths: ["app/settings"],
      maxPages: 10,
    });
    expect(picked.map((entry) => entry.page.path)).toEqual(["docs/account/settings.md"]);
  });

  it("finds pages by the app areas an item touches", () => {
    const changes = [change("c1", "feat: two-step sign-in")];
    const plain = item("item:c1", "Two-step sign-in", ["c1"]);
    expect(pagesForItems([plain], changes, PAGES, { docsPaths: [], maxPages: 10 })).toEqual([]);
    const picked = pagesForItems([{ ...plain, areas: ["settings"] }], changes, PAGES, {
      docsPaths: [],
      maxPages: 10,
    });
    expect(picked.map((entry) => entry.page.path)).toEqual(["docs/account/settings.md"]);
  });

  it("never picks a page for security, embargoed, excluded or folded changes", () => {
    const hidden = (id: string, flags: Partial<Change["classification"]>, folded = false) =>
      change(id, "fix(invites): invite link bypass", {
        scope: "invites",
        folded,
        classification: { ...change(id, "").classification, ...flags },
      });
    const changes = [
      hidden("c1", { security: true }),
      hidden("c2", { embargoed: true }),
      hidden("c3", { excluded: true }),
      hidden("c4", {}, true),
      hidden("c5", { audience: "internal" }),
    ];
    const items = changes.map((c) => item(`item:${c.id}`, "Invite links", [c.id]));
    expect(pagesForItems(items, changes, PAGES, { docsPaths: [], maxPages: 10 })).toEqual([]);
  });

  it("keeps at most max_pages pages, best first", () => {
    const changes = [
      change("c1", "feat(reminders): weekday reminders", { scope: "reminders" }),
      change("c2", "feat(streaks): streak levels", { scope: "streaks" }),
    ];
    const items = [
      item("item:c1", "Weekday reminders", ["c1"]),
      item("item:c2", "Streak levels", ["c2"]),
    ];
    expect(pagesForItems(items, changes, PAGES, { docsPaths: [], maxPages: 1 })).toHaveLength(1);
    expect(pagesForItems(items, changes, PAGES, { docsPaths: [], maxPages: 10 })).toHaveLength(2);
  });
});

describe("terms", () => {
  it("drops short and common words, and generic or wildcard path segments", () => {
    expect(titleTerms("Add notes to check-ins")).toEqual(["notes", "check"]);
    expect(globTerms("src/app/settings/**/*.ts")).toEqual(["settings"]);
  });
});
