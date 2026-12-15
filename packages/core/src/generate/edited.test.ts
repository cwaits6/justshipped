// SPDX-License-Identifier: Apache-2.0
import type { Change, Item, Override } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import {
  appendMissing,
  appendToKept,
  editedFileGaps,
  gapSentence,
  recordCoverage,
  scrubCoverage,
} from "./edited";

function change(id: string, extra: Partial<Change["classification"]> = {}, folded = false): Change {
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
      importance: 2,
      security: false,
      embargoed: false,
      excluded: false,
      decidedBy: "rule",
      reason: "A feature.",
      ...extra,
    },
    folded,
  } as Change;
}

function item(n: string, kind: Item["kind"] = "new", summary = ""): Item {
  return {
    id: `item:c${n}`,
    title: TITLES[n] ?? `Item ${n}`,
    summary,
    kind,
    importance: 2,
    audience: "public",
    changeIds: [`c${n}`],
  };
}

const TITLES: Record<string, string> = {
  "1": "Add dark mode",
  "2": "Export habits to CSV",
  "3": "Let screen readers announce streaks",
};

type TextOverride = Extract<Override, { kind: "text" }>;

function edit(target: string, items: readonly Item[], value = "A person's text.\n"): TextOverride {
  return {
    kind: "text",
    target,
    value,
    covers: items.map(({ id, title, changeIds }) => ({ id, title, changeIds })),
  };
}

describe("recordCoverage", () => {
  const previous = {
    items: [item("1"), item("3", "fixed")],
    changes: [change("c1"), change("c3")],
  };

  it("records the last run's items on a newly kept text piece, and only there", () => {
    const overrides: Override[] = [
      { kind: "text", target: "changelog.md", value: "x" },
      { kind: "text", target: "fr/social/bluesky.md", value: "x" },
      { kind: "text", target: "store/play.txt", value: "x" },
      { kind: "text", target: "images/feature-card-x.json", value: "{}" },
      { kind: "text", target: "docs-updates/docs/reminders.md", value: "x" },
      { kind: "exclude", changeId: "c9" },
    ];
    const recorded = recordCoverage(overrides, previous);
    const covers = [
      { id: "item:c1", title: "Add dark mode", changeIds: ["c1"] },
      { id: "item:c3", title: "Let screen readers announce streaks", changeIds: ["c3"] },
    ];
    expect(recorded.slice(0, 3).map((o) => (o.kind === "text" ? o.covers : null))).toEqual([
      covers,
      covers,
      covers,
    ]);
    expect(recorded.slice(3)).toEqual(overrides.slice(3));
  });

  it("leaves coverage that is already recorded alone", () => {
    const kept = edit("changelog.md", [item("1")]);
    expect(recordCoverage([kept], previous)).toEqual([kept]);
  });

  it("does not record an item that held a security change", () => {
    const [recorded] = recordCoverage([{ kind: "text", target: "changelog.md", value: "x" }], {
      items: [item("1"), item("2")],
      changes: [change("c1"), change("c2", { security: true })],
    });
    expect(recorded).toMatchObject({ covers: [{ id: "item:c1" }] });
  });
});

describe("editedFileGaps", () => {
  it("names an item that is new since the edit", () => {
    const gaps = editedFileGaps({
      items: [item("1"), item("2")],
      changes: [change("c1"), change("c2")],
      overrides: [edit("changelog.md", [item("1")])],
    });
    expect(gaps).toEqual([
      {
        file: "changelog.md",
        missing: [{ id: "item:c2", title: "Export habits to CSV" }],
        gone: [],
        withheld: 0,
        renamed: [],
      },
    ]);
  });

  it("reports nothing for a file that covers the release, or that has no record", () => {
    expect(
      editedFileGaps({
        items: [item("1")],
        changes: [change("c1")],
        overrides: [
          edit("changelog.md", [item("1")]),
          { kind: "text", target: "post.md", value: "From before coverage was recorded." },
        ],
      }),
    ).toEqual([]);
  });

  it("compares by change, so an item a model regrouped under a new id is still covered", () => {
    const regrouped: Item = { ...item("2"), id: "item:group-7", changeIds: ["c1", "c2"] };
    expect(
      editedFileGaps({
        items: [regrouped],
        changes: [change("c1"), change("c2")],
        overrides: [edit("changelog.md", [item("1")])],
      }),
    ).toEqual([]);
  });

  it("says a file still mentions an item that was removed or bundled into the small fixes", () => {
    const [gap] = editedFileGaps({
      items: [item("1")],
      // c3 is now folded; c2 is no longer in the release at all.
      changes: [change("c1"), change("c3", {}, true)],
      overrides: [edit("changelog.md", [item("1"), item("2"), item("3", "fixed")])],
    });
    expect(gap).toEqual({
      file: "changelog.md",
      missing: [],
      gone: [
        { id: "item:c2", title: "Export habits to CSV" },
        { id: "item:c3", title: "Let screen readers announce streaks" },
      ],
      withheld: 0,
      renamed: [],
    });
  });

  it("counts, and never names, an item whose change became security, embargoed, excluded or internal", () => {
    for (const hidden of [
      { security: true },
      { embargoed: true },
      { excluded: true },
      { audience: "internal" },
    ]) {
      const [gap] = editedFileGaps({
        items: [item("1")],
        changes: [change("c1"), change("c2", hidden)],
        overrides: [edit("changelog.md", [item("1"), item("2")])],
      });
      expect(gap).toMatchObject({ gone: [], withheld: 1, renamed: [] });
      expect(JSON.stringify(gap)).not.toContain("Export habits");
    }
  });

  it("reports translated files and every text piece the same way", () => {
    const overrides = ["fr/changelog.md", "social/bluesky.md", "store/app-store.txt"].map(
      (target) => edit(target, [item("1")]),
    );
    const gaps = editedFileGaps({
      items: [item("1"), item("2")],
      changes: [change("c1"), change("c2")],
      overrides,
    });
    expect(gaps.map((gap) => gap.file)).toEqual([
      "fr/changelog.md",
      "social/bluesky.md",
      "store/app-store.txt",
    ]);
    expect(gaps.every((gap) => gap.missing[0]?.title === "Export habits to CSV")).toBe(true);
  });
});

describe("scrubCoverage", () => {
  it("drops the recorded title of an item whose change may no longer be shown", () => {
    const kept = edit("changelog.md", [item("1"), item("2")]);
    const [scrubbed] = scrubCoverage([kept], [change("c1"), change("c2", { security: true })]);
    expect(scrubbed).toMatchObject({
      covers: [
        { id: "item:c1", title: "Add dark mode", changeIds: ["c1"] },
        { id: "item:c2", changeIds: ["c2"] },
      ],
    });
    expect(JSON.stringify(scrubbed)).not.toContain("Export habits");
    // Nothing to drop: the same object, so an unchanged edit stays byte for byte.
    expect(scrubCoverage([kept], [change("c1"), change("c2")])[0]).toBe(kept);
  });
});

describe("gapSentence", () => {
  it("says what is missing and what is still mentioned, as text that cannot draw on a terminal", () => {
    const sentence = gapSentence({
      file: "changelog.md",
      missing: [{ id: "a", title: "Export\u001b[2J habits\n\u202Eto CSV" }],
      gone: [{ id: "b", title: "Add dark mode" }],
      withheld: 1,
      renamed: [],
    });
    expect(sentence).toBe(
      "changelog.md was edited by a person and does not mention 1 item that is new since the edit: “Export [2J habits to CSV”. It still mentions 2 items the release no longer lists on their own: “Add dark mode” and 1 more.",
    );
  });

  it("names at most three titles and counts the rest", () => {
    const missing = ["A", "B", "C", "D", "E"].map((title) => ({ id: title, title }));
    expect(gapSentence({ file: "post.md", missing, gone: [], withheld: 0, renamed: [] })).toBe(
      "post.md was edited by a person and does not mention 5 items that are new since the edit: “A”, “B”, “C” and 2 more.",
    );
  });

  it("does not name a file under internal/", () => {
    const sentence = gapSentence({
      file: "internal/support.md",
      missing: [],
      gone: [],
      withheld: 2,
      renamed: [],
    });
    expect(sentence).toBe(
      "A file under internal/ was edited by a person and still mentions 2 items the release no longer lists on their own.",
    );
  });
});

const EDITED = `---
app: Pebble
version: 1.2.0
date: 2026-05-04
---

## New

- Dark mode is here

  It follows your phone's setting.

## Fixed

- Screen readers now announce streaks
- Bug fixes and performance improvements.
- Security improvements.

Thanks to Ada.
`;
const FIXED_LINES = ["Bug fixes and performance improvements.", "Security improvements."];

/** Whether every line of `original` is in `result`, unchanged and in the same order. */
function keepsEveryLine(original: string, result: string): boolean {
  const lines = result.split("\n");
  let at = 0;
  for (const line of original.split("\n")) {
    at = lines.indexOf(line, at);
    if (at === -1) return false;
    at += 1;
  }
  return true;
}

describe("appendMissing", () => {
  it("adds an item at the end of its section, in the changelog's own form", () => {
    const result = appendMissing(
      EDITED,
      [item("2", "new", "Download everything from Settings.")],
      FIXED_LINES,
    );
    expect(result).toBe(
      EDITED.replace(
        "  It follows your phone's setting.\n",
        "  It follows your phone's setting.\n- Export habits to CSV\n\n  Download everything from Settings.\n",
      ),
    );
    expect(keepsEveryLine(EDITED, result ?? "")).toBe(true);
  });

  it("puts a fix above the generic and security lines that end the Fixed section", () => {
    const result = appendMissing(EDITED, [item("3", "fixed")], FIXED_LINES);
    expect(result).toBe(
      EDITED.replace(
        "- Bug fixes and performance improvements.\n",
        "- Let screen readers announce streaks\n- Bug fixes and performance improvements.\n",
      ),
    );
    // Without knowing the lines, it goes at the end of the list, still above the credits.
    expect(appendMissing(EDITED, [item("3", "fixed")])).toBe(
      EDITED.replace(
        "- Security improvements.\n",
        "- Security improvements.\n- Let screen readers announce streaks\n",
      ),
    );
  });

  it("adds a section the file lacks beside the ones it has, in the usual order", () => {
    const result = appendMissing(EDITED, [item("2", "improved")], FIXED_LINES);
    expect(result).toBe(
      EDITED.replace("## Fixed\n", "## Improved\n\n- Export habits to CSV\n\n## Fixed\n"),
    );
    const onlyNew = "## New\n\n- Dark mode is here";
    expect(appendMissing(onlyNew, [item("3", "fixed"), item("2", "improved")])).toBe(
      "## New\n\n- Dark mode is here\n\n## Improved\n\n- Export habits to CSV\n\n## Fixed\n\n- Let screen readers announce streaks\n",
    );
  });

  it("uses the list's own bullet mark and line endings, and fills an empty section", () => {
    expect(appendMissing("## New\r\n\r\n* Dark mode is here\r\n", [item("2")])).toBe(
      "## New\r\n\r\n* Dark mode is here\r\n* Export habits to CSV\r\n",
    );
    expect(appendMissing("## New\n\n## Fixed\n\n- A fix\n", [item("2")])).toBe(
      "## New\n\n- Export habits to CSV\n\n## Fixed\n\n- A fix\n",
    );
  });

  it("never changes, removes or moves a line the person wrote", () => {
    const person = EDITED.replace("## Fixed", "Some words of my own.\n\n### A note\n\n## Fixed");
    const result = appendMissing(
      person,
      [item("2"), item("3", "fixed"), { ...item("4", "improved"), title: "Faster sync" }],
      FIXED_LINES,
    );
    expect(result).toBeDefined();
    expect(keepsEveryLine(person, result ?? "")).toBe(true);
    for (const title of ["Export habits to CSV", "Let screen readers", "Faster sync"]) {
      expect(result).toContain(`- ${title}`);
    }
  });

  it("does not add an item inside an HTML comment, where no reader would see it", () => {
    const hidden = "<!--\n## New\n\n- Example\n-->\n\n## Fixed\n\n- A fix\n";
    expect(appendMissing(hidden, [item("2")])).toBe(
      "<!--\n## New\n\n- Example\n-->\n\n## New\n\n- Export habits to CSV\n\n## Fixed\n\n- A fix\n",
    );
    // A comment that closes on its own line hides only that line.
    expect(appendMissing("## New\n\n<!-- soon -->\n- Dark mode\n", [item("2")])).toBe(
      "## New\n\n<!-- soon -->\n- Dark mode\n- Export habits to CSV\n",
    );
    // A section that holds only a comment has no list to add to.
    expect(appendMissing("## New\n\n<!--\n- Example\n-->\n", [item("2")])).toBeUndefined();
  });

  it("does not take a fence mark inside a comment for a code fence", () => {
    const commented = "<!--\n```\n-->\n\n## New\n\n- Dark mode\n";
    expect(appendMissing(commented, [item("2")])).toBe(`${commented}- Export habits to CSV\n`);
    // Inside a real code fence, a comment mark is only text.
    const fenced = "```\n<!--\n```\n\n## New\n\n- Dark mode\n";
    expect(appendMissing(fenced, [item("2")])).toBe(`${fenced}- Export habits to CSV\n`);
  });

  it("does not take a line inside a code fence for an item", () => {
    const fenced = "## New\n\n- Dark mode\n\n```\n- Example\n```\n";
    expect(appendMissing(fenced, [item("2")])).toBe(
      "## New\n\n- Dark mode\n- Export habits to CSV\n\n```\n- Example\n```\n",
    );
    // A fence indented under an item is part of that item.
    const inItem = "## New\n\n- Dark mode\n\n  ```\n- Example\n  ```\n";
    expect(appendMissing(inItem, [item("2")])).toBe(`${inItem}- Export habits to CSV\n`);
    // A section that holds only a fence has no list to add to.
    expect(appendMissing("## New\n\n```\n- Example\n```\n", [item("2")])).toBeUndefined();
  });

  it("ends an item at its own block, so nothing is added inside a fence that never closes", () => {
    // The comment is the item's; the fence below it is not, and takes the rest of the file.
    const open = "## New\n\n- Dark mode\n\n  <!-- note -->\n~~~\ncode\n";
    expect(appendMissing(open, [item("2")])).toBe(
      "## New\n\n- Dark mode\n\n  <!-- note -->\n- Export habits to CSV\n~~~\ncode\n",
    );
    // Under a wide bullet, a fence indented less than the item's text is outside the item.
    const wide = "## New\n\n-   Dark mode\n\n  ```\ncode\n";
    expect(appendMissing(wide, [item("2")])).toBe(
      "## New\n\n-   Dark mode\n- Export habits to CSV\n\n  ```\ncode\n",
    );
    const inWide = "## New\n\n-   Dark mode\n\n    ```\n    code\n    ```\n";
    expect(appendMissing(inWide, [item("2")])).toBe(`${inWide}- Export habits to CSV\n`);
    // A fence inside the item that never closes leaves no place below the item.
    expect(appendMissing("## New\n\n- Dark mode\n\n  ```\n  code\n", [item("2")])).toBeUndefined();
  });

  it("does not take a line that draws a rule for an item", () => {
    expect(appendMissing("## New\n\n- Dark mode\n\n- - -\n", [item("2")])).toBe(
      "## New\n\n- Dark mode\n- Export habits to CSV\n\n- - -\n",
    );
    expect(appendMissing("## New\n\n* * *\n", [item("2")])).toBeUndefined();
    // A rule indented under an item stays with that item.
    const inItem = "## New\n\n- Dark mode\n\n  * * *\n";
    expect(appendMissing(inItem, [item("2")])).toBe(`${inItem}- Export habits to CSV\n`);
  });

  it("keeps the file as it is when it cannot tell where new items go", () => {
    // No section of the changelog's own.
    expect(appendMissing("Dark mode is here, and it is lovely.\n", [item("2")])).toBeUndefined();
    expect(appendMissing("## What changed\n\n- Dark mode\n", [item("2")])).toBeUndefined();
    // Hashes that touch the name are part of it; closing hashes follow a space.
    expect(appendMissing("## New#\n\n- Dark mode\n", [item("2")])).toBeUndefined();
    expect(appendMissing("## New ##\n\n- Dark mode\n", [item("2")])).toBe(
      "## New ##\n\n- Dark mode\n- Export habits to CSV\n",
    );
    // A heading inside a code fence or the front matter is not a section.
    expect(appendMissing("```\n## New\n```\n", [item("2")])).toBeUndefined();
    // The section is prose, not a list.
    expect(
      appendMissing("## New\n\nDark mode is here.\n\n## Fixed\n\n- A fix\n", [item("2")]),
    ).toBeUndefined();
    // Words after the last section's list may belong to it: a new section would take them.
    expect(
      appendMissing("## New\n\n- Dark mode\n\nMore soon.\n", [item("3", "fixed")]),
    ).toBeUndefined();
  });
});

describe("appendToKept", () => {
  const base = {
    file: "changelog.md",
    items: [item("1"), item("2")],
    changes: [change("c1"), change("c2")],
    genericLine: null,
    securityLine: null,
  };

  it("grows the edit's text, the text it replaced, and the items it covers", () => {
    const kept: Override = {
      ...edit("changelog.md", [item("1")], "## New\n\n- Dark mode is here\n"),
      generated: "## New\n\n- Add dark mode\n",
    };
    const other: Override = { kind: "exclude", changeId: "c9" };
    const grown = appendToKept({ ...base, overrides: [other, kept] });
    expect(grown?.text).toBe("## New\n\n- Dark mode is here\n- Export habits to CSV\n");
    expect(grown?.appended).toEqual([{ id: "item:c2", title: "Export habits to CSV" }]);
    expect(grown?.overrides).toEqual([
      other,
      {
        kind: "text",
        target: "changelog.md",
        value: "## New\n\n- Dark mode is here\n- Export habits to CSV\n",
        // The same lines on both sides, so they are not learned as the person's own writing.
        generated: "## New\n\n- Add dark mode\n- Export habits to CSV\n",
        covers: [
          { id: "item:c1", title: "Add dark mode", changeIds: ["c1"] },
          { id: "item:c2", title: "Export habits to CSV", changeIds: ["c2"] },
        ],
      },
    ]);
    // What was added is covered now: nothing is left to say.
    expect(editedFileGaps({ ...base, overrides: grown?.overrides ?? [] })).toEqual([]);
  });

  it("drops the text the edit replaced when the new items have no place in it", () => {
    const kept: Override = {
      ...edit("changelog.md", [item("1")], "## New\n\n- Dark mode is here\n"),
      generated: "Dark mode has arrived.\n",
    };
    const grown = appendToKept({ ...base, overrides: [kept] });
    expect(grown?.text).toBe("## New\n\n- Dark mode is here\n- Export habits to CSV\n");
    expect(grown?.overrides[0]).not.toHaveProperty("generated");
  });

  it("does nothing for a file that is not kept, misses nothing, or has no place for items", () => {
    expect(appendToKept({ ...base, overrides: [] })).toBeUndefined();
    expect(
      appendToKept({
        ...base,
        overrides: [edit("changelog.md", [item("1"), item("2")], "## New\n\n- Both\n")],
      }),
    ).toBeUndefined();
    expect(
      appendToKept({ ...base, overrides: [edit("changelog.md", [item("1")], "My own notes.\n")] }),
    ).toBeUndefined();
  });

  it("never adds an item that holds a security change", () => {
    const grown = appendToKept({
      ...base,
      changes: [change("c1"), change("c2", { security: true })],
      overrides: [edit("changelog.md", [item("1")], "## New\n\n- Dark mode is here\n")],
    });
    expect(grown).toBeUndefined();
  });
});

describe("a kept file and a renamed item", () => {
  const renamed: Item = { ...item("1"), title: "Night theme", overridden: ["title"] };
  const rename: Override = {
    kind: "item",
    itemId: "item:c1",
    changeIds: ["c1"],
    title: "Night theme",
    generated: { title: "Add dark mode" },
  };
  const gapsOf = (overrides: Override[], items: Item[] = [renamed]) =>
    editedFileGaps({ items, changes: [change("c1")], overrides });

  it("names a kept text piece that still uses the title the rename replaced", () => {
    const kept = edit("email.md", [item("1")], "# Pebble\n\n- add  DARK mode, at last\n");
    expect(gapsOf([kept, rename])).toEqual([
      {
        file: "email.md",
        missing: [],
        gone: [],
        withheld: 0,
        renamed: [{ id: "item:c1", from: "Add dark mode", to: "Night theme" }],
      },
    ]);
    expect(gapSentence(gapsOf([kept, rename])[0] as never)).toBe(
      "email.md was edited by a person and still uses the old name of 1 item: “Add dark mode”, now “Night theme”.",
    );
  });

  it("reads the old title from the file's own record when the rename holds none", () => {
    const { generated: _unknown, ...bare } = rename as Extract<Override, { kind: "item" }>;
    const kept = edit("changelog.md", [item("1")], "- Add dark mode\n");
    expect(gapsOf([kept, bare])[0]?.renamed).toEqual([
      { id: "item:c1", from: "Add dark mode", to: "Night theme" },
    ]);
  });

  it("reads an image's words from its sidecar, and leaves a docs update alone", () => {
    const words = JSON.stringify({ template: "t", fields: { title: "Add dark mode" } });
    const sidecar: Override = { kind: "text", target: "images/bluesky.json", value: words };
    const docs: Override = {
      kind: "text",
      target: "docs-updates/docs/themes.md",
      value: "Add dark mode",
    };
    expect(gapsOf([sidecar, docs, rename]).map((gap) => gap.file)).toEqual(["images/bluesky.json"]);
  });

  it("says nothing of a file that uses the new name, or the old one only inside it", () => {
    const current = edit("email.md", [item("1")], "- Night theme\n");
    expect(gapsOf([current, rename])).toEqual([]);
    const longer: Item = { ...renamed, title: "Add dark mode everywhere" };
    const inside = edit("email.md", [item("1")], "- Add dark mode everywhere\n");
    expect(
      gapsOf([inside, { ...rename, title: "Add dark mode everywhere" } as Override], [longer]),
    ).toEqual([]);
  });

  it("says nothing of an old name that another listed item carries now", () => {
    const other: Item = { ...item("2"), title: "Add dark mode", overridden: ["title"] };
    const kept = edit("email.md", [item("1"), item("2")], "- Night theme\n- Add dark mode\n");
    const gaps = editedFileGaps({
      items: [renamed, other],
      changes: [change("c1"), change("c2")],
      overrides: [kept, rename],
    });
    expect(gaps.flatMap((gap) => gap.renamed)).toEqual([]);
  });

  it("says nothing while the rename is not in the release's items yet", () => {
    const kept = edit("email.md", [item("1")], "- Add dark mode\n");
    expect(gapsOf([kept, rename], [item("1")])).toEqual([]);
  });
});
