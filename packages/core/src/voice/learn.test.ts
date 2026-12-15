// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Ctx, type Override, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TokenBudget } from "../ai/budget";
import { UNTRUSTED_NOTICE } from "../ai/prompt";
import { writeBundle } from "../bundle/bundle";
import { fakeModel } from "../testing/fake-model";
import { collectEditPairs, learnVoice, renderVoiceProfile, VoiceLearnError } from "./learn";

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

const BEFORE = "## New\n\n- Weekly habit summary\n\n  See how the week went at a glance.\n";
const AFTER = "## New\n\n- Your week, in one look\n";

let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "justshipped-learn-")));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function bundle(version: string, generatedAt: string, overrides: Override[], app = "Pebble") {
  return ReleaseBundle.parse({
    schemaVersion: 1,
    app,
    version,
    range: { from: null, to: version },
    generatedAt,
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [
      {
        id: "commit:ddd4",
        source: "git",
        title: "fix: close a hole in sign-in",
        url: "https://git.pebble.example.com/commit/ddd4",
        folded: false,
        classification: {
          audience: "public",
          kind: "fixed",
          importance: 3,
          decidedBy: "rule",
          reason: "A security fix.",
          security: true,
        },
      },
    ],
    items: [],
    genericLine: null,
    outputs: { changelog: { path: "changelog.md" } },
    overrides,
  });
}

/** Writes a bundle whose files hold each override's text, as a person's edits leave them. */
async function writeEdited(
  version: string,
  generatedAt: string,
  overrides: Override[],
  app?: string,
): Promise<void> {
  const dir = join(root, version);
  const files: Record<string, string> = {};
  for (const o of overrides) if (o.kind === "text") files[o.target] = o.generated ?? "generated";
  await writeBundle(dir, bundle(version, generatedAt, overrides, app), files);
  for (const o of overrides) if (o.kind === "text") await writeFile(join(dir, o.target), o.value);
}

describe("collectEditPairs", () => {
  it("collects a person's edits with the text they replaced, newest bundle first", async () => {
    await writeEdited("1.0.0", "2026-01-01T00:00:00.000Z", [
      { kind: "text", target: "changelog.md", value: "Old edit.\n", generated: "Old text.\n" },
    ]);
    await writeEdited("1.1.0", "2026-02-01T00:00:00.000Z", [
      { kind: "text", target: "changelog.md", value: AFTER, generated: BEFORE },
      // The model's rewrite, a sidecar, and an edit with no known before are not learned from.
      { kind: "text", target: "social/x.md", value: "Rewritten.", by: "model" },
      {
        kind: "text",
        target: "images/feature-card-x.json",
        value: '{"a":2}\n',
        generated: '{"a":1}\n',
      },
      { kind: "text", target: "email.md", value: "Edited.\n" },
    ]);
    await writeEdited(
      "9.0.0",
      "2026-03-01T00:00:00.000Z",
      [{ kind: "text", target: "changelog.md", value: "Theirs.\n", generated: "Mine.\n" }],
      "Another app",
    );

    const collected = await collectEditPairs(root, { app: "Pebble" });
    expect(collected).toEqual({
      pairs: [
        { version: "1.1.0", file: "changelog.md", before: BEFORE, after: AFTER },
        { version: "1.0.0", file: "changelog.md", before: "Old text.\n", after: "Old edit.\n" },
      ],
      leftOut: 0,
      withheld: 0,
      titles: [],
    });
    expect((await collectEditPairs(root, { app: "Pebble", since: "v1.1.0" })).pairs).toHaveLength(
      1,
    );
    await expect(collectEditPairs(root, { since: "3.0.0" })).rejects.toThrow(VoiceLearnError);
  });

  it("prints a bundle folder's name in a warning without its control characters", async () => {
    const name = "1.1.0\u001b[31m\u202e";
    const made = bundle("1.1.0", "2026-02-01T00:00:00.000Z", []);
    await writeBundle(join(root, name), made, {});
    const raw = JSON.parse(await readFile(join(root, name, "release.json"), "utf8"));
    raw.overrides = [
      { kind: "item", itemId: "i1", changeIds: ["commit:aaa1"], title: "x".repeat(200) },
    ];
    await writeFile(join(root, name, "release.json"), JSON.stringify(raw));
    const warnings: string[] = [];
    await collectEditPairs(root, { warn: (message) => warnings.push(message) });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^1\.1\.0 \[31m\s*: /);
    expect(warnings[0]).not.toContain("\u001b");
    expect(warnings[0]).not.toContain("\u202e");
  });

  it("withholds an edit that repeats a security change, or holds a credential", async () => {
    await writeEdited("1.1.0", "2026-02-01T00:00:00.000Z", [
      {
        kind: "text",
        target: "changelog.md",
        value: "We fixed: Close a hole in sign-in.\n",
        generated: BEFORE,
      },
      { kind: "text", target: "email.md", value: "Hi.\n", generated: "Hello.\n" },
    ]);
    // `release.json` refuses a credential, but an editor can put one in the file afterwards.
    await writeFile(join(root, "1.1.0", "email.md"), `Token ghp_${"A1b2C3d4".repeat(4)}\n`);
    expect(await collectEditPairs(root)).toEqual({
      pairs: [],
      leftOut: 0,
      withheld: 2,
      titles: [],
    });
  });

  it("learns from the first language only, not a translation's edits", async () => {
    const dir = join(root, "1.1.0");
    const overrides: Override[] = [
      { kind: "text", target: "changelog.md", value: AFTER, generated: BEFORE },
      {
        kind: "text",
        target: "fr/changelog.md",
        value: "Votre semaine.\n",
        generated: "Bonjour.\n",
      },
    ];
    const release = ReleaseBundle.parse({
      ...bundle("1.1.0", "2026-02-01T00:00:00.000Z", overrides),
      languages: ["en", "fr"],
    });
    await writeBundle(dir, release, { "changelog.md": BEFORE, "fr/changelog.md": "Bonjour.\n" });
    await writeFile(join(dir, "changelog.md"), AFTER);
    await writeFile(join(dir, "fr/changelog.md"), "Votre semaine.\n");
    const { pairs } = await collectEditPairs(root);
    expect(pairs.map((pair) => pair.file)).toEqual(["changelog.md"]);
  });

  it("does not learn a translation's edit kept from a run whose translation failed", async () => {
    const dir = join(root, "1.2.0");
    const overrides: Override[] = [
      { kind: "text", target: "changelog.md", value: AFTER, generated: BEFORE },
      { kind: "text", target: "social/x.md", value: "Edited.\n", generated: "Made.\n" },
      {
        kind: "text",
        target: "fr/changelog.md",
        value: "Votre semaine.\n",
        generated: "Bonjour.\n",
      },
      { kind: "text", target: "de/email.md", value: "Hallo du.\n", generated: "Hallo.\n" },
    ];
    // This run wrote English only: fr and de are in no `languages` and no `translations`.
    await writeBundle(dir, bundle("1.2.0", "2026-02-01T00:00:00.000Z", overrides), {
      "changelog.md": BEFORE,
      "social/x.md": "Made.\n",
      "fr/changelog.md": "Bonjour.\n",
      "de/email.md": "Hallo.\n",
    });
    for (const o of overrides) if (o.kind === "text") await writeFile(join(dir, o.target), o.value);
    const { pairs } = await collectEditPairs(root, { languages: ["en", "fr"] });
    expect(pairs.map((pair) => pair.file).sort()).toEqual(["changelog.md", "social/x.md"]);
  });

  it("finds no pairs when there is no bundle folder", async () => {
    expect(await collectEditPairs(join(root, "missing"))).toEqual({
      pairs: [],
      leftOut: 0,
      withheld: 0,
      titles: [],
    });
  });
});

const REPLY = {
  tone: ["Warm and plain.", "See https://pebble.example.com for more."],
  words_to_use: ["your week"],
  words_to_avoid: ["at a glance"],
  length: ["Keep each item to one line."],
  structure: [],
};

describe("learnVoice", () => {
  it("sends the pairs only inside data blocks, in one budgeted call", async () => {
    const model = fakeModel(() => ({ object: REPLY }));
    const budget = new TokenBudget(100_000);
    const pairs = [{ version: "1.1.0", file: "changelog.md", before: BEFORE, after: AFTER }];
    const learned = await learnVoice({
      session: { plugin: model, settings: {}, ctx, budget },
      model: "writer",
      pairs,
      current: "# Voice profile\n\n- Short.",
    });

    expect(model.calls).toHaveLength(1);
    const [call] = model.calls;
    expect(call?.model).toBe("writer");
    expect(call?.system).toContain(UNTRUSTED_NOTICE);
    const prompt = call?.prompt ?? "";
    const edits = /<data name="edits">\n([\s\S]*?)\n<\/data>/.exec(prompt)?.[1];
    expect(JSON.parse(edits ?? "null")).toEqual([
      { file: "changelog.md", before: BEFORE, after: AFTER },
    ]);
    const outside = prompt.replace(/<data name="[a-z_]+">\n[\s\S]*?\n<\/data>/g, "");
    expect(outside).not.toContain("Weekly habit summary");
    expect(outside).not.toContain("in one look");
    expect(prompt).toContain('<data name="current_profile">');
    expect(budget.byStage().write.input).toBeGreaterThan(0);

    // The link is dropped; the rest is Markdown under the header.
    expect(learned.proposal).toBe(
      [
        "# Voice profile",
        "",
        "How the owner writes, learned from their edits. Change anything here: Just Shipped follows this file each time it writes.",
        "",
        "## Tone",
        "",
        "- Warm and plain.",
        "",
        "## Words to use",
        "",
        "- your week",
        "",
        "## Words to avoid",
        "",
        "- at a glance",
        "",
        "## Length",
        "",
        "- Keep each item to one line.",
        "",
      ].join("\n"),
    );
  });
});

describe("renderVoiceProfile", () => {
  it("has nothing to propose when every list is empty", () => {
    const empty = { tone: [], words_to_use: [], words_to_avoid: [], length: [], structure: [] };
    expect(renderVoiceProfile(empty)).toBeUndefined();
  });

  it("stays within the size cap and drops control characters", () => {
    const many = Array.from({ length: 12 }, (_, i) => `${"Note ".repeat(36)}${i}\u001b[31m`);
    const text = renderVoiceProfile({
      tone: many,
      words_to_use: [],
      words_to_avoid: [],
      length: many,
      structure: many,
    });
    expect(new TextEncoder().encode(text ?? "").length).toBeLessThanOrEqual(4096);
    expect(text).not.toContain("\u001b");
  });
});

describe("words to avoid that are the app's own", () => {
  const reply = {
    tone: [],
    words_to_use: ["in one look"],
    words_to_avoid: ["right away", "archive", "Pebble", "at a glance", "arch"],
    length: [],
    structure: [],
  };

  it("are dropped when they are the app's name or in an item's title, in any case", () => {
    let dropped = 0;
    const text = renderVoiceProfile(reply, {
      protectedText: ["Pebble", "Archive old habits", "Streak reminders"],
      onProtected: (count) => {
        dropped = count;
      },
    });
    expect(text).toContain("- right away");
    expect(text).toContain("- at a glance");
    // Whole words only: "arch" is not in "Archive old habits".
    expect(text).toContain("- arch");
    expect(text).not.toMatch(/^- archive$/im);
    expect(text).not.toMatch(/^- Pebble$/m);
    expect(text).toContain("- in one look");
    expect(dropped).toBe(2);
  });

  it("are kept with nothing to protect", () => {
    expect(renderVoiceProfile(reply)).toMatch(/^- archive$/m);
  });

  it("come from the item titles and renames of the bundles read", async () => {
    const dir = join(root, "1.1.0");
    const made = bundle("1.1.0", "2026-02-01T00:00:00.000Z", [
      { kind: "text", target: "changelog.md", value: AFTER, generated: BEFORE },
      { kind: "item", itemId: "i1", changeIds: ["commit:aaa1"], title: "Restore a habit" },
    ]);
    made.items = [
      {
        id: "i1",
        title: "Archive old habits",
        summary: "Old habits move out of the way.",
        kind: "new",
        importance: 3,
        audience: "public",
        changeIds: ["commit:aaa1"],
      },
    ];
    await writeBundle(dir, made, { "changelog.md": BEFORE });
    await writeFile(join(dir, "changelog.md"), AFTER);
    const { titles } = await collectEditPairs(root);
    expect(titles).toEqual(["Archive old habits", "Restore a habit"]);

    // A bundle before the --since cutoff gives no edits, but its titles are still protected.
    await writeEdited("1.2.0", "2026-03-01T00:00:00.000Z", [
      { kind: "text", target: "changelog.md", value: "Newer edit.\n", generated: "Newer.\n" },
    ]);
    const since = await collectEditPairs(root, { since: "1.2.0" });
    expect(since.pairs.map((pair) => pair.version)).toEqual(["1.2.0"]);
    expect(since.titles).toEqual(["Archive old habits", "Restore a habit"]);
  });
});
