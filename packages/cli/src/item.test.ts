// SPDX-License-Identifier: Apache-2.0
// `justshipped item`: a person's title or summary for an item is recorded once and the next
// run carries it into every piece.
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { ExitCode, KEY_ENV } from "@justshipped/core";
import { type FakeReply, fakeModel, isolatedGitEnv } from "@justshipped/core/testing";
import type { ModelRequest } from "@justshipped/sdk";
import { afterAll, describe, expect, it } from "vitest";
import { type RunEnv, run } from "./run";

const exec = promisify(execFile);
const NOW = new Date("2026-05-04T12:00:00.000Z");
const VERSION = "1.2.0";
const CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
outputs:
  social: { channels: [bluesky] }
  images: { enabled: false }
`;
const MARK_CONFIG = `${CONFIG}review:\n  item_renames: mark\n`;
const AI_CONFIG = `${CONFIG}model:\n  provider: anthropic\n`;

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

/** A scratch Pebble repository: one release tagged, then dark mode and a fix on top. */
async function pebble(config = CONFIG) {
  const root = await mkdtemp(join(tmpdir(), "justshipped-item-"));
  roots.push(root);
  const dir = join(root, "repo");
  await mkdir(dir);
  const env = await isolatedGitEnv(join(root, "home"));
  const git = async (args: string[]) => (await exec("git", args, { cwd: dir, env })).stdout;
  let n = 0;
  const commit = async (subject: string) => {
    n += 1;
    await writeFile(join(dir, `file-${n}.ts`), `export const n = ${n};\n`);
    await git(["add", "--all", "--", `file-${n}.ts`]);
    await git(["commit", "--quiet", "-m", subject]);
  };
  await git(["init", "--quiet", "--template=", "--initial-branch=main"]);
  await git(["config", "user.name", "Pebble Maintainer"]);
  await git(["config", "user.email", "maintainer@pebble.example.com"]);
  await git(["config", "commit.gpgsign", "false"]);
  await git(["config", "tag.gpgsign", "false"]);
  await writeFile(join(dir, "justshipped.config.yaml"), config);
  await writeFile(join(dir, ".gitignore"), "releases/\n");
  await git(["add", "--all"]);
  await git(["commit", "--quiet", "-m", "chore: set up the Pebble project"]);
  await git(["tag", "v1.1.0"]);
  await commit("feat: add dark mode");
  await commit("fix: let screen readers announce streaks");
  return { dir, commit };
}

function cli(cwd: string, args: readonly string[], env: RunEnv = {}) {
  return run([...args], {
    cwd,
    now: () => NOW,
    fetch: () => Promise.reject(new Error("these runs must not use the network")),
    getEnv: () => undefined,
    renderer: null,
    ...env,
  });
}

const generate = (cwd: string, args: readonly string[] = [], env: RunEnv = {}) =>
  cli(cwd, ["generate", "--version", VERSION, ...args], env);
const rulesOnly = (cwd: string, args: readonly string[] = []) =>
  generate(cwd, ["--no-ai", ...args]);
const item = (cwd: string, args: readonly string[]) => cli(cwd, ["item", ...args]);

const at = (cwd: string, file: string) => join(cwd, "releases", VERSION, file);
const read = (cwd: string, file: string) => readFile(at(cwd, file), "utf8");
const shown = (file: string) => join("releases", VERSION, file);

interface Manifest {
  items: { id: string; title: string; summary: string; audience: string; overridden?: string[] }[];
  overrides: {
    kind: string;
    itemId?: string;
    changeIds?: string[];
    title?: string;
    summary?: string;
    generated?: { title?: string; summary?: string };
  }[];
  fileHashes: Record<string, string>;
}
const manifest = async (cwd: string) => JSON.parse(await read(cwd, "release.json")) as Manifest;
const renames = async (cwd: string) =>
  (await manifest(cwd)).overrides.filter((override) => override.kind === "item");

interface ListJson {
  bundle: string;
  items: {
    number: number;
    id: string;
    title: string;
    summary: string;
    kind: string;
    byPerson: string[];
    was?: { title?: string };
    pending?: { title?: string; summary?: string };
    cleared?: boolean;
  }[];
  notOnAnItem: { reason: string; title?: string }[];
}

interface EditJson {
  bundle: string;
  item: { id: string; title: string; summary: string; kind: string };
  override: { title?: string; summary?: string; changeIds: string[] } | null;
  changed: boolean;
  rewritten: string[];
  kept: string[];
  command: string;
}

describe("item list", () => {
  it("numbers the items and prints the same as JSON", async () => {
    const { dir } = await pebble();
    await rulesOnly(dir);
    const list = await item(dir, ["list"]);
    expect(list.code).toBe(0);
    expect(list.stdout).toContain(`${shown("")}`.replace(/\/$/, ""));
    expect(list.stdout).toMatch(/1\. Add dark mode {2}\(new, item:/);
    expect(list.stdout).toMatch(/2\. Let screen readers announce streaks {2}\(fixed, item:/);
    const json = JSON.parse((await item(dir, ["list", "--json"])).stdout) as ListJson;
    expect(json.items).toMatchObject([
      { number: 1, title: "Add dark mode", kind: "new", byPerson: [] },
      { number: 2, title: "Let screen readers announce streaks", kind: "fixed", byPerson: [] },
    ]);
    expect(json.notOnAnItem).toEqual([]);
  });

  it("says when there is no bundle, and refuses arguments that belong to edit", async () => {
    const { dir } = await pebble();
    const none = await item(dir, ["list"]);
    expect(none.code).toBe(ExitCode.Unexpected);
    expect(none.stderr).toContain("No bundle under");
    expect((await item(dir, ["list", "--title", "Night mode"])).code).toBe(ExitCode.Unexpected);
    expect((await item(dir, [])).stderr).toContain('"item list" or "item edit <item>"');
    expect((await item(dir, ["--help"])).stdout).toContain("Usage: justshipped item list");
  });
});

describe("item edit, rules only", () => {
  it("records a title, says what changes, and the next run carries it into every piece", async () => {
    const { dir } = await pebble();
    await rulesOnly(dir);
    const before = await manifest(dir);
    const changelog = await read(dir, "changelog.md");

    const edit = await item(dir, ["edit", "1", "--title", "Dark mode for late evenings"]);
    expect(edit.code).toBe(0);
    expect(edit.stderr).toBe("");
    expect(edit.stdout).toContain("Recorded in");
    expect(edit.stdout).toContain("  Title:   Dark mode for late evenings");
    expect(edit.stdout).toContain(
      "These files name the item and are written again on the next run:\n  changelog.md\n  social/bluesky.md",
    );
    expect(edit.stdout).not.toContain("A person edited these files");
    expect(edit.stdout).toMatch(
      /To write the pieces again:\n {2}justshipped generate v1\.1\.0\.\.\S+ --version 1\.2\.0 --no-ai\n$/,
    );
    // Only release.json changed: the files and their hashes are as they were.
    expect(await read(dir, "changelog.md")).toBe(changelog);
    expect((await manifest(dir)).fileHashes).toEqual(before.fileHashes);
    expect(await renames(dir)).toEqual([
      {
        kind: "item",
        itemId: before.items[0]?.id,
        changeIds: [expect.stringMatching(/^commit:/)],
        title: "Dark mode for late evenings",
        generated: { title: "Add dark mode" },
      },
    ]);
    const pending = JSON.parse((await item(dir, ["list", "--json"])).stdout) as ListJson;
    expect(pending.items[0]).toMatchObject({
      title: "Add dark mode",
      pending: { title: "Dark mode for late evenings" },
    });
    expect((await item(dir, ["list"])).stdout).toContain(
      "on record, not in the files yet: title “Dark mode for late evenings”",
    );

    const again = await rulesOnly(dir);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain(
      "Renamed by a person: “Dark mode for late evenings” (was “Add dark mode”)",
    );
    for (const file of ["changelog.md", "social/bluesky.md"]) {
      const text = await read(dir, file);
      expect(text).toContain("Dark mode for late evenings");
      expect(text).not.toContain("Add dark mode");
    }
    const list = await item(dir, ["list"]);
    expect(list.stdout).toContain("1. Dark mode for late evenings");
    expect(list.stdout).toContain("title by a person (was “Add dark mode”)");
    expect(list.stdout).not.toContain("not in the files yet");
    // A third run keeps it.
    await rulesOnly(dir);
    expect(await read(dir, "changelog.md")).toContain("Dark mode for late evenings");
    expect((await manifest(dir)).items[0]).toMatchObject({
      title: "Dark mode for late evenings",
      overridden: ["title"],
    });
  });

  it("takes the item by id or by its exact title, and a summary beside the title", async () => {
    const { dir } = await pebble();
    await rulesOnly(dir);
    const [first, second] = (await manifest(dir)).items;
    const byId = await item(dir, [
      "edit",
      first?.id ?? "",
      "--summary",
      "Easier on the eyes\nat night.",
      "--json",
    ]);
    const json = JSON.parse(byId.stdout) as EditJson;
    expect(json).toMatchObject({
      bundle: shown("").replace(/\/$/, ""),
      item: { id: first?.id, title: "Add dark mode", kind: "new" },
      override: { summary: "Easier on the eyes at night.", changeIds: [expect.any(String)] },
      changed: true,
      rewritten: ["changelog.md", "social/bluesky.md"],
      kept: [],
    });
    expect(json.command).toMatch(/^justshipped generate .* --version 1\.2\.0 --no-ai$/);

    const byTitle = await item(dir, [
      "edit",
      "let screen readers announce streaks",
      "--title",
      "Streaks are read aloud",
    ]);
    expect(byTitle.code).toBe(0);
    // A later edit of the same item keeps the field it does not name.
    await item(dir, ["edit", "Add dark mode", "--title", "Night mode"]);
    expect(await renames(dir)).toMatchObject([
      { itemId: second?.id, title: "Streaks are read aloud" },
      { itemId: first?.id, title: "Night mode", summary: "Easier on the eyes at night." },
    ]);

    const run = await rulesOnly(dir);
    expect(run.stdout).toContain(
      "Renamed by a person: “Night mode” (was “Add dark mode”), with their summary",
    );
    const changelog = await read(dir, "changelog.md");
    expect(changelog).toContain("- Night mode\n\n  Easier on the eyes at night.");
    expect(changelog).toContain("- Streaks are read aloud");
    const same = await item(dir, ["edit", "1", "--title", "Night mode"]);
    expect(same.code).toBe(0);
    expect(same.stdout).toContain("already has those words on record. Nothing changed.");
  });

  it("goes back to the tool's words with --clear", async () => {
    const { dir } = await pebble();
    await rulesOnly(dir);
    await item(dir, ["edit", "1", "--title", "Night mode"]);
    await rulesOnly(dir);
    expect(await read(dir, "changelog.md")).toContain("- Night mode");

    const clear = await item(dir, ["edit", "1", "--clear"]);
    expect(clear.code).toBe(0);
    expect(clear.stdout).toContain("Removed your words for “Night mode”");
    expect(await renames(dir)).toEqual([]);
    expect((await item(dir, ["list"])).stdout).toContain(
      "a person's words were removed: the tool's own return on the next run",
    );
    await rulesOnly(dir);
    const changelog = await read(dir, "changelog.md");
    expect(changelog).toContain("- Add dark mode");
    expect(changelog).not.toContain("Night mode");
    expect((await manifest(dir)).items[0]?.overridden).toBeUndefined();

    const nothing = await item(dir, ["edit", "1", "--clear"]);
    expect(nothing.code).toBe(0);
    expect(nothing.stdout).toContain("Nothing changed.");
    const json = JSON.parse((await item(dir, ["edit", "1", "--clear", "--json"])).stdout);
    expect(json).toMatchObject({ override: null, changed: false });
  });

  it("names a file a person edited as kept, and the run says it still uses the old name", async () => {
    const { dir } = await pebble();
    await rulesOnly(dir);
    const own = (await read(dir, "changelog.md")).replace(
      "- Let screen readers announce streaks",
      "- Streaks are announced by screen readers",
    );
    await writeFile(at(dir, "changelog.md"), own);

    const edit = await item(dir, ["edit", "1", "--title", "Night mode"]);
    expect(edit.stdout).toContain(
      "These files name the item and are written again on the next run:\n  social/bluesky.md",
    );
    expect(edit.stdout).toContain(
      "A person edited these files, so they are kept as they are. They still use the item's current words; change them by hand:\n  changelog.md",
    );

    const run = await rulesOnly(dir);
    expect(await read(dir, "changelog.md")).toBe(own);
    expect(await read(dir, "social/bluesky.md")).toContain("Night mode");
    expect(run.stdout).toContain(
      `Kept a person's edits in ${shown("changelog.md")}\n    Still uses the old name “Add dark mode”, now “Night mode”`,
    );
    expect(run.stderr).toContain(
      "warning: changelog.md was edited by a person and still uses the old name of 1 item: “Add dark mode”, now “Night mode”.",
    );
    const json = JSON.parse((await rulesOnly(dir, ["--json"])).stdout) as {
      editedFiles: { file: string; renamed: { from: string; to: string }[] }[];
      itemRenames: { applied: { title: string; from?: string; fields: string[] }[] };
    };
    expect(json.editedFiles).toMatchObject([
      { file: shown("changelog.md"), renamed: [{ from: "Add dark mode", to: "Night mode" }] },
    ]);
    expect(json.itemRenames.applied).toMatchObject([
      { title: "Night mode", from: "Add dark mode", fields: ["title"] },
    ]);
  });
});

describe("item edit, what it refuses", () => {
  it("refuses a title two items share, an item that is not listed, and one that is not there", async () => {
    const { dir, commit } = await pebble();
    await commit("feat: add dark mode");
    await rulesOnly(dir);
    const twice = await item(dir, ["edit", "Add dark mode", "--title", "Night mode"]);
    expect(twice.code).toBe(ExitCode.Unexpected);
    expect(twice.stderr).toContain("2 items have that title. Name the item by its number or id.");

    const missing = await item(dir, ["edit", "9", "--title", "Night mode"]);
    expect(missing.code).toBe(ExitCode.Unexpected);
    expect(missing.stderr).toContain("No item has that number, id or title.");

    // An item for another audience is not listed on its own.
    const bundle = await manifest(dir);
    const hidden = bundle.items.find((entry) => entry.title.startsWith("Let screen readers"));
    if (hidden !== undefined) hidden.audience = "internal";
    await writeFile(at(dir, "release.json"), `${JSON.stringify(bundle, null, 2)}\n`);
    const unlisted = await item(dir, ["edit", hidden?.id ?? "", "--title", "Read aloud"]);
    expect(unlisted.code).toBe(ExitCode.Unexpected);
    expect(unlisted.stderr).toContain("is not listed on its own");
    expect(await renames(dir)).toEqual([]);
  });

  it("refuses a roundup folder", async () => {
    const { dir } = await pebble();
    await rulesOnly(dir);
    const roundup = join(dir, "releases", "roundups", "spring");
    await mkdir(roundup, { recursive: true });
    await writeFile(join(roundup, "roundup.json"), "{}\n");
    const edit = await item(dir, ["edit", "1", "--title", "Night mode", "--bundle", roundup]);
    expect(edit.code).toBe(ExitCode.Unexpected);
    expect(edit.stderr).toContain("A roundup has no items of its own");
  });

  it("refuses text that cannot be a title or a summary, without repeating it", async () => {
    const { dir } = await pebble();
    await rulesOnly(dir);
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const cases: [string[], string][] = [
      [["--title", "Night mode\nfor everyone"], "A title is one line."],
      [["--title", "N".repeat(121)], "A title is at most 120 characters"],
      [["--summary", "s".repeat(601)], "A summary is at most 600 characters"],
      [["--title", `Night mode ${secret}`], "cannot hold text shaped like a credential"],
      [["--title", "Night\u001b[2J mode"], "cannot hold control characters"],
      [["--title", "   "], "cannot be empty"],
    ];
    for (const [flags, message] of cases) {
      const edit = await item(dir, ["edit", "1", ...flags]);
      expect(edit.code).toBe(ExitCode.Unexpected);
      expect(edit.stderr).toContain(message);
      expect(edit.stderr).not.toContain(secret);
      expect(edit.stderr).not.toContain("for everyone");
      expect(edit.stdout).toBe("");
    }
    expect(await renames(dir)).toEqual([]);
  });

  it("never prints a rename written into release.json that would be refused", async () => {
    const { dir } = await pebble();
    await rulesOnly(dir);
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const raw = await manifest(dir);
    const first = raw.items[0];
    const overrides = [
      { kind: "item", itemId: first?.id, changeIds: ["x"], title: `Key ${secret}` },
      { kind: "item", itemId: first?.id, changeIds: ["y"], title: `Other ${secret}` },
    ];
    await writeFile(at(dir, "release.json"), JSON.stringify({ ...raw, overrides }));
    for (const args of [["list"], ["list", "--json"], ["edit", "1", "--clear", "--json"]]) {
      const out = await item(dir, args);
      expect(out.code).toBe(ExitCode.Ok);
      expect(out.stderr).toContain("2 item renames in release.json are left out");
      expect(out.stdout + out.stderr).not.toContain(secret);
    }
  });

  it("says to add a config path it cannot print into the command", async () => {
    const { dir } = await pebble();
    await writeFile(join(dir, "my config.yaml"), CONFIG);
    await rulesOnly(dir, ["--config", "my config.yaml"]);
    const edit = await item(dir, [
      "edit",
      "1",
      "--title",
      "Night mode",
      "--config",
      "my config.yaml",
    ]);
    expect(edit.code).toBe(ExitCode.Ok);
    expect(edit.stdout).not.toContain("my config.yaml");
    expect(edit.stdout).toContain("Add --config with your config file");
    const json = JSON.parse(
      (
        await item(dir, [
          "edit",
          "1",
          "--summary",
          "Easy on the eyes.",
          "--config",
          "my config.yaml",
          "--json",
        ])
      ).stdout,
    );
    expect(json.command).not.toContain("config");
    expect(json.needsConfig).toBe(true);
  });

  it("offers no run for a bundle outside the folder generate writes", async () => {
    const { dir } = await pebble();
    await rulesOnly(dir);
    const kept = join(dir, "archives", VERSION);
    await cp(join(dir, "releases", VERSION), kept, { recursive: true });
    const edit = await item(dir, ["edit", "1", "--title", "Night mode", "--bundle", kept]);
    expect(edit.code).toBe(ExitCode.Ok);
    expect(edit.stdout).not.toContain("justshipped generate ");
    expect(edit.stdout).toContain('This bundle is not where "justshipped generate" writes');
    const json = JSON.parse(
      (await item(dir, ["edit", "1", "--title", "Dark theme", "--bundle", kept, "--json"])).stdout,
    );
    expect(json.command).toBeNull();
    // The bundle generate writes is still offered its run.
    const here = await item(dir, ["edit", "1", "--title", "Night mode"]);
    expect(here.stdout).toContain("To write the pieces again:\n  justshipped generate ");
  });

  it("needs one item, and either words or --clear", async () => {
    const { dir } = await pebble();
    await rulesOnly(dir);
    const cases: [string[], string][] = [
      [["edit"], "Name the item to edit"],
      [["edit", "1", "2", "--title", "Night mode"], "Name one item."],
      [["edit", "1"], "Give --title, --summary or both, or --clear"],
      [["edit", "1", "--clear", "--title", "Night mode"], "not both"],
      [["rename", "1"], "Unknown command"],
    ];
    for (const [args, message] of cases) {
      const result = await item(dir, args);
      expect(result.code).toBe(ExitCode.Unexpected);
      expect(result.stderr).toContain(message);
    }
  });
});

describe("--item-renames and review.item_renames", () => {
  it("mark keeps the tool's words and says so; rewrite applies the rename", async () => {
    const { dir } = await pebble();
    await rulesOnly(dir);
    await item(dir, ["edit", "1", "--title", "Night mode"]);

    const marked = await rulesOnly(dir, ["--item-renames", "mark", "--json"]);
    expect(marked.code).toBe(0);
    const json = JSON.parse(marked.stdout) as {
      warnings: string[];
      itemRenames: { applied: unknown[]; notApplied: { title: string }[] };
    };
    expect(json.itemRenames.applied).toEqual([]);
    expect(json.itemRenames.notApplied).toMatchObject([{ title: "Night mode" }]);
    expect(json.warnings.join("\n")).toContain(
      '1 item rename is on record and not applied (review.item_renames is "mark"): “Night mode”',
    );
    expect(await read(dir, "changelog.md")).toContain("- Add dark mode");
    expect(await read(dir, "social/bluesky.md")).not.toContain("Night mode");
    expect(await renames(dir)).toMatchObject([{ title: "Night mode" }]);

    const rewritten = await rulesOnly(dir, ["--item-renames", "rewrite"]);
    expect(rewritten.stdout).toContain("Renamed by a person: “Night mode” (was “Add dark mode”)");
    expect(await read(dir, "changelog.md")).toContain("- Night mode");
  });

  it("with the setting on mark, a plain run marks and the edit offers the run that rewrites", async () => {
    const { dir } = await pebble(MARK_CONFIG);
    await rulesOnly(dir);
    const edit = await item(dir, ["edit", "1", "--title", "Night mode"]);
    expect(edit.stdout).toContain(
      "They are written with your words only by a run with --item-renames rewrite (review.item_renames is mark):",
    );
    expect(edit.stdout).toMatch(
      /justshipped generate \S+ --version 1\.2\.0 --no-ai --item-renames rewrite\n$/,
    );

    const plain = await rulesOnly(dir);
    expect(plain.stderr).toContain("on record and not applied");
    expect(plain.stdout).not.toContain("Renamed by a person");
    expect(await read(dir, "changelog.md")).toContain("- Add dark mode");
    const check = JSON.parse((await cli(dir, ["check", "--json"])).stdout) as {
      findings: { id: string }[];
    };
    expect(check.findings.map((finding) => finding.id)).toContain("item-rename-not-applied");

    await rulesOnly(dir, ["--item-renames", "rewrite"]);
    expect(await read(dir, "changelog.md")).toContain("- Night mode");
  });

  it("refuses a value it does not know", async () => {
    const { dir } = await pebble();
    const run = await rulesOnly(dir, ["--item-renames", "both"]);
    expect(run.code).toBe(ExitCode.Unexpected);
    expect(run.stderr).toContain("--item-renames must be rewrite or mark");
  });
});

function block<T>(prompt: string, name: string): T | undefined {
  const open = `<data name="${name}">\n`;
  const start = prompt.indexOf(open);
  if (start < 0) return undefined;
  const end = prompt.indexOf("\n</data>", start + open.length - 1);
  return JSON.parse(prompt.slice(start + open.length, end)) as T;
}

interface PromptItem {
  id: string;
  changes: { title: string }[];
}

/** A deterministic model: one item per change, always titled from its commit. */
function respond(req: ModelRequest<unknown>): FakeReply {
  const first = req.prompt.slice(0, req.prompt.indexOf("\n"));
  if (first.startsWith("Classify each change")) {
    const changes = block<{ id: string; type?: string }[]>(req.prompt, "changes") ?? [];
    return {
      object: {
        classifications: changes.map((change) => ({
          id: change.id,
          audience: "public",
          kind: change.type === "feat" ? "new" : "fixed",
          importance: change.type === "feat" ? 4 : 3,
          reason: "People who use Pebble can notice this change.",
        })),
      },
    };
  }
  if (first.startsWith("Group the changes")) {
    const changes =
      block<{ id: string; kind?: string; importance?: number }[]>(req.prompt, "changes") ?? [];
    return {
      object: {
        groups: changes.map((change) => ({
          changeIds: [change.id],
          kind: change.kind === "other" ? "improved" : (change.kind ?? "improved"),
          importance: change.importance ?? 1,
        })),
      },
    };
  }
  if (first === "Output: item titles and summaries") {
    const items = block<PromptItem[]>(req.prompt, "items") ?? [];
    return {
      object: {
        items: items.map((entry) => {
          const subject = entry.changes[0]?.title ?? "feat: a change";
          const words = subject.slice(subject.indexOf(": ") + 2);
          const title = words.charAt(0).toUpperCase() + words.slice(1);
          return { id: entry.id, title, summary: "Now in Pebble." };
        }),
      },
    };
  }
  if (first.startsWith("Check each sentence")) {
    const sentences = block<{ id: string }[]>(req.prompt, "sentences") ?? [];
    return {
      object: {
        sentences: sentences.map(({ id }) => ({ id, supported: true, changes: [], reason: "" })),
      },
    };
  }
  const titles = (block<{ title: string }[]>(req.prompt, "items") ?? []).map(
    (entry) => entry.title,
  );
  return { text: `New in Pebble: ${titles.join("; ")}.` };
}

function withModel(): RunEnv {
  return {
    getEnv: (name) => (name === KEY_ENV.anthropic ? "placeholder" : undefined),
    models: [{ ...fakeModel(respond), id: "ai-sdk" }],
  };
}

describe("item edit on a bundle a model wrote", () => {
  it("offers a run with the model, and that run writes the person's title everywhere", async () => {
    const { dir } = await pebble(AI_CONFIG);
    expect((await generate(dir, [], withModel())).code).toBe(0);
    expect(await read(dir, "social/bluesky.md")).toContain("Add dark mode");

    const edit = await item(dir, ["edit", "1", "--title", "Night mode"]);
    expect(edit.code).toBe(0);
    expect(edit.stdout).toMatch(/justshipped generate \S+ --version 1\.2\.0\n$/);
    expect(edit.stdout).not.toContain("--no-ai");

    const run = await generate(dir, [], withModel());
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("Renamed by a person: “Night mode” (was “Add dark mode”)");
    for (const file of ["changelog.md", "social/bluesky.md"]) {
      const text = await read(dir, file);
      expect(text).toContain("Night mode");
      expect(text).not.toContain("Add dark mode");
    }
  });
});
