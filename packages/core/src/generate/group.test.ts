// SPDX-License-Identifier: Apache-2.0
import type { Change } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { groupWithoutAi, itemTitle } from "./group";

function change(
  id: string,
  title: string,
  classification: Partial<Change["classification"]> = {},
  folded = false,
): Change {
  return {
    id,
    source: "git",
    title,
    labels: [],
    paths: [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    folded,
    classification: {
      audience: "public",
      kind: "other",
      importance: 2,
      decidedBy: "rule",
      reason: "Rules only: no AI classification.",
      security: false,
      embargoed: false,
      excluded: false,
      ...classification,
    },
  };
}

describe("groupWithoutAi", () => {
  it("puts a ticket in the item of the change it links to, never in one of its own", () => {
    const linked = (id: string, to: string[], rest: Partial<Change["classification"]> = {}) => ({
      ...change(id, "Streak reminders", rest),
      linked: to,
    });
    const { items, changes } = groupWithoutAi([
      change("pr:github:12", "feat: add streak reminders", { kind: "new" }),
      linked("ticket:linear:PEB-88", ["commit:abc", "pr:github:12"]),
      linked("ticket:linear:PEB-90", ["pr:github:99"]),
      linked("ticket:linear:PEB-91", ["pr:github:12"], { security: true }),
      // An internal ticket's text must not reach a public item.
      linked("ticket:linear:PEB-92", ["pr:github:12"], { audience: "internal" }),
    ]);
    expect(items.map((item) => item.changeIds)).toEqual([["pr:github:12", "ticket:linear:PEB-88"]]);
    expect(changes.map((c) => c.itemId)).toEqual([
      "item:pr:github:12",
      "item:pr:github:12",
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("makes one item per listed public change, ordered by importance then kind", () => {
    const { items, changes } = groupWithoutAi([
      change("a", "fix: keep check-ins after a restart", { kind: "fixed" }),
      change("b", "add habit colors", { kind: "other" }),
      change("c", "feat(ui)!: show streaks", { kind: "new" }),
      change("d", "fix: count streaks at midnight", { kind: "fixed", importance: 4 }),
      change("e", "chore: tidy", { audience: "internal", importance: 1 }),
      change("f", "fix: patch invites", { kind: "fixed", security: true }, true),
      change("g", "fix: typo", { kind: "fixed" }, true),
      change("h", "feat: secret", { kind: "new", excluded: true }),
    ]);
    expect(items.map(({ title, kind, importance }) => ({ title, kind, importance }))).toEqual([
      { title: "Count streaks at midnight", kind: "fixed", importance: 4 },
      { title: "Show streaks", kind: "new", importance: 2 },
      { title: "Add habit colors", kind: "improved", importance: 2 },
      { title: "Keep check-ins after a restart", kind: "fixed", importance: 2 },
    ]);
    expect(items[0]).toMatchObject({ id: "item:d", summary: "", changeIds: ["d"] });
    expect(changes.map((c) => c.itemId)).toEqual([
      "item:a",
      "item:b",
      "item:c",
      "item:d",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("keeps a title that is not a conventional commit, on one line", () => {
    expect(itemTitle("Merge the\nreminder  settings")).toBe("Merge the reminder settings");
  });
});
