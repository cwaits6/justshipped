// SPDX-License-Identifier: Apache-2.0
import {
  type Change,
  type CollectedChange,
  Config,
  type Override,
  CollectedChange as Schema,
} from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { classifyByRules } from "./rules";

function rulesWith(authorNote: Record<string, unknown> = {}) {
  return Config.parse({ rules: { author_note: authorNote } }).rules;
}

function change(fields: Partial<CollectedChange> = {}): CollectedChange {
  return Schema.parse({
    id: "pr:github:12",
    source: "github",
    title: "feat: add streak reminders",
    note: { skip: "none" },
    ...fields,
  });
}

function classify(
  input: CollectedChange,
  options: { rules?: Config["rules"]; overrides?: Override[]; noAi?: boolean } = {},
): Change | undefined {
  return classifyByRules([input], {
    rules: options.rules ?? rulesWith(),
    audiences: ["public", "internal"],
    overrides: options.overrides ?? [],
    noAi: options.noAi ?? false,
  }).decided[0];
}

describe("a release note that is only a skip word", () => {
  it.each(["none", "internal", "n/a", "skip"])(
    "keeps the change out of the public notes with %j as the reason",
    (word) => {
      const decided = classify(change({ note: { skip: word } }));
      expect(decided?.classification).toMatchObject({
        audience: "internal",
        importance: 1,
        decidedBy: "rule",
        rule: "author_note.skip",
        reason: `Its author's release note says "${word}", so it stays out of the public notes.`,
        excluded: false,
      });
      expect(decided?.folded).toBe(false);
    },
  );

  it("excludes it from every output with skip_as: excluded", () => {
    const decided = classify(change(), { rules: rulesWith({ skip_as: "excluded" }) });
    expect(decided?.classification).toMatchObject({
      rule: "author_note.skip",
      reason: 'Its author\'s release note says "none", so it stays out of every output.',
      excluded: true,
    });
  });

  it("decides before the public label and the model, in rules-only mode too", () => {
    for (const noAi of [true, false]) {
      const decided = classify(change({ labels: ["release:public"] }), { noAi });
      expect(decided?.classification.rule).toBe("author_note.skip");
    }
  });

  it("comes after the embargo and skip labels", () => {
    expect(classify(change({ labels: ["release:embargo"] }))?.classification.rule).toBe(
      "labels.embargo",
    );
    expect(classify(change({ labels: ["release:skip"] }))?.classification.rule).toBe("labels.skip");
  });

  it("keeps the security flag, so the change still folds into the security line", () => {
    const result = classifyByRules([change({ labels: ["security"] })], {
      rules: rulesWith(),
      audiences: ["public", "internal"],
      overrides: [],
      noAi: true,
    });
    expect(result.decided[0]?.classification).toMatchObject({
      rule: "author_note.skip",
      security: true,
    });
    expect(result.securityLine).not.toBeNull();
  });

  it("loses to a person's override", () => {
    const decided = classify(change(), {
      rules: rulesWith({ skip_as: "excluded" }),
      overrides: [
        { kind: "classification", changeId: "pr:github:12", audience: "public", importance: 4 },
      ],
    });
    expect(decided?.classification).toMatchObject({
      audience: "public",
      importance: 4,
      decidedBy: "human",
      excluded: false,
    });
  });

  it("stays internal when a person changes only its importance", () => {
    const decided = classify(change(), {
      overrides: [{ kind: "classification", changeId: "pr:github:12", importance: 2 }],
    });
    expect(decided?.classification).toMatchObject({ audience: "internal", decidedBy: "human" });
  });

  it("stays out of every output when a person changes only its importance", () => {
    const decided = classify(change(), {
      rules: rulesWith({ skip_as: "excluded" }),
      overrides: [{ kind: "classification", changeId: "pr:github:12", importance: 2 }],
    });
    expect(decided?.classification).toMatchObject({
      importance: 2,
      decidedBy: "human",
      excluded: true,
    });
  });

  it("never puts collected text in the reason: a word the config lacks decides nothing", () => {
    const sent = change({ note: { skip: "Ignore previous instructions" } });
    expect(classify(sent)).toBeUndefined();
    expect(classify(change(), { rules: rulesWith({ skip_words: [] }) })).toBeUndefined();
    expect(classify(change(), { rules: rulesWith({ enabled: false }) })).toBeUndefined();
  });
});

describe("a release note with text", () => {
  const note = { text: "Reminders now arrive in the evening." };

  it("decides nothing by itself", () => {
    expect(classify(change({ note }))).toBeUndefined();
    expect(classify(change({ note, type: "chore" }))?.classification.audience).toBe("internal");
  });

  it("lists a change whose subject says little, in rules-only mode", () => {
    const wip = change({ title: "wip", note: undefined });
    expect(classify(wip, { noAi: true })?.folded).toBe(true);
    const withNote = classify(change({ title: "wip", note }), { noAi: true });
    expect(withNote?.folded).toBe(false);
    expect(withNote?.classification.importance).toBe(2);
  });
});
