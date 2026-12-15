// SPDX-License-Identifier: Apache-2.0
import { Change } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { itemStart, START_SOURCES, startText, withStart } from "./start";

function change(
  id: string,
  note?: Change["note"],
  hidden: Partial<Change["classification"]> = {},
): Change {
  return Change.parse({
    id,
    source: "github",
    title: "feat: wip",
    ...(note === undefined ? {} : { note }),
    folded: false,
    classification: {
      audience: "public",
      kind: "new",
      importance: 3,
      decidedBy: "rule",
      reason: "A feature.",
      ...hidden,
    },
  });
}

const byId = (...changes: Change[]) => new Map(changes.map((c) => [c.id, c]));
const A = "Reminders now arrive in the evening. Turn them on in Settings.";
const B = "You can pick the hour.";

describe("itemStart", () => {
  it("puts the author's note first: a source added later goes after it", () => {
    expect(START_SOURCES[0]).toBe("author_note");
  });

  it("is undefined when no change of the item has a note", () => {
    const changes = byId(change("pr:github:1"), change("pr:github:2", { skip: "none" }));
    expect(itemStart({ changeIds: ["pr:github:1", "pr:github:2", "pr:github:9"] }, changes)).toBe(
      undefined,
    );
  });

  it("keeps each note whole, in the item's change order, the same text once", () => {
    const changes = byId(
      change("pr:github:1", { text: B }),
      change("pr:github:2", { text: A }),
      change("pr:github:3", { text: A }),
      change("pr:github:4"),
    );
    const item = { changeIds: ["pr:github:2", "pr:github:4", "pr:github:3", "pr:github:1"] };
    expect(itemStart(item, changes)).toEqual({
      from: "author_note",
      notes: [A, B],
      changeIds: ["pr:github:2", "pr:github:1"],
    });
  });

  it.each([{ security: true }, { embargoed: true, excluded: true }, { excluded: true }])(
    "takes nothing from a change that is %j",
    (hidden) => {
      const changes = byId(
        change("pr:github:1", { text: A }, hidden),
        change("pr:github:2", { text: B }),
      );
      expect(itemStart({ changeIds: ["pr:github:1"] }, changes)).toBeUndefined();
      expect(itemStart({ changeIds: ["pr:github:1", "pr:github:2"] }, changes)?.notes).toEqual([B]);
    },
  );
});

describe("startText", () => {
  const start = (...notes: string[]) => ({
    from: "author_note" as const,
    notes,
    changeIds: notes.map((_, index) => `pr:github:${index}`),
  });

  it("makes the title from the first sentence and the summary from the rest", () => {
    expect(startText(start(A), 600)).toEqual({
      title: "Reminders now arrive in the evening",
      summary: "Turn them on in Settings.",
    });
  });

  it("gives a one-sentence note a title and an empty summary", () => {
    expect(startText(start(B), 600)).toEqual({ title: "You can pick the hour", summary: "" });
  });

  it("joins the other notes after the first note's rest", () => {
    expect(startText(start(A, B), 600)).toEqual({
      title: "Reminders now arrive in the evening",
      summary: "Turn them on in Settings. You can pick the hour.",
    });
  });

  it("keeps a long first sentence whole in the summary and offers no title", () => {
    const long = `Reminders ${"really ".repeat(20)}arrive in the evening.`;
    expect(startText(start(long, B), 600)).toEqual({ summary: `${long} ${B}` });
  });

  it("cuts the summary to the given length", () => {
    const { summary } = startText(start(A, "More words follow here. ".repeat(20).trim()), 60);
    expect([...summary].length).toBeLessThanOrEqual(60);
    expect(summary.endsWith("…")).toBe(true);
  });
});

describe("withStart", () => {
  const item = { id: "item:1", title: "Wip", summary: "", changeIds: ["pr:github:1"] };

  it("leaves an item with no note as it is", () => {
    expect(withStart(item, byId(change("pr:github:1")))).toBe(item);
  });

  it("replaces the title and summary made from the commit subject", () => {
    expect(withStart(item, byId(change("pr:github:1", { text: A })))).toEqual({
      ...item,
      title: "Reminders now arrive in the evening",
      summary: "Turn them on in Settings.",
    });
  });

  it("keeps the item's own title when the note's first sentence is too long for one", () => {
    const long = `Reminders ${"really ".repeat(20)}arrive in the evening.`;
    expect(withStart(item, byId(change("pr:github:1", { text: long })))).toEqual({
      ...item,
      summary: long,
    });
  });
});
