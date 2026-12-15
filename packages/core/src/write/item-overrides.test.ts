// SPDX-License-Identifier: Apache-2.0
import type { Change, Item, Override, ReleaseBundle } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import {
  editItem,
  findItem,
  ItemEditError,
  type ItemOverride,
  ItemTextError,
  listItems,
  parseItemText,
  placeItemOverrides,
  renameEffects,
  validItemOverrides,
} from "./item-overrides";
import { holdsOutside, holdsPhrase } from "./phrases";

function change(id: string, extra: Partial<Change["classification"]> = {}): Change {
  return {
    id,
    source: "git",
    title: `feat: ${id}`,
    labels: [],
    paths: [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    classification: {
      audience: "public",
      kind: "new",
      importance: 3,
      security: false,
      embargoed: false,
      excluded: false,
      decidedBy: "rule",
      reason: "A feature.",
      ...extra,
    },
    folded: false,
  } as Change;
}

function item(id: string, title: string, changeIds: string[], extra: Partial<Item> = {}): Item {
  return {
    id,
    title,
    summary: "",
    kind: "new",
    importance: 3,
    audience: "public",
    changeIds,
    ...extra,
  };
}

const rename = (title: string, changeIds: string[], itemId = "item:old"): ItemOverride => ({
  kind: "item",
  itemId,
  changeIds,
  title,
});

function bundleOf(items: Item[], changes: Change[], overrides: Override[] = []): ReleaseBundle {
  return { items, changes, overrides } as ReleaseBundle;
}

describe("parseItemText", () => {
  it("records the text trimmed and in one normal form", () => {
    expect(parseItemText("title", "  Pause a habit \n")).toBe("Pause a habit");
    expect(parseItemText("title", "Café mode")).toBe("Café mode");
    expect(parseItemText("title", "Family 👨‍👩‍👧 sharing")).toBe("Family 👨‍👩‍👧 sharing");
  });

  it("folds a summary's line breaks to spaces and keeps a title to one line", () => {
    expect(parseItemText("summary", "Pause a habit.\r\n\tIts streak waits.")).toBe(
      "Pause a habit. Its streak waits.",
    );
    expect(() => parseItemText("title", "Pause\na habit")).toThrow("A title is one line.");
  });

  it("refuses empty text, control characters and direction overrides", () => {
    expect(() => parseItemText("title", "   ")).toThrow(ItemTextError);
    expect(() => parseItemText("title", "Pause\u001b[2J a habit")).toThrow("control characters");
    expect(() => parseItemText("summary", "Pause \u202Etibah a")).toThrow("control characters");
  });

  it("caps a title at 120 characters and a summary at 600", () => {
    expect(parseItemText("title", "a".repeat(120))).toHaveLength(120);
    expect(() => parseItemText("title", "a".repeat(121))).toThrow("at most 120 characters");
    expect(parseItemText("summary", "a".repeat(600))).toHaveLength(600);
    expect(() => parseItemText("summary", "a".repeat(601))).toThrow("at most 600 characters");
  });

  it("refuses text shaped like a credential without repeating it", () => {
    const secret = `ghp_${"a1B2".repeat(8)}`;
    try {
      parseItemText("title", `Token ${secret}`);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ItemTextError);
      expect((error as Error).message).toBe("A title cannot hold text shaped like a credential.");
      expect((error as Error).message).not.toContain(secret);
    }
  });
});

describe("validItemOverrides", () => {
  it("drops an item override whose words would be refused today, and nothing else", () => {
    const good = rename("Pause a habit", ["c1"]);
    const text: Override = { kind: "text", target: "changelog.md", value: "x" };
    const bad = [
      rename("Pause\na habit", ["c1"]),
      rename(`Key sk-ant-${"a".repeat(24)}`, ["c1"]),
      { ...rename("Fine", ["c1"]), summary: "a\u0007b" },
    ];
    expect(validItemOverrides([good, text, ...bad])).toEqual({
      overrides: [good, text],
      dropped: 3,
    });
  });
});

describe("placeItemOverrides", () => {
  const changes = ["c1", "c2", "c3", "c4"].map((id) => change(id));

  it("follows the changes to a new item id", () => {
    const override = rename("Pause a habit", ["c1"], "item:c1");
    const placement = placeItemOverrides(
      [item("item:regrouped", "Archive habits", ["c2", "c1"])],
      changes,
      [override],
    );
    expect([...placement.placed]).toEqual([["item:regrouped", override]]);
    expect(placement.unplaced).toEqual([]);
    expect(placement.split).toEqual([]);
  });

  it("on a split, goes to the item holding most of its changes, then the earliest of them", () => {
    const override = rename("Pause a habit", ["c1", "c2", "c3"]);
    const most = placeItemOverrides(
      [item("item:a", "A", ["c1"]), item("item:b", "B", ["c2", "c3"])],
      changes,
      [override],
    );
    expect([...most.placed.keys()]).toEqual(["item:b"]);
    expect(most.split).toEqual([{ override, itemId: "item:b", others: ["item:a"] }]);

    const tie = placeItemOverrides(
      [item("item:b", "B", ["c2"]), item("item:a", "A", ["c1"])],
      changes,
      [rename("Pause a habit", ["c1", "c2"])],
    );
    expect([...tie.placed.keys()]).toEqual(["item:a"]);
  });

  it("on a merge, the override sharing more changes wins, and a tie goes to the later edit", () => {
    const wide = rename("Pause and archive", ["c1", "c2"]);
    const narrow = rename("Pause a habit", ["c3"]);
    const merged = [item("item:m", "Merged", ["c1", "c2", "c3"])];
    const more = placeItemOverrides(merged, changes, [wide, narrow]);
    expect(more.placed.get("item:m")).toBe(wide);
    expect(more.unplaced).toEqual([{ override: narrow, reason: "merged", itemId: "item:m" }]);

    const first = rename("First", ["c1"]);
    const last = rename("Last", ["c2"]);
    const tie = placeItemOverrides(merged, changes, [first, last]);
    expect(tie.placed.get("item:m")).toBe(last);
    expect(tie.unplaced).toEqual([{ override: first, reason: "merged", itemId: "item:m" }]);
  });

  it("waits when no listed item holds its changes: folded, private, internal or gone", () => {
    const override = rename("Pause a habit", ["c1"]);
    const cases: [Item[], Change[]][] = [
      [[item("item:c2", "Other", ["c2"])], changes],
      [[item("item:c1", "Hidden", ["c1"])], [change("c1", { security: true })]],
      [[item("item:c1", "Embargoed", ["c1"])], [change("c1", { embargoed: true })]],
      [[item("item:c1", "Internal", ["c1"], { audience: "internal" })], changes],
      [[item("item:c1", "Folded", ["c1"])], [{ ...change("c1"), folded: true }]],
      [[item("item:c1", "Moved", ["c1"])], [change("c1", { audience: "internal" })]],
    ];
    for (const [items, all] of cases) {
      const placement = placeItemOverrides(items, all, [override]);
      expect(placement.placed.size).toBe(0);
      expect(placement.unplaced).toEqual([{ override, reason: "waiting" }]);
    }
  });
});

describe("editItem", () => {
  const changes = [change("c1"), change("c2"), change("c3", { security: true })];
  const items = [
    item("item:c1", "Update stuff", ["c1"]),
    item("item:c2", "Add dark mode", ["c2"], { summary: "A darker look." }),
    item("item:c3", "Fix a leak", ["c3"]),
  ];

  it("records the person's words with the item's changes and the tool's words they replace", () => {
    const edited = editItem(bundleOf(items, changes), { item: "1", title: "Pause a habit" });
    expect(edited.changed).toBe(true);
    expect(edited.bundle.overrides).toEqual([
      {
        kind: "item",
        itemId: "item:c1",
        changeIds: ["c1"],
        title: "Pause a habit",
        generated: { title: "Update stuff" },
      },
    ]);
    // Only the override changes: the item's words follow on the next run.
    expect(edited.bundle.items).toBe(items);
  });

  it("finds an item by number, id or a title only one item has", () => {
    const bundle = bundleOf([...items, item("item:c4", "add dark mode", ["c2"])], changes);
    expect(findItem(bundle, "item:c2").id).toBe("item:c2");
    expect(findItem(bundle, "2").id).toBe("item:c2");
    expect(findItem(bundle, "update STUFF").id).toBe("item:c1");
    expect(() => findItem(bundle, "Add dark mode")).toThrow(
      "2 items have that title. Name the item by its number or id.",
    );
    expect(() => findItem(bundle, "Nothing")).toThrow(ItemEditError);
  });

  it("refuses an item that is not listed on its own", () => {
    expect(() => editItem(bundleOf(items, changes), { item: "item:c3", title: "X" })).toThrow(
      "not listed on its own",
    );
    // A change moved to the small fixes keeps its item in the bundle until the next rewrite.
    const moved = [{ ...change("c1"), folded: true }];
    const kept = bundleOf([item("item:c1", "Add dark mode", ["c1"])], moved);
    expect(listItems(kept).items).toEqual([]);
    expect(() => editItem(kept, { item: "item:c1", title: "X" })).toThrow("not listed on its own");
  });

  it("keeps a field an earlier edit set, and what the tool wrote before a person did", () => {
    const first = editItem(bundleOf(items, changes), { item: "2", title: "Night theme" });
    // After a run the item carries the person's title.
    const ran = bundleOf(
      items.map((entry) =>
        entry.id === "item:c2" ? { ...entry, title: "Night theme", overridden: ["title"] } : entry,
      ) as Item[],
      changes,
      first.bundle.overrides,
    );
    const second = editItem(ran, { item: "Night theme", summary: "Easier on the eyes." });
    expect(second.override).toEqual({
      kind: "item",
      itemId: "item:c2",
      changeIds: ["c2"],
      title: "Night theme",
      summary: "Easier on the eyes.",
      generated: { title: "Add dark mode", summary: "A darker look." },
    });
    expect(second.bundle.overrides).toHaveLength(1);
  });

  it("clears the override, and says when there was nothing to clear or change", () => {
    const first = editItem(bundleOf(items, changes), { item: "1", title: "Pause a habit" });
    expect(editItem(first.bundle, { item: "1", title: "Pause a habit" }).changed).toBe(false);
    const cleared = editItem(first.bundle, { item: "1", clear: true });
    expect(cleared).toMatchObject({ changed: true, override: undefined });
    expect(cleared.bundle.overrides).toEqual([]);
    expect(editItem(cleared.bundle, { item: "1", clear: true }).changed).toBe(false);
    expect(() => editItem(first.bundle, { item: "1" })).toThrow(
      "Give a title, a summary, or both.",
    );
  });

  it("clears with it the renames that lost a merge to it, and no other", () => {
    const merged = [item("item:m", "Merged", ["c1", "c2"]), item("item:c4", "Other", ["c4"])];
    const all = [change("c1"), change("c2"), change("c4")];
    const lost = rename("First", ["c1"]);
    const won = rename("Last", ["c2"]);
    const other = rename("Elsewhere", ["c4"]);
    const cleared = editItem(bundleOf(merged, all, [lost, won, other]), {
      item: "item:m",
      clear: true,
    });
    expect(cleared.changed).toBe(true);
    expect(cleared.bundle.overrides).toEqual([other]);
  });
});

describe("listItems", () => {
  it("shows what is a person's, what waits for the next run, and what is on no item", () => {
    const changes = [change("c1"), change("c2")];
    const waiting = rename("Gone", ["c9"]);
    const listed = listItems(
      bundleOf(
        [
          item("item:c1", "Pause a habit", ["c1"], { overridden: ["title"] }),
          item("item:c2", "Add dark mode", ["c2"]),
        ],
        changes,
        [
          { ...rename("Pause a habit", ["c1"], "item:c1"), generated: { title: "Update stuff" } },
          rename("Night theme", ["c2"], "item:c2"),
          waiting,
        ],
      ),
    );
    expect(listed.items).toEqual([
      {
        number: 1,
        id: "item:c1",
        title: "Pause a habit",
        summary: "",
        kind: "new",
        overridden: ["title"],
        was: { title: "Update stuff" },
      },
      {
        number: 2,
        id: "item:c2",
        title: "Add dark mode",
        summary: "",
        kind: "new",
        overridden: [],
        pending: { title: "Night theme" },
      },
    ]);
    expect(listed.unplaced).toEqual([{ override: waiting, reason: "waiting" }]);
  });
});

describe("renameEffects", () => {
  it("separates the generated files that name the item from the ones a person edited", () => {
    const effects = renameEffects(
      { overrides: [{ kind: "text", target: "email.md", value: "x" }] },
      { title: "Update stuff", summary: "" },
      {
        "changelog.md": "## New\n\n- Update stuff\n",
        "email.md": "# Pebble\n\n- update  stuff\n",
        "social/bluesky.md": "Pebble 1.2.0 is out.",
        "images/bluesky.json": JSON.stringify({ fields: { title: 'Update "stuff"' } }),
        "images/linkedin.json": JSON.stringify({ fields: { title: "Update stuff" } }),
      },
    );
    expect(effects).toEqual({
      rewritten: ["changelog.md", "images/linkedin.json"],
      kept: ["email.md"],
    });
  });
});

describe("holdsPhrase and holdsOutside", () => {
  it("matches whole words, case and spacing aside", () => {
    expect(holdsPhrase("Now with dark   MODE.", "dark mode")).toBe(true);
    expect(holdsPhrase("Darker modes", "dark mode")).toBe(false);
    expect(holdsPhrase("anything", "  ")).toBe(false);
  });

  it("folds a letter whose lower case is longer the same way on both sides", () => {
    expect(holdsPhrase("Try İstanbul mode today.", "İstanbul mode")).toBe(true);
    expect(
      renameEffects({ overrides: [] }, item("item:a", "İstanbul mode", ["c1"]), {
        "changelog.md": "- İstanbul mode\n",
      }).rewritten,
    ).toEqual(["changelog.md"]);
  });

  it("does not count an old name that only sits inside the new one", () => {
    expect(holdsOutside("Try the new dark mode toggle.", "dark mode", "Dark mode toggle")).toBe(
      false,
    );
    expect(
      holdsOutside("Dark mode toggle, for dark mode fans.", "dark mode", "Dark mode toggle"),
    ).toBe(true);
  });
});
