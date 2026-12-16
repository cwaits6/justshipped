// SPDX-License-Identifier: Apache-2.0
import { Change, Config, type ConfigInput, type Ctx, type Item } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { TokenBudget } from "../ai/budget";
import type { ModelSession } from "../ai/call";
import { UNTRUSTED_NOTICE } from "../ai/prompt";
import { type FakeModel, type FakeReply, fakeModel } from "../testing/fake-model";
import {
  changeRef,
  DEVELOPER_NOTES,
  namedItems,
  renderDeveloperFallback,
  SUPPORT_MEMO,
  type VersionsInput,
  writeVersions,
} from "./versions";

const noop = () => {};
const ctx: Ctx = {
  logger: { debug: noop, info: noop, warn: noop, error: noop },
  fetch: () => {
    throw new Error("no network in tests");
  },
  env: () => undefined,
  cwd: "/",
  signal: new AbortController().signal,
};

interface ChangeSpec {
  id: string;
  title: string;
  body?: string;
  audience?: string;
  folded?: boolean;
  security?: boolean;
  embargoed?: boolean;
  excluded?: boolean;
  breaking?: boolean;
}

function change(spec: ChangeSpec): Change {
  return Change.parse({
    id: spec.id,
    source: "github",
    title: spec.title,
    body: spec.body,
    breaking: spec.breaking ?? false,
    folded: spec.folded ?? false,
    classification: {
      audience: spec.audience ?? "public",
      kind: "new",
      importance: 3,
      decidedBy: "rule",
      reason: "Decided by a rule.",
      security: spec.security ?? false,
      embargoed: spec.embargoed ?? false,
      excluded: spec.excluded ?? spec.embargoed ?? false,
    },
  });
}

/** Text of hidden changes: none of it may reach a prompt or a version. */
const SECRET = ["invite link bypass", "CVE-2026-1234", "Invite links kept working"];
const EMBARGOED = ["Pebble Pro trial", "free month of Pro"];
const SKIPPED = "rename the build script";

const changes: Change[] = [
  change({
    id: "pr:github:12",
    title: "feat!: replace habit points with streak levels",
    body: "BREAKING CHANGE: habit points are removed; see src/levels.ts.",
    breaking: true,
  }),
  change({ id: "pr:github:13", title: "fix: refresh the widget after a check-in", folded: true }),
  change({
    id: "commit:abcdef1234567",
    title: "chore: move reminders to a background queue",
    body: "Reminders now go through the queue in src/queue.ts.",
    audience: "internal",
  }),
  change({
    id: "pr:github:14",
    title: "fix(auth): patch invite link bypass",
    body: "Invite links kept working after they expired.\n\nFixes CVE-2026-1234",
    security: true,
  }),
  change({
    id: "pr:github:15",
    title: "feat: Pebble Pro trial",
    body: "Gives a free month of Pro.",
    embargoed: true,
  }),
  change({ id: "pr:github:16", title: `chore: ${SKIPPED}`, excluded: true }),
];

const items: Item[] = [
  {
    id: "item-1",
    title: "Streak levels",
    summary: "Keep a habit going and it levels up.",
    kind: "new",
    importance: 4,
    audience: "public",
    changeIds: ["pr:github:12"],
  },
];

function input(config: ConfigInput, extra: Partial<VersionsInput> = {}): VersionsInput {
  return {
    config: Config.parse({ app: { name: "Pebble" }, ...config }),
    app: "Pebble",
    version: "2.0.0",
    items,
    changes,
    genericLine: "Bug fixes and performance improvements.",
    securityLine: "Security improvements.",
    model: "fake-write",
    ...extra,
  };
}

const both = {
  outputs: { versions: { support: { enabled: true }, developer: { enabled: true } } },
};

function sessionOf(plugin: FakeModel, budget = new TokenBudget()): () => ModelSession {
  const session: ModelSession = { plugin, settings: {}, ctx, budget };
  return () => session;
}

function replies(byMarker: Record<string, string[]>): (prompt: string) => FakeReply {
  const seen: Record<string, number> = {};
  return (prompt) => {
    const marker = prompt.slice(0, prompt.indexOf("\n"));
    const list = byMarker[marker] ?? [];
    const index = seen[marker] ?? 0;
    seen[marker] = index + 1;
    return { text: list[Math.min(index, list.length - 1)] ?? "" };
  };
}

describe("writeVersions", () => {
  it("writes nothing and calls nothing when no version is turned on", async () => {
    const model = fakeModel(() => ({ text: "x" }));
    const result = await writeVersions(input({}, { session: sessionOf(model) }));
    expect(result).toEqual({
      texts: {},
      warnings: [],
      byRules: [],
      writtenBy: {},
      fingerprints: {},
      kept: [],
    });
    expect(model.calls).toEqual([]);
  });

  it("writes each version turned on, and only those, one call each", async () => {
    const answer = replies({
      "Output: support memo": ["## What changed\n\nStreak levels replace points."],
      "Output: developer notes": ["## Breaking changes\n\nHabit points are gone (#12)."],
    });
    const model = fakeModel((req) => answer(req.prompt));
    const support = await writeVersions(
      input(
        { outputs: { versions: { support: { enabled: true } } } },
        { session: sessionOf(model) },
      ),
    );
    expect(Object.keys(support.texts)).toEqual([SUPPORT_MEMO]);
    expect(model.calls).toHaveLength(1);

    const developer = await writeVersions(
      input(
        { outputs: { versions: { developer: { enabled: true } } } },
        { session: sessionOf(model) },
      ),
    );
    expect(Object.keys(developer.texts)).toEqual([DEVELOPER_NOTES]);
    expect(developer.texts[DEVELOPER_NOTES]).toContain("(#12)");
    expect(model.calls).toHaveLength(2);
    for (const call of model.calls) {
      expect(call.system).toContain(UNTRUSTED_NOTICE);
    }
  });

  it("counts every call against the token budget", async () => {
    const budget = new TokenBudget();
    const model = fakeModel(() => ({ text: "Streak levels replace points." }));
    await writeVersions(input(both, { session: sessionOf(model, budget) }));
    expect(budget.byStage().write.input).toBeGreaterThan(0);
  });

  it("never sends or writes a security, embargoed or excluded change", async () => {
    const model = fakeModel(() => ({ text: "Streak levels replace points." }));
    const withModel = await writeVersions(input(both, { session: sessionOf(model) }));
    const rulesOnly = await writeVersions(input(both));
    for (const text of [
      ...model.calls.map((call) => call.prompt),
      ...Object.values(withModel.texts),
      ...Object.values(rulesOnly.texts),
    ]) {
      for (const words of [...SECRET, ...EMBARGOED, SKIPPED]) expect(text).not.toContain(words);
    }
    // The memo keeps the fixed security line, word for word, and nothing more about it.
    const memo = model.calls.find((call) => call.prompt.startsWith("Output: support memo"));
    expect(memo?.prompt).toContain("Security improvements.");
    expect(rulesOnly.texts[SUPPORT_MEMO]).toContain("- Security improvements.");
  });

  it("gives the memo the changes behind the scenes and the developer notes public ones only", async () => {
    const model = fakeModel(() => ({ text: "Notes." }));
    await writeVersions(input(both, { session: sessionOf(model) }));
    const [memo, notes] = model.calls.map((call) => call.prompt);
    expect(memo).toContain("move reminders to a background queue");
    expect(memo).toContain('<data name="behind_the_scenes">');
    expect(notes).not.toContain("move reminders to a background queue");
    expect(notes).toContain('"ref": "#12"');
    expect(notes).toContain('"breaking": true');
  });

  it("lets the developer notes name pull requests and files, and holds the memo to plain words", async () => {
    const technical = "Points moved to `src/levels.ts` in #12.";
    const answer = replies({
      "Output: support memo": [technical, "Streak levels replace points."],
      "Output: developer notes": [technical],
    });
    const model = fakeModel((req) => answer(req.prompt));
    const result = await writeVersions(input(both, { session: sessionOf(model) }));
    expect(result.texts[DEVELOPER_NOTES]).toBe(technical);
    expect(result.texts[SUPPORT_MEMO]).toBe("Streak levels replace points.");
    // The memo was sent back once; the developer notes were not.
    expect(model.calls.map((call) => call.prompt.split("\n")[0])).toEqual([
      "Output: support memo",
      "Output: support memo",
      "Output: developer notes",
    ]);
    expect(result.warnings).toEqual([]);
  });

  it("still holds the developer notes to banned words", async () => {
    const model = fakeModel(() => ({ text: "A revolutionary change in #12." }));
    const result = await writeVersions(
      input(
        {
          voice: { banned_words: ["revolutionary"] },
          outputs: { versions: { developer: { enabled: true } } },
        },
        { session: sessionOf(model) },
      ),
    );
    expect(model.calls).toHaveLength(3);
    expect(result.warnings.join(" ")).toMatch(/developer\.md was kept with problems/);
  });

  it("writes plain lists by rules, and falls back to them when the model fails", async () => {
    const rulesOnly = await writeVersions(input(both));
    expect(rulesOnly.texts[SUPPORT_MEMO]).toContain("# Pebble 2.0.0: notes for the team");
    expect(rulesOnly.texts[SUPPORT_MEMO]).toContain(
      "- Streak levels: Keep a habit going and it levels up.",
    );
    expect(rulesOnly.texts[SUPPORT_MEMO]).toContain(
      "- chore: move reminders to a background queue",
    );
    expect(rulesOnly.texts[DEVELOPER_NOTES]).toContain(
      "## Breaking changes\n\n- feat!: replace habit points with streak levels (#12)",
    );
    expect(rulesOnly.texts[DEVELOPER_NOTES]).toContain(
      "- fix: refresh the widget after a check-in (#13)",
    );

    const broken = fakeModel(() => {
      throw new Error("provider down");
    });
    const failed = await writeVersions(input(both, { session: sessionOf(broken) }));
    expect(failed.texts).toEqual(rulesOnly.texts);
    // The first failure stops further calls for this run.
    expect(broken.calls).toHaveLength(1);
    expect(failed.warnings).toHaveLength(1);
  });

  it("records the notes the rules write after a failed rewrite of the memo", async () => {
    let calls = 0;
    const model = fakeModel(() => {
      calls += 1;
      if (calls > 1) throw new Error("provider down");
      return { text: "Points moved to `src/levels.ts` in #12." };
    });
    const result = await writeVersions(input(both, { session: sessionOf(model) }));
    // The memo keeps the model's text; the notes after it are the rules' own.
    expect(result.texts[SUPPORT_MEMO]).toBe("Points moved to `src/levels.ts` in #12.");
    expect(result.texts[DEVELOPER_NOTES]).toContain("## Breaking changes");
    expect(result.byRules).toEqual([DEVELOPER_NOTES]);
  });

  it("names a change's reference only from the id shapes it knows", () => {
    expect(changeRef("pr:github:12")).toBe("#12");
    expect(changeRef("mr:gitlab:7")).toBe("!7");
    expect(changeRef("commit:abcdef1234567")).toBe("abcdef1");
    expect(changeRef("ticket:linear:PEB-88")).toBe("PEB-88");
    expect(changeRef("pr:github:12; rm -rf")).toBeUndefined();
  });
});

describe("an item a person named, in the versions", () => {
  const named: Item[] = [
    {
      ...(items[0] as Item),
      title: "Levels for your streaks",
      overridden: ["title"],
      changeIds: ["pr:github:12", "pr:github:13", "pr:github:14"],
    },
  ];
  const fixedNames = [{ name: "Levels for your streaks", replaced: "Streak levels" }];

  it("lists its changes once in the developer notes by rules, under the person's name", () => {
    const notes = renderDeveloperFallback({
      app: "Pebble",
      version: "2.0.0",
      changes: changes.slice(0, 2),
      securityLine: null,
      named: namedItems(named, changes.slice(0, 2)),
    });
    expect(notes).toBe(
      "# Pebble 2.0.0: developer notes\n\n## Breaking changes\n\n- Levels for your streaks (#12, #13)\n",
    );
  });

  it("names only the changes the notes may list, and nothing for an item the tool named", () => {
    // The security change of the item is not among the notes' changes.
    expect(namedItems(named, changes.slice(0, 2))).toEqual([
      { title: "Levels for your streaks", changeIds: ["pr:github:12", "pr:github:13"] },
    ]);
    expect(namedItems(items, changes)).toEqual([]);
  });

  it("flags the name as fixed in both prompts and sends the memo back for the old one", async () => {
    const reply = replies({
      "Output: support memo": [
        "## What changed\n\nStreak levels are here.",
        "## What changed\n\nLevels for your streaks are here.",
      ],
      "Output: developer notes": ["## Breaking changes\n\nStreak levels replace points (#12)."],
    });
    const model = fakeModel((req) => reply(req.prompt));
    const result = await writeVersions(
      input(both, { items: named, session: sessionOf(model), nameRules: { fixedNames } }),
    );
    expect(result.warnings).toEqual([]);
    expect(result.texts[SUPPORT_MEMO]).toContain("Levels for your streaks are here.");
    // The developer notes quote change titles, so the old words are not held against them.
    expect(result.texts[DEVELOPER_NOTES]).toContain("Streak levels replace points");
    const [memo, again, developer] = model.calls.map((call) => call.prompt);
    expect(memo).toContain('"fixed_title": true');
    expect(again).toContain('<data name="replaced_names">');
    expect(developer).toContain('<data name="named_items">');
    for (const prompt of [memo, again, developer]) {
      const outside = (prompt ?? "").replace(/<data name="[^"]*">\n[\s\S]*?\n<\/data>/g, "");
      expect(outside).not.toContain("Levels for your streaks");
    }
  });

  it("sends the developer notes back for an old name no change uses", async () => {
    const reply = replies({
      "Output: support memo": ["## What changed\n\nLevels for your streaks are here."],
      "Output: developer notes": [
        "## Breaking changes\n\nGlitter badge tiers replace points (#12).",
        "## Breaking changes\n\nLevels for your streaks replace points (#12).",
      ],
    });
    const model = fakeModel((req) => reply(req.prompt));
    const result = await writeVersions(
      input(both, {
        items: named,
        session: sessionOf(model),
        nameRules: {
          fixedNames: [{ name: "Levels for your streaks", replaced: "Glitter badge tiers" }],
        },
      }),
    );
    expect(result.texts[DEVELOPER_NOTES]).toContain("Levels for your streaks replace points");
    expect(result.texts[DEVELOPER_NOTES]).not.toContain("Glitter badge tiers");
  });
});
