// SPDX-License-Identifier: Apache-2.0
// A file a person edited is kept whole. These runs show that what it then misses is never
// silent: in the run's output, in `check`, and, on request, added to the kept changelog.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
const AI_CONFIG = `${CONFIG}  languages: [en, fr]
model:
  provider: anthropic
`;

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

interface Scratch {
  dir: string;
  commit(subject: string): Promise<void>;
  git(args: string[]): Promise<string>;
}

/** A scratch Pebble repository: one release tagged, then dark mode and a fix on top. */
async function pebble(config = CONFIG): Promise<Scratch> {
  const root = await mkdtemp(join(tmpdir(), "justshipped-edited-"));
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
  return { dir, commit, git };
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

const at = (cwd: string, file: string) => join(cwd, "releases", VERSION, file);
const read = (cwd: string, file: string) => readFile(at(cwd, file), "utf8");
const shown = (file: string) => join("releases", VERSION, file);

/** Replaces text in a bundle file, as a person editing it would. Returns the new text. */
async function edit(cwd: string, file: string, from: string, to: string): Promise<string> {
  const before = await read(cwd, file);
  const after = before.replace(from, to);
  expect(after).not.toBe(before);
  await writeFile(at(cwd, file), after);
  return after;
}

interface GenerateJson {
  files: string[];
  kept: string[];
  warnings: string[];
  editedFiles: {
    file: string;
    missing: string[];
    gone: string[];
    goneNotNamed: number;
    appended: string[];
  }[];
}

interface CheckJson {
  ready: boolean;
  findings: { id: string; severity: string; message: string; where: string }[];
}

describe("an item merged after a person edited a file, rules only", () => {
  it("says which items each kept file does not mention, and leaves the files alone", async () => {
    const { dir, commit } = await pebble();
    expect((await rulesOnly(dir)).code).toBe(0);
    const changelog = await edit(dir, "changelog.md", "- Add dark mode", "- Dark mode is here");
    const post = "Dark mode has landed in Pebble.\n";
    await writeFile(at(dir, "social/bluesky.md"), post);
    // A terminal escape in a commit subject must not reach the terminal.
    await commit("feat: export habits\u001b[2J to CSV");

    const again = await rulesOnly(dir);
    expect(again.code).toBe(0);
    expect(await read(dir, "changelog.md")).toBe(changelog);
    expect(await read(dir, "social/bluesky.md")).toBe(post);
    for (const file of ["changelog.md", "social/bluesky.md"]) {
      expect(again.stdout).toContain(
        `Kept a person's edits in ${shown(file)}\n    Does not mention: “Export habits [2J to CSV”`,
      );
      // A kept file was not written: it has no check mark of its own.
      expect(again.stdout).not.toMatch(
        new RegExp(`^\\S+ ${shown(file).replace(".", "\\.")}$`, "m"),
      );
    }
    expect(again.stdout).toMatch(
      new RegExp(`^\\S+ ${shown("release.json").replace(".", "\\.")}$`, "m"),
    );
    expect(again.stdout + again.stderr).not.toContain("\u001b");
    expect(again.stderr).toContain(
      "warning: changelog.md was edited by a person and does not mention 1 item that is new since the edit: “Export habits [2J to CSV”. Add what is missing by hand, or run with --edited-files append.",
    );
    expect(again.stderr).toContain("warning: social/bluesky.md was edited by a person");

    const json = JSON.parse((await rulesOnly(dir, ["--json"])).stdout) as GenerateJson;
    expect(json.editedFiles).toEqual(
      ["changelog.md", "social/bluesky.md"].map((file) => ({
        file: shown(file),
        missing: ["Export habits [2J to CSV"],
        gone: [],
        goneNotNamed: 0,
        appended: [],
        renamed: [],
      })),
    );
    // `files` and `kept` are as before: a script reading them sees no change.
    expect(json.files).toContain(shown("changelog.md"));
    expect(json.kept).toEqual([shown("changelog.md"), shown("social/bluesky.md")]);

    // A dry run says the same and lists no kept file among those it would write.
    const dry = await rulesOnly(dir, ["--dry-run"]);
    expect(dry.stdout).not.toContain(`  ${shown("changelog.md")}\n`);
    expect(dry.stdout).toContain("    Does not mention: “Export habits [2J to CSV”");
  });

  it("records which items the kept file covers, and keeps the record across runs", async () => {
    const { dir, commit } = await pebble();
    await rulesOnly(dir);
    await edit(dir, "changelog.md", "- Add dark mode", "- Dark mode is here");
    await commit("feat: export habits to CSV");
    await rulesOnly(dir);
    const covers = [
      {
        id: expect.stringMatching(/^item:/),
        title: "Add dark mode",
        changeIds: [expect.any(String)],
      },
      {
        id: expect.stringMatching(/^item:/),
        title: "Let screen readers announce streaks",
        changeIds: [expect.any(String)],
      },
    ];
    const overrides = async () =>
      JSON.parse(await read(dir, "release.json")).overrides as { covers?: unknown }[];
    expect((await overrides()).map((override) => override.covers)).toEqual([covers]);
    await rulesOnly(dir);
    expect((await overrides()).map((override) => override.covers)).toEqual([covers]);
  });

  it("gives check a finding for it: a warning, and an error with --strict", async () => {
    const { dir, commit } = await pebble();
    await rulesOnly(dir);
    expect(JSON.parse((await cli(dir, ["check", "--json"])).stdout)).toMatchObject({
      findings: [],
    });
    await edit(dir, "changelog.md", "- Add dark mode", "- Dark mode is here");
    await commit("feat: export habits to CSV");
    await rulesOnly(dir);

    const plain = await cli(dir, ["check"]);
    expect(plain.code).toBe(ExitCode.Ok);
    expect(plain.stdout).toContain(
      "! edited-file-missing-items: changelog.md was edited by a person and does not mention 1 item that is new since the edit: “Export habits to CSV”.",
    );
    const json = await cli(dir, ["check", "--json"]);
    expect(json.code).toBe(ExitCode.Ok);
    expect((JSON.parse(json.stdout) as CheckJson).findings).toEqual([
      {
        id: "edited-file-missing-items",
        severity: "warning",
        message:
          "changelog.md was edited by a person and does not mention 1 item that is new since the edit: “Export habits to CSV”.",
        where: expect.stringContaining("changelog.md: bring it up to date by hand"),
      },
    ]);

    const strict = await cli(dir, ["check", "--strict", "--json"]);
    expect(strict.code).toBe(ExitCode.NotReady);
    expect(JSON.parse(strict.stdout) as CheckJson).toMatchObject({
      ready: false,
      findings: [{ id: "edited-file-missing-items", severity: "error" }],
    });
    expect((await cli(dir, ["check", "--strict"])).stdout).toContain(
      "✗ edited-file-missing-items:",
    );
  });

  it("starts the comparison again when the person edits the file once more", async () => {
    const { dir, commit } = await pebble();
    await rulesOnly(dir);
    await edit(dir, "changelog.md", "- Add dark mode", "- Dark mode is here");
    await commit("feat: export habits to CSV");
    expect((await rulesOnly(dir)).stdout).toContain("Does not mention");
    // The person adds the item in their own words.
    await edit(dir, "changelog.md", "- Dark mode is here", "- Dark mode is here\n- CSV export");
    const after = await rulesOnly(dir);
    expect(after.stdout).toContain(`Kept a person's edits in ${shown("changelog.md")}`);
    expect(after.stdout).not.toContain("Does not mention");
    expect((await cli(dir, ["check", "--strict"])).code).toBe(ExitCode.Ok);
  });
});

describe("an item removed or bundled into the small fixes after the edit", () => {
  it("says the kept file still mentions it", async () => {
    const { dir, git } = await pebble();
    await rulesOnly(dir);
    const changelog = await edit(dir, "changelog.md", "- Add dark mode", "- Dark mode is here");
    await rulesOnly(dir);

    // What the studio's "Bundled as small fixes" records: a person's reclassification.
    const manifest = JSON.parse(await read(dir, "release.json"));
    const fix = manifest.changes.find((change: { title: string }) =>
      change.title.startsWith("fix: let screen readers"),
    );
    manifest.overrides.push({ kind: "classification", changeId: fix.id, folded: true });
    await writeFile(at(dir, "release.json"), `${JSON.stringify(manifest, null, 2)}\n`);

    const folded = await rulesOnly(dir);
    expect(await read(dir, "changelog.md")).toBe(changelog);
    expect(folded.stdout).toContain(
      `Kept a person's edits in ${shown("changelog.md")}\n    Still mentions, no longer listed on its own: “Let screen readers announce streaks”`,
    );
    expect(folded.stderr).toContain(
      "warning: changelog.md was edited by a person and still mentions 1 item the release no longer lists on its own: “Let screen readers announce streaks”.",
    );
    const json = JSON.parse((await rulesOnly(dir, ["--json"])).stdout) as GenerateJson;
    expect(json.editedFiles).toEqual([
      {
        file: shown("changelog.md"),
        missing: [],
        gone: ["Let screen readers announce streaks"],
        goneNotNamed: 0,
        appended: [],
        renamed: [],
      },
    ]);
    const check = JSON.parse((await cli(dir, ["check", "--json"])).stdout) as CheckJson;
    expect(check.findings).toMatchObject([
      {
        id: "edited-file-missing-items",
        message: expect.stringContaining("still mentions 1 item the release no longer lists"),
      },
    ]);

    // The commit itself leaves the release: the same report.
    await git(["reset", "--quiet", "--hard", "HEAD~1"]);
    const removed = await rulesOnly(dir);
    expect(removed.stdout).toContain(
      "    Still mentions, no longer listed on its own: “Let screen readers announce streaks”",
    );
  });

  it("counts an item whose change became a security one, and stops naming it", async () => {
    const { dir } = await pebble(`${CONFIG}rules:\n  security: { labels: [] }\n`);
    await rulesOnly(dir);
    await edit(dir, "changelog.md", "- Add dark mode", "- Dark mode is here");
    await rulesOnly(dir);
    await writeFile(
      join(dir, "justshipped.config.yaml"),
      `${CONFIG}rules:\n  security: { paths: ["file-2.ts"] }\n`,
    );
    const again = await rulesOnly(dir);
    expect(again.stdout).toContain(
      "    Still mentions, no longer listed on its own: 1 not named here",
    );
    expect(again.stdout).not.toContain("“Let screen readers");
    expect(again.stderr).not.toContain("Let screen readers");
    // The record in release.json no longer holds its title either.
    const { overrides } = JSON.parse(await read(dir, "release.json"));
    expect(JSON.stringify(overrides[0].covers)).not.toContain("Let screen readers");
  });
});

describe("append mode", () => {
  it("is off by default: the kept changelog is not touched", async () => {
    const { dir, commit } = await pebble();
    await rulesOnly(dir);
    const changelog = await edit(dir, "changelog.md", "- Add dark mode", "- Dark mode is here");
    await commit("feat: export habits to CSV");
    await rulesOnly(dir);
    await rulesOnly(dir, ["--edited-files", "keep"]);
    expect(await read(dir, "changelog.md")).toBe(changelog);
  });

  for (const [how, config, args] of [
    ["the --edited-files flag", CONFIG, ["--edited-files", "append"]],
    ["review.edited_files", `${CONFIG}review:\n  edited_files: append\n`, []],
  ] as const) {
    it(`adds the new items to the kept changelog with ${how}, and names them`, async () => {
      const { dir, commit } = await pebble(config);
      await rulesOnly(dir, ["--edited-files", "keep"]);
      const changelog = await edit(dir, "changelog.md", "- Add dark mode", "- Dark mode is here");
      const post = "Dark mode has landed in Pebble.\n";
      await writeFile(at(dir, "social/bluesky.md"), post);
      await commit("feat: export habits to CSV");
      await commit("fix: keep reminders on time after a time zone change");

      const run = await rulesOnly(dir, args);
      expect(run.code).toBe(0);
      const appended = await read(dir, "changelog.md");
      expect(appended).toBe(
        changelog
          .replace("- Dark mode is here\n", "- Dark mode is here\n- Export habits to CSV\n")
          .replace(
            "- Let screen readers announce streaks\n",
            "- Let screen readers announce streaks\n- Keep reminders on time after a time zone change\n",
          ),
      );
      expect(run.stdout).toMatch(
        new RegExp(
          `^\\S+ ${shown("changelog.md").replace(".", "\\.")}: added to a person's edit: “Export habits to CSV”, “Keep reminders on time after a time zone change”$`,
          "m",
        ),
      );
      expect(run.stdout).not.toContain(`Kept a person's edits in ${shown("changelog.md")}`);
      expect(run.stderr).not.toContain("changelog.md was edited");
      // A post has no place per item: it is kept as it is, with the warning.
      expect(await read(dir, "social/bluesky.md")).toBe(post);
      expect(run.stdout).toContain(
        `Kept a person's edits in ${shown("social/bluesky.md")}\n    Does not mention: “Export habits to CSV”, “Keep reminders on time after a time zone change”`,
      );

      // The next run has nothing to add or to say about the changelog, in either mode.
      const next = await rulesOnly(dir, ["--json"]);
      expect(await read(dir, "changelog.md")).toBe(appended);
      const json = JSON.parse(next.stdout) as GenerateJson;
      expect(json.editedFiles.map((entry) => entry.file)).toEqual([shown("social/bluesky.md")]);
      expect(json.kept).toContain(shown("changelog.md"));
      const check = JSON.parse((await cli(dir, ["check", "--json"])).stdout) as CheckJson;
      expect(check.findings.map((finding) => finding.where.split(":")[0])).toEqual([
        "social/bluesky.md",
      ]);
    });
  }

  it("reports what was added in --json", async () => {
    const { dir, commit } = await pebble();
    await rulesOnly(dir);
    await edit(dir, "changelog.md", "- Add dark mode", "- Dark mode is here");
    await commit("feat: export habits to CSV");
    const json = JSON.parse(
      (await rulesOnly(dir, ["--edited-files", "append", "--json"])).stdout,
    ) as GenerateJson;
    expect(json.editedFiles).toEqual([
      {
        file: shown("changelog.md"),
        missing: [],
        gone: [],
        goneNotNamed: 0,
        appended: ["Export habits to CSV"],
        renamed: [],
      },
    ]);
  });

  it("keeps a changelog it cannot place items in as it is, with the warning", async () => {
    const { dir, commit } = await pebble();
    await rulesOnly(dir);
    const own = "Dark mode is here, and screen readers announce streaks.\n";
    await writeFile(at(dir, "changelog.md"), own);
    await commit("feat: export habits to CSV");
    const run = await rulesOnly(dir, ["--edited-files", "append"]);
    expect(await read(dir, "changelog.md")).toBe(own);
    expect(run.stdout).toContain(
      `Kept a person's edits in ${shown("changelog.md")}\n    Does not mention: “Export habits to CSV”`,
    );
    expect(run.stderr).toContain("warning: changelog.md was edited by a person");
  });

  it("refuses a value it does not know", async () => {
    const { dir } = await pebble();
    const run = await rulesOnly(dir, ["--edited-files", "merge"]);
    expect(run.code).toBe(ExitCode.Unexpected);
    expect(run.stderr).toContain("--edited-files must be keep or append");
  });
});

function block<T>(prompt: string, name: string): T | undefined {
  const open = `<data name="${name}">\n`;
  const start = prompt.indexOf(open);
  if (start < 0) return undefined;
  const end = prompt.indexOf("\n</data>", start + open.length - 1);
  return JSON.parse(prompt.slice(start + open.length, end)) as T;
}

/** A deterministic model: one item per change, titled from its commit, and a plain French. */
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
    const items = block<{ id: string; changes: { title: string }[] }[]>(req.prompt, "items") ?? [];
    return {
      object: {
        items: items.map((item) => {
          const subject = item.changes[0]?.title ?? "feat: a change";
          const words = subject.slice(subject.indexOf(": ") + 2);
          const title = words.charAt(0).toUpperCase() + words.slice(1);
          return { id: item.id, title, summary: `${title}, now in Pebble.` };
        }),
      },
    };
  }
  if (first === "Output: translation into fr") {
    const texts = block<{ key: string; text: string }[]>(req.prompt, "texts") ?? [];
    const items =
      block<{ id: string; title: string; summary: string }[]>(req.prompt, "items") ?? [];
    return {
      object: {
        texts: texts.map(({ key, text }) => ({ key, text: `FR ${text}` })),
        items: items.map((item) => ({
          id: item.id,
          title: `FR ${item.title}`,
          summary: `FR ${item.summary}`,
        })),
        images: [],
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
  const titles = (block<{ title: string }[]>(req.prompt, "items") ?? []).map((item) => item.title);
  return { text: `New in Pebble: ${titles.join("; ")}.` };
}

function withModel(): RunEnv {
  return {
    getEnv: (name) => (name === KEY_ENV.anthropic ? "placeholder" : undefined),
    models: [{ ...fakeModel(respond), id: "ai-sdk" }],
  };
}

describe("an item merged after a person edited a file, with a model", () => {
  it("reports the changelog, a translated file and a post, while the unedited pieces move on", async () => {
    const { dir, commit } = await pebble(AI_CONFIG);
    const first = await generate(dir, [], withModel());
    expect(first.code).toBe(0);
    expect(first.stdout).not.toContain("Does not mention");
    const changelog = await edit(dir, "changelog.md", "- Add dark mode", "- Dark mode is here");
    const french = "## Nouveau\n\n- Le mode sombre est là\n";
    await writeFile(at(dir, "fr/changelog.md"), french);
    await commit("feat: export habits to CSV");

    const again = await generate(dir, [], withModel());
    expect(again.code).toBe(0);
    expect(await read(dir, "changelog.md")).toBe(changelog);
    expect(await read(dir, "fr/changelog.md")).toBe(french);
    // The unedited post was written again, with the new item: the kept files are behind it.
    expect(await read(dir, "social/bluesky.md")).toContain("Export habits to CSV");
    for (const file of ["changelog.md", "fr/changelog.md"]) {
      expect(again.stdout).toContain(
        `Kept a person's edits in ${shown(file)}\n    Does not mention: “Export habits to CSV”`,
      );
      expect(again.stderr).toContain(`warning: ${file} was edited by a person`);
    }
    const check = JSON.parse((await cli(dir, ["check", "--json"])).stdout) as CheckJson;
    expect(
      check.findings
        .filter((finding) => finding.id === "edited-file-missing-items")
        .map((finding) => finding.where.split(":")[0]),
    ).toEqual(["changelog.md", "fr/changelog.md"]);
    expect((await cli(dir, ["check", "--strict"])).code).toBe(ExitCode.NotReady);
  });

  it("appends to the first language's changelog, and the translation is made from it", async () => {
    const { dir, commit } = await pebble(AI_CONFIG);
    await generate(dir, [], withModel());
    const changelog = await edit(dir, "changelog.md", "- Add dark mode", "- Dark mode is here");
    await commit("feat: export habits to CSV");

    const run = await generate(dir, ["--edited-files", "append"], withModel());
    expect(run.code).toBe(0);
    const appended = await read(dir, "changelog.md");
    expect(appended).toContain(
      "- Export habits to CSV\n\n  Export habits to CSV, now in Pebble.\n",
    );
    // Every line the person had is still there, in order.
    let from = 0;
    for (const line of changelog.split("\n")) {
      from = appended.indexOf(line, from);
      expect(from).toBeGreaterThanOrEqual(0);
      from += line.length;
    }
    expect(run.stdout).toContain("added to a person's edit: “Export habits to CSV”");
    expect(await read(dir, "fr/changelog.md")).toContain("Export habits to CSV");
    expect(JSON.parse((await cli(dir, ["check", "--json"])).stdout)).toMatchObject({
      findings: [],
    });
  });
});
