// SPDX-License-Identifier: Apache-2.0
import { type Change, ReleaseBundle, UNSURE_SENTENCES, UnsureReason } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { CLASSIFY_FAILED_REASON, RULES_ONLY_RULE } from "../ai/classify";
import { COVERED_BY_PR_RULE } from "../collect/link";
import { buildReviewLists, mayBeNamed, openLeftOut, openUnsure } from "./lists";

type Parts = Partial<Omit<Change, "classification">> & {
  classification?: Partial<Change["classification"]>;
};

function change(id: string, parts: Parts = {}): Change {
  const { classification, ...rest } = parts;
  return {
    id,
    source: "git",
    title: `feat: ${id}`,
    type: "feat",
    labels: [],
    paths: [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    folded: false,
    ...rest,
    classification: {
      audience: "public",
      kind: "new",
      importance: 3,
      decidedBy: "rule",
      reason: "Its commit type is configured as public.",
      security: false,
      embargoed: false,
      excluded: false,
      ...classification,
    },
  };
}

const rules = { min_public_importance: 2 };
const lists = (changes: Change[], extra: Partial<Parameters<typeof buildReviewLists>[0]> = {}) =>
  buildReviewLists({ changes, rules, ...extra });

describe("left out", () => {
  it("records every change with no item, with its kind and its own reason, in collected order", () => {
    const { leftOut } = lists([
      change("commit:listed", { itemId: "item-1" }),
      change("commit:embargoed", {
        classification: { embargoed: true, excluded: true, security: true, reason: "Embargoed." },
      }),
      change("commit:security", { classification: { security: true, reason: "A CVE." } }),
      change("commit:excluded", {
        classification: { excluded: true, audience: "internal", reason: "Has the skip label." },
      }),
      change("commit:internal", {
        classification: { audience: "internal", reason: "Chore commits are internal." },
      }),
      change("commit:folded", { folded: true, classification: { reason: "A small fix." } }),
      change("ticket:linear:PEB-9", { classification: { reason: "A ticket." } }),
      change("commit:orphan"),
    ]);
    expect(leftOut).toEqual([
      { changeId: "commit:embargoed", kind: "embargoed", reason: "Embargoed." },
      { changeId: "commit:security", kind: "security", reason: "A CVE." },
      { changeId: "commit:excluded", kind: "excluded", reason: "Has the skip label." },
      { changeId: "commit:internal", kind: "internal", reason: "Chore commits are internal." },
      { changeId: "commit:folded", kind: "folded", reason: "A small fix." },
      {
        changeId: "ticket:linear:PEB-9",
        kind: "no-item",
        reason: "It is a ticket and no listed change links to it.",
      },
      {
        changeId: "commit:orphan",
        kind: "no-item",
        reason: "No item in the notes was made from it.",
      },
    ]);
  });

  it("does not list a commit its pull request covers", () => {
    const { leftOut } = lists([
      change("pr:github:7", { itemId: "item-1" }),
      change("commit:a1", {
        classification: { audience: "internal", rule: COVERED_BY_PR_RULE, reason: "Covered." },
      }),
    ]);
    expect(leftOut).toEqual([]);
  });
});

describe("unsure, from rule signals", () => {
  const open = (parts: Parts = {}) =>
    change("commit:a1", {
      ...parts,
      classification: { rule: RULES_ONLY_RULE, importance: 2, ...parts.classification },
    });

  it("marks a change the rules bundled only because its subject is short", () => {
    const short = open({ folded: true, classification: { importance: 1 } });
    expect(lists([short]).unsure).toEqual([
      { changeId: "commit:a1", reason: "short-subject", by: "rule" },
    ]);
  });

  it("marks a change listed only because no rule matched it", () => {
    const untyped = { ...open(), type: undefined };
    expect(lists([untyped]).unsure).toEqual([
      { changeId: "commit:a1", reason: "no-rule-matched", by: "rule" },
    ]);
    // A conventional type is a signal of its own, and a ticket has no commit type to lack.
    expect(lists([open()]).unsure).toEqual([]);
    expect(lists([{ ...untyped, id: "ticket:linear:PEB-9" }]).unsure).toEqual([]);
  });

  it("marks a change the model gave no usable answer for", () => {
    const failed = change("commit:a1", {
      classification: { decidedBy: "ai", audience: "internal", reason: CLASSIFY_FAILED_REASON },
    });
    expect(lists([failed]).unsure).toEqual([
      { changeId: "commit:a1", reason: "model-gave-no-answer", by: "rule" },
    ]);
  });

  it("marks an importance right at the line, on either side of it", () => {
    const three = { min_public_importance: 3 };
    const justBelow = change("commit:below", { folded: true, classification: { importance: 2 } });
    const justListed = change("commit:listed", {
      itemId: "item-1",
      classification: { decidedBy: "ai", importance: 3 },
    });
    const clear = change("commit:clear", {
      itemId: "item-2",
      classification: { decidedBy: "ai", importance: 5 },
    });
    // Rules-only importance is one constant: a listed change the rules decided is not marked.
    const byRule = change("commit:rule", { itemId: "item-3", classification: { importance: 3 } });
    const changes = [justBelow, justListed, clear, byRule];
    expect(buildReviewLists({ changes, rules: three }).unsure).toEqual([
      { changeId: "commit:below", reason: "importance-at-threshold", by: "rule" },
      { changeId: "commit:listed", reason: "importance-at-threshold", by: "rule" },
    ]);
    expect(buildReviewLists({ changes, rules: three, atThreshold: false }).unsure).toEqual([]);
  });

  it("never calls importance 1 one step below the line", () => {
    const lowest = change("commit:a1", { folded: true, classification: { importance: 1 } });
    expect(lists([lowest]).unsure).toEqual([]);
  });
});

describe("unsure, from the model's mark", () => {
  const byAi = (id: string, parts: Parts = {}) =>
    change(id, {
      itemId: "item-1",
      ...parts,
      classification: { decidedBy: "ai", importance: 4, ...parts.classification },
    });

  it("takes a mark from the fixed set for a change the model decided", () => {
    const modelMarks = new Map([
      ["commit:a1", "audience"],
      ["commit:b2", "importance"],
      ["commit:c3", "unclear"],
      ["commit:d4", "<img src=x onerror=alert(1)>"],
      ["commit:e5", "no-rule-matched"],
      ["commit:rule", "audience"],
    ]);
    const { unsure } = lists(
      [
        byAi("commit:a1"),
        byAi("commit:b2"),
        byAi("commit:c3"),
        byAi("commit:d4"),
        byAi("commit:e5"),
        change("commit:rule", { itemId: "item-2" }),
      ],
      { modelMarks },
    );
    expect(unsure).toEqual([
      { changeId: "commit:a1", reason: "audience", by: "model" },
      { changeId: "commit:b2", reason: "importance", by: "model" },
      { changeId: "commit:c3", reason: "unclear", by: "model" },
    ]);
  });

  it("gives one reason per change: the model's mark before the threshold", () => {
    const atLine = byAi("commit:a1", { classification: { importance: 2 } });
    expect(lists([atLine], { modelMarks: new Map([["commit:a1", "unclear"]]) }).unsure).toEqual([
      { changeId: "commit:a1", reason: "unclear", by: "model" },
    ]);
  });
});

describe("what is never unsure", () => {
  it.each([
    ["a security change", { security: true }],
    ["an embargoed change", { embargoed: true, excluded: true }],
    ["an excluded change", { excluded: true }],
    ["a change a person placed", { decidedBy: "human" as const }],
    ["a change a label placed", { decidedBy: "label" as const }],
  ])("%s", (_name, classification) => {
    const marked = change("commit:a1", {
      folded: true,
      classification: { rule: RULES_ONLY_RULE, importance: 1, ...classification },
    });
    expect(lists([marked]).unsure).toEqual([]);
  });
});

describe("reading the record back", () => {
  const bundle = (changes: Change[], record: object) =>
    ReleaseBundle.parse({
      schemaVersion: 1,
      app: "Pebble",
      version: "1.2.0",
      range: { from: "v1.1.0", to: "v1.2.0" },
      generatedAt: "2026-03-02T09:00:00Z",
      generator: { name: "justshipped", version: "0.1.0" },
      model: null,
      changes,
      items: [],
      genericLine: null,
      outputs: { changelog: { path: "changelog.md" }, social: [] },
      ...record,
    });

  it("drops an entry whose change is gone or that a person has decided since", () => {
    const moved = change("commit:moved", { classification: { decidedBy: "human" } });
    const still = change("commit:still", { folded: true });
    const read = bundle([moved, still], {
      leftOut: [
        { changeId: "commit:moved", kind: "folded", reason: "A small fix." },
        { changeId: "commit:still", kind: "folded", reason: "A small fix." },
        { changeId: "commit:gone", kind: "internal", reason: "Gone." },
      ],
      unsure: [
        { changeId: "commit:moved", reason: "short-subject", by: "rule" },
        { changeId: "commit:still", reason: "short-subject", by: "rule" },
        { changeId: "commit:gone", reason: "unclear", by: "model" },
      ],
    });
    expect(openLeftOut(read).map((entry) => entry.changeId)).toEqual(["commit:still"]);
    expect(openUnsure(read).map((entry) => entry.changeId)).toEqual(["commit:still"]);
  });

  it("keeps a no-item entry only while its change has no item", () => {
    const orphan = change("commit:orphan");
    const placed = change("commit:placed", { itemId: "item-1" });
    const read = bundle([orphan, placed], {
      leftOut: [
        { changeId: "commit:orphan", kind: "no-item", reason: "No item." },
        { changeId: "commit:placed", kind: "no-item", reason: "No item." },
      ],
    });
    expect(openLeftOut(read).map((entry) => entry.changeId)).toEqual(["commit:orphan"]);
  });

  it("reads a bundle written before the record as having neither list", () => {
    const old = bundle([change("commit:a1", { folded: true })], {});
    expect(old.leftOut).toBeUndefined();
    expect(old.unsure).toBeUndefined();
    expect(openLeftOut(old)).toEqual([]);
    expect(openUnsure(old)).toEqual([]);
  });
});

describe("fixed words", () => {
  it("has one sentence for every unsure reason", () => {
    expect(Object.keys(UNSURE_SENTENCES).sort()).toEqual([...UnsureReason.options].sort());
  });

  it("names a change only when it is neither security nor embargoed", () => {
    expect(mayBeNamed(change("commit:a1"))).toBe(true);
    expect(mayBeNamed(change("commit:a1", { classification: { security: true } }))).toBe(false);
    expect(
      mayBeNamed(change("commit:a1", { classification: { embargoed: true, excluded: true } })),
    ).toBe(false);
  });
});
