// SPDX-License-Identifier: Apache-2.0
import {
  type Change,
  type CollectedChange,
  CollectedChange as CollectedChangeSchema,
  Config,
  type Override,
  ReleaseBundle,
} from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { type ClassifyContext, classifyByRules } from "./rules";

const rules = Config.parse({
  rules: {
    internal_paths: ["docs/**", "**/*.md"],
    security: { paths: ["src/auth/**", "**/workflows/**"] },
  },
}).rules;

function change(fields: Partial<CollectedChange> = {}): CollectedChange {
  return CollectedChangeSchema.parse({
    id: "commit:aaa",
    source: "git",
    title: "Add streak freeze",
    ...fields,
  });
}

function ctx(fields: Partial<ClassifyContext> = {}): ClassifyContext {
  return { rules, audiences: ["public", "internal"], overrides: [], noAi: false, ...fields };
}

function classifyOne(input: CollectedChange, context: ClassifyContext = ctx()): Change | undefined {
  const result = classifyByRules([input], context);
  expect(result.decided.length + result.undecided.length).toBe(1);
  return result.decided[0];
}

const exclude: Override = { kind: "exclude", changeId: "commit:aaa" };
const reclassify: Override = {
  kind: "classification",
  changeId: "commit:aaa",
  audience: "public",
  importance: 4,
};

describe("classifyByRules: each step", () => {
  it.each<{
    name: string;
    input: Partial<CollectedChange>;
    overrides?: Override[];
    expected: Partial<Change["classification"]>;
  }>([
    {
      name: "a human exclusion",
      input: {},
      overrides: [exclude],
      expected: { decidedBy: "human", excluded: true, embargoed: false },
    },
    {
      name: "a human reclassification",
      input: { type: "chore" },
      overrides: [reclassify],
      expected: { decidedBy: "human", audience: "public", importance: 4, excluded: false },
    },
    {
      name: "the embargo label",
      input: { labels: ["release:embargo"] },
      expected: { decidedBy: "label", rule: "labels.embargo", excluded: true, embargoed: true },
    },
    {
      name: "the skip label",
      input: { labels: ["release:skip"] },
      expected: { decidedBy: "label", rule: "labels.skip", excluded: true, embargoed: false },
    },
    {
      name: "the security label",
      input: { labels: ["security"] },
      expected: { decidedBy: "label", rule: "labels.security", audience: "public", security: true },
    },
    {
      name: "a security type",
      input: { type: "security" },
      expected: { decidedBy: "rule", rule: "security.type", security: true },
    },
    {
      name: "a security scope",
      input: { type: "fix", scope: "sync,security" },
      expected: { decidedBy: "rule", rule: "security.type", security: true, kind: "fixed" },
    },
    {
      name: "a CVE reference in the title",
      input: { title: "Patch CVE-2026-12345 in the importer" },
      expected: { decidedBy: "rule", rule: "security.reference", security: true },
    },
    {
      name: "a GHSA reference in the body",
      input: { body: "See GHSA-xq3w-9c2v-4h7p." },
      expected: { decidedBy: "rule", rule: "security.reference", security: true },
    },
    {
      name: "a security path",
      input: { paths: ["README.md", "src/auth/session.ts"] },
      expected: { decidedBy: "rule", rule: "security.paths", security: true },
    },
    {
      name: "a security path under a dot directory",
      input: { type: "ci", paths: [".github/workflows/release.yml"] },
      expected: { decidedBy: "rule", rule: "security.paths", security: true },
    },
    {
      name: "the public label",
      input: { type: "chore", labels: ["release:public"] },
      expected: { decidedBy: "label", rule: "labels.public", audience: "public", importance: 3 },
    },
    {
      name: "an internal commit type",
      input: { type: "ci" },
      expected: { decidedBy: "rule", rule: "internal_commit_types", audience: "internal" },
    },
    {
      name: "an internal author",
      input: { type: "feat", author: "renovate[bot]" },
      expected: { decidedBy: "rule", rule: "internal_authors", audience: "internal" },
    },
    {
      name: "internal paths when every path matches",
      input: { type: "feat", paths: ["docs/guide.md", "CONTRIBUTING.md"] },
      expected: { decidedBy: "rule", rule: "internal_paths", audience: "internal" },
    },
    {
      name: "internal paths under a dot directory",
      input: { type: "feat", paths: [".changeset/quiet-otters.md"] },
      expected: { decidedBy: "rule", rule: "internal_paths", audience: "internal" },
    },
  ])("decides $name", ({ input, overrides = [], expected }) => {
    expect(classifyOne(change(input), ctx({ overrides }))?.classification).toMatchObject(expected);
  });

  it.each<{ name: string; input: Partial<CollectedChange> }>([
    {
      name: "only some paths are internal",
      input: { type: "feat", paths: ["docs/a.md", "src/streaks.ts"] },
    },
    { name: "it has no paths", input: { type: "feat" } },
    { name: "no rule applies", input: { type: "fix", author: "pebble-dev" } },
  ])("leaves a change undecided when $name", ({ input }) => {
    const result = classifyByRules([change(input)], ctx());
    expect(result.decided).toEqual([]);
    expect(result.undecided).toEqual([change(input)]);
  });

  it("folds a change to a security path under a dot directory", () => {
    const decided = classifyOne(change({ paths: [".github/workflows/release.yml"] }));
    expect(decided?.classification).toMatchObject({ security: true, rule: "security.paths" });
    expect(decided?.folded).toBe(true);
  });

  it("decides leftovers as public importance 2 under noAi", () => {
    const decided = classifyOne(change({ type: "feat" }), ctx({ noAi: true }));
    expect(decided?.classification).toMatchObject({
      audience: "public",
      importance: 2,
      decidedBy: "rule",
      reason: "Rules only: no AI classification.",
    });
    expect(decided?.folded).toBe(false);
  });
});

describe("classifyByRules: precedence", () => {
  it.each<{
    name: string;
    input: Partial<CollectedChange>;
    overrides?: Override[];
    expected: Partial<Change["classification"]>;
    folded: boolean;
  }>([
    {
      name: "a human reclassification beats the embargo label",
      input: { labels: ["release:embargo"] },
      overrides: [reclassify],
      expected: { decidedBy: "human", excluded: false, embargoed: false },
      folded: false,
    },
    {
      name: "a human exclusion beats the public label",
      input: { labels: ["release:public"] },
      overrides: [exclude],
      expected: { decidedBy: "human", excluded: true },
      folded: false,
    },
    {
      name: "the embargo label beats the skip label",
      input: { labels: ["release:skip", "release:embargo"] },
      expected: { rule: "labels.embargo", embargoed: true, excluded: true },
      folded: false,
    },
    {
      name: "the skip label beats security",
      input: { labels: ["release:skip", "security"] },
      expected: { rule: "labels.skip", excluded: true, security: true },
      folded: false,
    },
    {
      name: "a security change with the public label stays folded",
      input: { labels: ["release:public", "security"] },
      expected: { rule: "labels.security", security: true, audience: "public" },
      folded: true,
    },
    {
      name: "security beats an internal commit type",
      input: { type: "chore", paths: ["src/auth/token.ts"] },
      expected: { rule: "security.paths", security: true, audience: "public" },
      folded: true,
    },
    {
      name: "a human reclassification cannot unfold a security change",
      input: { title: "Fix CVE-2026-0001" },
      overrides: [{ ...reclassify, folded: false }],
      expected: { decidedBy: "human", security: true },
      folded: true,
    },
    {
      name: "the public label beats an internal commit type",
      input: { type: "docs", labels: ["release:public"] },
      expected: { rule: "labels.public", audience: "public" },
      folded: false,
    },
    {
      name: "an internal commit type beats noAi",
      input: { type: "test" },
      expected: { rule: "internal_commit_types", audience: "internal" },
      folded: false,
    },
  ])("$name", ({ input, overrides = [], expected, folded }) => {
    const decided = classifyOne(change(input), ctx({ overrides, noAi: true }));
    expect(decided?.classification).toMatchObject(expected);
    expect(decided?.folded).toBe(folded);
  });

  it("merges a person's classification overrides in order, keeping the rules' other values", () => {
    const decided = classifyOne(
      change({ type: "ci" }),
      ctx({
        overrides: [
          { kind: "classification", changeId: "commit:aaa", importance: 5 },
          { kind: "classification", changeId: "commit:aaa", folded: true },
        ],
      }),
    );
    expect(decided?.classification).toMatchObject({ audience: "internal", importance: 5 });
    expect(decided?.folded).toBe(true);
  });

  it("rejects an override naming an audience the app does not have", () => {
    const overrides: Override[] = [{ ...reclassify, audience: "admins" }];
    expect(() => classifyByRules([change()], ctx({ overrides }))).toThrow(/admins/);
  });

  it("rejects app audiences that lack the ones rules decide", () => {
    const audiences = ["customers", "staff"];
    expect(() => classifyByRules([change()], ctx({ audiences }))).toThrow(
      /"public" and "internal"/,
    );
    expect(() => classifyByRules([change()], ctx({ audiences: ["public"] }))).toThrow(/"internal"/);
  });
});

describe("classifyByRules: folding, lines, and kind", () => {
  it.each<{ importance: number; folded: boolean }>([
    { importance: 1, folded: true },
    { importance: 2, folded: false },
  ])("folds a public change of importance $importance: $folded", ({ importance, folded }) => {
    const decided = classifyOne(
      change(),
      ctx({ overrides: [{ kind: "classification", changeId: "commit:aaa", importance }] }),
    );
    expect(decided?.folded).toBe(folded);
  });

  it.each<{ name: string; input: Partial<CollectedChange>; overrides?: Override[]; line: boolean }>(
    [
      {
        name: "a non-security change is folded",
        input: {},
        overrides: [{ kind: "classification", changeId: "commit:aaa", importance: 1 }],
        line: true,
      },
      {
        name: "an internal change is a fix",
        input: { type: "fix", author: "dependabot[bot]" },
        line: true,
      },
      {
        name: "an internal change is a perf change",
        input: { type: "perf", paths: ["docs/x.md"] },
        line: true,
      },
      { name: "only an internal chore exists", input: { type: "chore" }, line: false },
      { name: "only a security change is folded", input: { labels: ["security"] }, line: false },
      {
        name: "only an excluded fix exists",
        input: { type: "fix", labels: ["release:skip"] },
        line: false,
      },
      {
        name: "only an unfolded public change exists",
        input: { labels: ["release:public"] },
        line: false,
      },
    ],
  )("sets the generic line only when needed: $name", ({ input, overrides = [], line }) => {
    const result = classifyByRules([change(input)], ctx({ overrides }));
    expect(result.genericLine).toBe(line ? rules.generic_line : null);
  });

  it.each<{ name: string; input: Partial<CollectedChange>; line: boolean }>([
    { name: "a security change is shown", input: { labels: ["security"] }, line: true },
    {
      name: "the only security change is embargoed",
      input: { labels: ["security", "release:embargo"] },
      line: false,
    },
    { name: "no change is security", input: { type: "chore" }, line: false },
  ])("sets the security line only when $name", ({ input, line }) => {
    const result = classifyByRules([change(input)], ctx());
    expect(result.securityLine).toBe(line ? rules.security.line : null);
  });

  it.each<{ type: string | undefined; kind: string }>([
    { type: "feat", kind: "new" },
    { type: "fix", kind: "fixed" },
    { type: "perf", kind: "improved" },
    { type: "refactor", kind: "other" },
    { type: undefined, kind: "other" },
  ])("maps type $type to kind $kind", ({ type, kind }) => {
    const input = type === undefined ? change() : change({ type });
    expect(classifyOne(input, ctx({ noAi: true }))?.classification.kind).toBe(kind);
  });
});

describe("classifyByRules: whole releases", () => {
  const release = [
    change({ id: "pr:github:1", type: "feat", title: "Add streak freeze" }),
    change({
      id: "pr:github:2",
      type: "fix",
      title: "Fix reminder time",
      labels: ["release:public"],
    }),
    change({ id: "pr:github:3", type: "chore", title: "Bump deps", author: "renovate[bot]" }),
    change({
      id: "pr:github:4",
      type: "fix",
      title: "Reject forged session tokens CVE-2026-31337",
      body: "The token check in src/auth accepted unsigned sessions.",
      paths: ["src/auth/session.ts"],
    }),
    change({ id: "pr:github:5", type: "feat", title: "Widgets", labels: ["release:embargo"] }),
    change({ id: "pr:github:6", type: "docs", title: "Explain habits", paths: ["docs/habits.md"] }),
  ];
  const overrides: Override[] = [
    { kind: "classification", changeId: "pr:github:6", audience: "public", importance: 1 },
    { kind: "classification", changeId: "pr:github:99", importance: 5 },
  ];

  it.each([true, false])(
    "drops nothing and gives every decision a one-sentence reason (noAi %s)",
    (noAi) => {
      const result = classifyByRules(release, ctx({ overrides, noAi }));
      expect(result.decided.length + result.undecided.length).toBe(release.length);
      expect([...result.decided, ...result.undecided].map((c) => c.id).sort()).toEqual(
        release.map((c) => c.id).sort(),
      );
      for (const { classification } of result.decided) {
        expect(classification.reason).toMatch(/^[A-Z].*\.$/);
        expect(classification.reason).not.toMatch(/[.!?]\s/);
      }
    },
  );

  it("produces changes that fit release.json", () => {
    const result = classifyByRules(release, ctx({ overrides, noAi: true }));
    expect(ReleaseBundle.shape.changes.parse(result.decided)).toEqual(result.decided);
  });

  it("keeps a security change's title and body out of everything but the change itself", () => {
    const result = classifyByRules(release, ctx({ overrides, noAi: true }));
    const security = result.decided.find((c) => c.id === "pr:github:4");
    expect(security?.classification).toMatchObject({ security: true, audience: "public" });
    expect(security?.folded).toBe(true);
    expect(security?.itemId).toBeUndefined();
    expect(result.securityLine).toBe(rules.security.line);

    const { decided, ...lines } = result;
    const derived = JSON.stringify([lines, decided.map((c) => c.classification)]);
    for (const secret of ["forged session", "CVE-2026-31337", "unsigned sessions"]) {
      expect(derived).not.toContain(secret);
    }
  });
});

describe("classifyByRules: subjects that say little", () => {
  const FOLDED_REASON =
    "Rules only: its subject has no conventional type and fewer than three words, so it is folded.";

  it.each(["update stuff", "wip", "fix", "misc", "Wip (#9)", "  cleanup  "])(
    "folds %j with a reason and brings in the generic line",
    (title) => {
      const result = classifyByRules([change({ title })], ctx({ noAi: true }));
      expect(result.decided[0]).toMatchObject({
        folded: true,
        classification: {
          audience: "public",
          importance: 1,
          decidedBy: "rule",
          rule: "no_ai",
          reason: FOLDED_REASON,
          excluded: false,
        },
      });
      expect(result.genericLine).toBe(rules.generic_line);
    },
  );

  it.each<Partial<CollectedChange>>([
    { title: "Add streak levels" },
    { title: "Add streak levels (#12)" },
    { title: "fix: wip", type: "fix" },
    { id: "ticket:linear:PEB-9", source: "linear", title: "Confetti" },
  ])("lists %j", (input) => {
    const decided = classifyOne(change(input), ctx({ noAi: true }));
    expect(decided).toMatchObject({
      folded: false,
      classification: { importance: 2, reason: "Rules only: no AI classification." },
    });
  });

  it("stays folded when every public importance is listed", () => {
    const lenient = { ...rules, min_public_importance: 1 };
    const [wip, levels] = classifyByRules(
      [change({ title: "wip" }), change({ id: "commit:bbb", title: "Add streak levels" })],
      ctx({ rules: lenient, noAi: true }),
    ).decided;
    expect(wip?.folded).toBe(true);
    expect(levels?.folded).toBe(false);
  });

  it("gives way to the public label, the internal rules and a person", () => {
    const labeled = change({ title: "wip", labels: [rules.labels.public] });
    expect(classifyOne(labeled, ctx({ noAi: true }))).toMatchObject({
      folded: false,
      classification: { rule: "labels.public", importance: 3 },
    });
    const docs = change({ title: "wip", paths: ["docs/streaks.md"] });
    expect(classifyOne(docs, ctx({ noAi: true }))?.classification).toMatchObject({
      audience: "internal",
      rule: "internal_paths",
    });
    const person = classifyOne(
      change({ title: "wip" }),
      ctx({ overrides: [reclassify], noAi: true }),
    );
    expect(person).toMatchObject({
      folded: false,
      classification: { decidedBy: "human", importance: 4 },
    });
  });

  it("is listed once a person sets only its audience", () => {
    const wip = change({ title: "wip" });
    const audienceOnly: Override = { kind: "classification", changeId: wip.id, audience: "public" };
    expect(classifyOne(wip, ctx({ overrides: [audienceOnly], noAi: true }))).toMatchObject({
      folded: false,
      classification: { decidedBy: "human", audience: "public", importance: 2 },
    });
  });

  it.each(["连续打卡等级", "ストリークのレベルを追加"])(
    "does not count words in a script that writes none apart: %s",
    (title) => {
      expect(classifyOne(change({ title }), ctx({ noAi: true }))).toMatchObject({
        folded: false,
        classification: { rule: "no_ai", importance: 2 },
      });
    },
  );

  it("is left to the model when there is one", () => {
    const result = classifyByRules([change({ title: "wip" })], ctx());
    expect(result.decided).toEqual([]);
    expect(result.undecided).toHaveLength(1);
  });
});

describe("classifyByRules: a change and its revert", () => {
  const SHA = "1111111111111111111111111111111111111111";
  const pair = (fields: Partial<CollectedChange> = {}, revertFields = {}) => [
    change({
      id: "commit:2222222222222222222222222222222222222222",
      title: 'Revert "fix: count streaks across midnight"',
      body: `This reverts commit ${SHA}.`,
      ...revertFields,
    }),
    change({
      id: `commit:${SHA}`,
      title: "fix: count streaks across midnight",
      type: "fix",
      ...fields,
    }),
  ];
  const REVERTED = {
    audience: "internal",
    importance: 1,
    decidedBy: "rule",
    rule: "reverted",
    excluded: true,
  };

  it.each([true, false])("excludes both, with or without a model (noAi %s)", (noAi) => {
    const result = classifyByRules(pair(), ctx({ noAi }));
    expect(result.undecided).toEqual([]);
    expect(result.decided.map((c) => c.classification)).toMatchObject([
      { ...REVERTED, reason: "It reverts a change made in this release, so the two cancel out." },
      {
        ...REVERTED,
        reason: "It was reverted in this release, so it and its revert cancel out.",
      },
    ]);
    expect(result.decided.every((c) => !c.folded)).toBe(true);
    // A reverted fix fixed nothing: it must not bring in "Bug fixes and ...".
    expect(result.genericLine).toBeNull();
  });

  it("finds the pull request that covers the reverted commit", () => {
    const pr = change({ id: "pr:github:12", title: "Count streaks across midnight" });
    const [revert, commit] = pair({ linked: [pr.id] }) as [CollectedChange, CollectedChange];
    const result = classifyByRules([revert, pr], ctx({ covered: [commit] }));
    expect(result.decided.map((c) => [c.id, c.classification.rule])).toEqual([
      [revert.id, "reverted"],
      [pr.id, "reverted"],
    ]);
    expect(classifyByRules([revert, pr], ctx()).decided).toEqual([]);
  });

  it("keeps a reverted security change out of the security line", () => {
    const result = classifyByRules(pair({ labels: [rules.labels.security] }), ctx({ noAi: true }));
    expect(result.decided[1]?.classification).toMatchObject({ ...REVERTED, security: true });
    expect(result.securityLine).toBeNull();
  });

  it("comes after the embargo and skip labels and a person's decision", () => {
    const embargoed = classifyByRules(pair({ labels: [rules.labels.embargo] }), ctx());
    expect(embargoed.decided.map((c) => c.classification.rule)).toEqual([
      "reverted",
      "labels.embargo",
    ]);
    const skipped = classifyByRules(pair({}, { labels: [rules.labels.skip] }), ctx());
    expect(skipped.decided.map((c) => c.classification.rule)).toEqual(["labels.skip", "reverted"]);

    const kept: Override = { ...reclassify, changeId: `commit:${SHA}` };
    const person = classifyByRules(pair(), ctx({ overrides: [kept], noAi: true }));
    expect(person.decided.map((c) => c.classification.decidedBy)).toEqual(["rule", "human"]);
    expect(person.decided[1]).toMatchObject({ folded: false, classification: { excluded: false } });
  });

  it("leaves a revert of an earlier release's change open, and lists it by rules only", () => {
    const [revert] = pair() as [CollectedChange, CollectedChange];
    expect(classifyByRules([revert], ctx()).undecided).toEqual([revert]);
    expect(classifyOne(revert, ctx({ noAi: true }))).toMatchObject({
      folded: false,
      classification: { audience: "public", importance: 2, rule: "no_ai", excluded: false },
    });
  });
});
