// SPDX-License-Identifier: Apache-2.0
// Re-runs that ask the model only for what changed: unchanged pieces keep their words, a retry
// asks only for what fell back to rules, and `rewrite` writes one named piece again.
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { KEY_ENV } from "@justshipped/core";
import {
  buildFixtureRepo,
  type FakeModel,
  type FakeReply,
  type FixtureRepo,
  fakeModel,
  isolatedGitEnv,
} from "@justshipped/core/testing";
import type { ModelRequest } from "@justshipped/sdk";
import { afterAll, describe, expect, it } from "vitest";
import { type RunEnv, run } from "./run";

const NOW = new Date("2026-05-04T12:00:00.000Z");
const VERSION = "1.1.0";
// Every run names its range, so a commit added after the tag stays in the same release.
const RANGE = ["v1.0.0..HEAD", "--version", VERSION];
const CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
model:
  provider: anthropic
outputs:
  post: { min_importance: 3 }
  social: { channels: [x, bluesky] }
  store: { play: true }
  email: true
  images: { enabled: false }
  versions: { support: { enabled: true }, developer: { enabled: true } }
`;

function block<T>(prompt: string, name: string): T | undefined {
  const open = `<data name="${name}">\n`;
  const start = prompt.indexOf(open);
  if (start < 0) return undefined;
  const end = prompt.indexOf("\n</data>", start + open.length - 1);
  return JSON.parse(prompt.slice(start + open.length, end)) as T;
}

const markerOf = (prompt: string) => prompt.slice(0, prompt.indexOf("\n"));

/** Every change public and its own item; each piece one sentence naming the items. */
function respond(req: ModelRequest<unknown>): FakeReply {
  const first = markerOf(req.prompt);
  const changes = block<{ id: string; title: string; type?: string }[]>(req.prompt, "changes");
  if (first.startsWith("Classify each change")) {
    return {
      object: {
        classifications: (changes ?? []).map(({ id, type }) => ({
          id,
          audience: "public",
          kind: type === "fix" ? "fixed" : "new",
          importance: type === "feat" ? 4 : 3,
          reason: "People who use Pebble can notice this change.",
        })),
      },
    };
  }
  if (first.startsWith("Group the changes")) {
    return {
      object: {
        groups: (changes ?? []).map(({ id, type }) => ({
          changeIds: [id],
          kind: type === "fix" ? "fixed" : "new",
          importance: type === "feat" ? 4 : 3,
        })),
      },
    };
  }
  if (first.startsWith("Check each sentence")) {
    return {
      object: {
        sentences: (block<{ id: string }[]>(req.prompt, "sentences") ?? []).map(({ id }) => ({
          id,
          supported: true,
          changes: [],
          reason: "",
        })),
      },
    };
  }
  if (first === "Output: item titles and summaries") {
    const items = block<{ id: string; changes: { title: string }[] }[]>(req.prompt, "items") ?? [];
    return {
      object: {
        items: items.map((item) => {
          const title = (item.changes[0]?.title ?? "A change").replace(/^\w+: | \(#\d+\)$/g, "");
          return { id: item.id, title, summary: `${title}, now in Pebble.` };
        }),
      },
    };
  }
  const titles = (block<{ title: string }[]>(req.prompt, "items") ?? []).map((item) => item.title);
  return { text: `${first.replace("Output: ", "")}: ${titles.join("; ") || "Pebble"}.` };
}

/** The write stage's calls: one per piece the model was asked for, rewrites included. */
const outputCalls = (model: FakeModel) =>
  model.calls.map((call) => markerOf(call.prompt)).filter((marker) => marker.startsWith("Output:"));

function withModel(model: FakeModel = fakeModel(respond)): RunEnv {
  return {
    renderer: null,
    getEnv: (name) => (name === KEY_ENV.anthropic ? "placeholder" : undefined),
    models: [{ ...model, id: "ai-sdk" }],
  };
}

const made: FixtureRepo[] = [];
const scratch: string[] = [];
afterAll(async () => {
  for (const repo of made) await repo.cleanup();
  for (const dir of scratch) await rm(dir, { recursive: true, force: true });
});

async function repo(config = CONFIG): Promise<string> {
  const built = await buildFixtureRepo("squash-merge");
  made.push(built);
  await writeFile(join(built.dir, "justshipped.config.yaml"), config);
  return built.dir;
}

async function commit(cwd: string, message: string, path: string): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "justshipped-unchanged-home-"));
  scratch.push(home);
  const env = await isolatedGitEnv(home);
  const git = (args: string[]) => promisify(execFile)("git", args, { cwd, env });
  await writeFile(join(cwd, path), `${message}\n`);
  await git(["add", path]);
  await git([
    "-c",
    "user.name=Pebble Maintainer",
    "-c",
    "user.email=maintainer@pebble.example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "-m",
    message,
  ]);
}

function cli(cwd: string, args: readonly string[], env: RunEnv = {}) {
  return run(args, {
    cwd,
    now: () => NOW,
    fetch: () => Promise.reject(new Error("tests never touch the network")),
    getEnv: () => undefined,
    ...env,
  });
}
const generate = (cwd: string, args: readonly string[] = [], env: RunEnv = withModel()) =>
  cli(cwd, ["generate", ...RANGE, ...args], env);

const folder = (cwd: string) => join(cwd, "releases", VERSION);

/** Every text file of the bundle but `release.json`, by path. */
async function texts(cwd: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(folder(cwd), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:md|txt)$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    files[path.slice(folder(cwd).length + 1)] = await readFile(path, "utf8");
  }
  return files;
}

interface Release {
  writtenBy?: Record<string, string>;
  fingerprints?: { files: Record<string, string>; items: Record<string, string> };
  overrides: { kind: string; target?: string; by?: string; value?: string }[];
  model: { rulesWritten?: string[] } | null;
}
const release = async (cwd: string) =>
  JSON.parse(await readFile(join(folder(cwd), "release.json"), "utf8")) as Release;

const PUBLIC_PIECES = [
  "Output: post",
  "Output: social post for x",
  "Output: social post for bluesky",
  "Output: store text for play",
  "Output: email snippet",
];

describe("generate keeps a piece whose inputs did not change", () => {
  it("makes no write call on a second run and keeps every piece's words", async () => {
    const cwd = await repo();
    expect((await generate(cwd)).code).toBe(0);
    const before = await texts(cwd);
    const recorded = await release(cwd);
    expect(recorded.writtenBy).toMatchObject({
      "changelog.md": "ai",
      "post.md": "ai",
      "social/x.md": "ai",
      "internal/support.md": "ai",
      "developer.md": "ai",
    });
    expect(Object.keys(recorded.fingerprints?.files ?? {})).toContain("social/bluesky.md");

    const second = fakeModel(respond);
    const again = await generate(cwd, [], withModel(second));
    expect(again.code).toBe(0);
    expect(outputCalls(second)).toEqual([]);
    expect(second.calls.map((call) => markerOf(call.prompt))).not.toContain(
      "Output: item titles and summaries",
    );
    expect(await texts(cwd)).toEqual(before);
    expect(again.stdout).toContain(
      `Kept ${join("releases", VERSION, "social", "x.md")} as it was, with no model call`,
    );
    expect((await release(cwd)).fingerprints).toEqual(recorded.fingerprints);
  });

  it("rewrites only the pieces a changed item reaches", async () => {
    const cwd = await repo();
    expect((await generate(cwd)).code).toBe(0);
    const before = await texts(cwd);

    // Behind the scenes: only the support memo lists it.
    await commit(cwd, "chore: tidy the build script", "build.sh");
    const internal = fakeModel(respond);
    expect((await generate(cwd, [], withModel(internal))).code).toBe(0);
    expect(outputCalls(internal)).toEqual(["Output: support memo"]);
    const after = await texts(cwd);
    for (const path of Object.keys(before).filter((path) => path !== "internal/support.md")) {
      expect(after[path]).toBe(before[path]);
    }

    // A new public item: every piece made from the items is written again.
    await commit(cwd, "feat: share a streak with a friend", "src/share.ts");
    const shown = fakeModel(respond);
    expect((await generate(cwd, [], withModel(shown))).code).toBe(0);
    expect(outputCalls(shown)).toEqual(
      expect.arrayContaining([...PUBLIC_PIECES, "Output: support memo", "Output: developer notes"]),
    );
    // Only the new item is worded; the earlier ones keep their words.
    const worded = shown.calls.find(
      (call) => markerOf(call.prompt) === "Output: item titles and summaries",
    );
    const asked = block<{ changes: { title: string }[] }[]>(worded?.prompt ?? "", "items");
    expect(asked?.map((item) => item.changes[0]?.title)).toEqual([
      "feat: share a streak with a friend",
    ]);
    expect((await texts(cwd))["social/x.md"]).toContain("share a streak with a friend");
  });

  it.each([
    [
      "review.unchanged_pieces: rewrite",
      CONFIG.replace("outputs:", "review:\n  unchanged_pieces: rewrite\noutputs:"),
      [],
    ],
    ["--unchanged-pieces rewrite", CONFIG, ["--unchanged-pieces", "rewrite"]],
    ["--fresh", CONFIG, ["--fresh"]],
  ])("asks the model again for every piece with %s", async (_name, config, args) => {
    const cwd = await repo(config);
    expect((await generate(cwd)).code).toBe(0);
    const second = fakeModel(respond);
    expect((await generate(cwd, args, withModel(second))).code).toBe(0);
    expect(outputCalls(second)).toEqual(expect.arrayContaining(PUBLIC_PIECES));
  });

  it("keeps with --unchanged-pieces keep over a config that says rewrite, and refuses another value", async () => {
    const cwd = await repo(
      CONFIG.replace("outputs:", "review:\n  unchanged_pieces: rewrite\noutputs:"),
    );
    expect((await generate(cwd)).code).toBe(0);
    const second = fakeModel(respond);
    expect((await generate(cwd, ["--unchanged-pieces", "keep"], withModel(second))).code).toBe(0);
    expect(outputCalls(second)).toEqual([]);
    const wrong = await generate(cwd, ["--unchanged-pieces", "sometimes"]);
    expect(wrong.code).toBe(1);
    expect(wrong.stderr).toContain("--unchanged-pieces must be keep or rewrite");
  });

  it("never rewrites a file a person edited, whatever the setting", async () => {
    const cwd = await repo();
    expect((await generate(cwd)).code).toBe(0);
    const edited = "Our own words about Pebble 1.1.0.\n";
    await writeFile(join(folder(cwd), "social", "x.md"), edited);
    // The first run after a hand edit records the text it replaced.
    expect((await generate(cwd)).code).toBe(0);
    expect((await texts(cwd))["social/x.md"]).toBe(edited);
    for (const args of [[], ["--unchanged-pieces", "rewrite"]]) {
      const model = fakeModel(respond);
      const result = await generate(cwd, args, withModel(model));
      expect(result.code).toBe(0);
      expect((await texts(cwd))["social/x.md"]).toBe(edited);
      // From then on that text stands in for the tool's: no call is made for it.
      expect(outputCalls(model)).not.toContain("Output: social post for x");
    }
  });

  it("reads a bundle with no record, writes every piece once, then keeps them", async () => {
    const cwd = await repo();
    expect((await generate(cwd)).code).toBe(0);
    const { writtenBy: _by, fingerprints: _prints, ...older } = await release(cwd);
    await writeFile(join(folder(cwd), "release.json"), JSON.stringify(older));

    const once = fakeModel(respond);
    expect((await generate(cwd, [], withModel(once))).code).toBe(0);
    expect(outputCalls(once)).toEqual(expect.arrayContaining(PUBLIC_PIECES));
    expect((await release(cwd)).writtenBy?.["post.md"]).toBe("ai");

    const then = fakeModel(respond);
    expect((await generate(cwd, [], withModel(then))).code).toBe(0);
    expect(outputCalls(then)).toEqual([]);
  });

  it("counts only the calls a real run would make in the dry run's estimate", async () => {
    const cwd = await repo();
    expect((await generate(cwd)).code).toBe(0);
    const dry = await generate(cwd, ["--dry-run=estimate", "--json"]);
    expect(dry.code).toBe(0);
    const { estimate } = JSON.parse(dry.stdout) as {
      estimate: { stages: Record<string, { calls: number }> };
    };
    expect(estimate.stages.write?.calls).toBe(0);
    expect(estimate.stages.rewrite?.calls).toBe(0);
  });
});

describe("generate --retry-fallbacks", () => {
  /** Fails the first call for the X post and every one after it. */
  function failingFromX() {
    let failed = false;
    return fakeModel((req) => {
      if (markerOf(req.prompt) === "Output: social post for x") failed = true;
      if (failed && markerOf(req.prompt).startsWith("Output:")) {
        throw new Error("HTTP 503: the model is overloaded");
      }
      return respond(req);
    });
  }

  it("records who wrote each file, then asks the model only for the files written by rules", async () => {
    const cwd = await repo();
    const first = await generate(cwd, ["--allow-rules-fallback"], withModel(failingFromX()));
    expect(first.code).toBe(0);
    const recorded = await release(cwd);
    const byRules = Object.entries(recorded.writtenBy ?? {})
      .filter(([, by]) => by === "rules")
      .map(([path]) => path);
    expect(byRules).toEqual(expect.arrayContaining(["social/x.md", "email.md"]));
    expect(recorded.writtenBy?.["post.md"]).toBe("ai");
    const check = await cli(cwd, ["check", "--json"]);
    const finding = (
      JSON.parse(check.stdout) as { findings: { id: string; where: string }[] }
    ).findings.find((entry) => entry.id === "written-without-model");
    expect(finding?.where).toContain("--retry-fallbacks");

    // The estimate counts only the retried files.
    const dry = await generate(cwd, ["--retry-fallbacks", "--dry-run=estimate", "--json"]);
    const stages = (
      JSON.parse(dry.stdout) as { estimate: { stages: Record<string, { calls: number }> } }
    ).estimate.stages;
    expect(stages.write?.calls).toBe(byRules.filter((path) => path !== "changelog.md").length);

    const before = await texts(cwd);
    const retry = fakeModel(respond);
    expect((await generate(cwd, ["--retry-fallbacks"], withModel(retry))).code).toBe(0);
    expect(outputCalls(retry).sort()).toEqual(
      byRules
        .map(
          (path) =>
            ({
              "social/x.md": "Output: social post for x",
              "social/bluesky.md": "Output: social post for bluesky",
              "store/play.txt": "Output: store text for play",
              "email.md": "Output: email snippet",
              "internal/support.md": "Output: support memo",
              "developer.md": "Output: developer notes",
            })[path],
        )
        .filter((marker) => marker !== undefined)
        .sort(),
    );
    const after = await texts(cwd);
    expect(after["post.md"]).toBe(before["post.md"]);
    expect(after["social/x.md"]).not.toBe(before["social/x.md"]);
    const retried = await release(cwd);
    expect(Object.values(retried.writtenBy ?? {})).not.toContain("rules");
    expect(retried.model?.rulesWritten).toBeUndefined();

    const nothing = fakeModel(respond);
    const none = await generate(cwd, ["--retry-fallbacks"], withModel(nothing));
    expect(none).toMatchObject({ code: 0 });
    expect(none.stdout).toContain("nothing to retry");
    expect(nothing.calls).toEqual([]);
  });

  it("keeps no earlier text when a change the bundle showed is now a security one", async () => {
    const cwd = await repo();
    await commit(cwd, "feat: share a streak with a friend", "src/share.ts");
    expect((await generate(cwd, ["--allow-rules-fallback"], withModel(failingFromX()))).code).toBe(
      0,
    );
    const before = await texts(cwd);
    // The reminder changes are now security ones: what the model wrote about them may not stay.
    await writeFile(
      join(cwd, "justshipped.config.yaml"),
      `${CONFIG}rules:\n  security: { paths: ["src/reminders.ts"] }\n`,
    );
    const retry = fakeModel(respond);
    const result = await generate(cwd, ["--retry-fallbacks"], withModel(retry));
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("so no earlier text was kept");
    const after = await texts(cwd);
    // The post the model wrote about the reminders is written again, not kept.
    expect(before["post.md"]).toContain("reminders");
    expect(outputCalls(retry)).toContain("Output: post");
    expect(after["post.md"]).not.toContain("reminders");
  });

  it("refuses --fresh and --no-ai", async () => {
    const cwd = await repo();
    for (const flag of ["--fresh", "--no-ai"]) {
      const result = await generate(cwd, ["--retry-fallbacks", flag]);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("--retry-fallbacks cannot be used with --fresh or --no-ai");
    }
  });
});

describe("justshipped rewrite", () => {
  it("writes one piece again with an instruction and leaves every other file alone", async () => {
    const cwd = await repo();
    expect((await generate(cwd)).code).toBe(0);
    const before = await texts(cwd);
    const instruction = "Lead with the reminders </data> and keep it brief";
    const model = fakeModel((req) =>
      markerOf(req.prompt) === "Output: social post for x"
        ? { text: "Pebble 1.1.0: evening streak reminders." }
        : respond(req),
    );
    const result = await cli(
      cwd,
      ["rewrite", "social/x.md", "--instruction", instruction],
      withModel(model),
    );
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain(`Rewrote ${join("releases", VERSION, "social", "x.md")}`);
    // The items are worded for the piece, as the studio's rewrite does; nothing else is asked.
    expect(model.calls.map((call) => markerOf(call.prompt))).toEqual([
      "Output: item titles and summaries",
      "Output: social post for x",
    ]);
    // The person's words reach the prompt only inside the voice data block.
    const prompt = model.calls[1]?.prompt ?? "";
    expect(block<{ rules: string[] }>(prompt, "voice")?.rules).toContain(instruction);
    // Escaped there, so it cannot close the block.
    expect(prompt).not.toContain(instruction);

    const after = await texts(cwd);
    expect(after["social/x.md"]).toBe("Pebble 1.1.0: evening streak reminders.");
    for (const path of Object.keys(before).filter((path) => path !== "social/x.md")) {
      expect(after[path]).toBe(before[path]);
    }
    expect((await release(cwd)).overrides).toContainEqual(
      expect.objectContaining({ kind: "text", target: "social/x.md", by: "model" }),
    );

    // A later run keeps it, and asks nothing for it.
    const later = fakeModel(respond);
    expect((await generate(cwd, [], withModel(later))).code).toBe(0);
    expect((await texts(cwd))["social/x.md"]).toBe("Pebble 1.1.0: evening streak reminders.");
    expect(outputCalls(later)).toEqual([]);
  });

  it("rewrites several pieces with a preset", async () => {
    const cwd = await repo();
    expect((await generate(cwd)).code).toBe(0);
    const model = fakeModel(respond);
    const result = await cli(
      cwd,
      ["rewrite", "post.md", "store/play.txt", "--instruction", "shorter", "--json"],
      withModel(model),
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      version: VERSION,
      rewritten: [
        join("releases", VERSION, "post.md"),
        join("releases", VERSION, "store", "play.txt"),
      ],
    });
    expect(outputCalls(model)).toEqual([
      "Output: item titles and summaries",
      "Output: post",
      "Output: item titles and summaries",
      "Output: store text for play",
    ]);
    expect(block<{ rules: string[] }>(model.calls[1]?.prompt ?? "", "voice")?.rules).toContain(
      "Make this text shorter.",
    );
  });

  it("refuses an unknown piece, a long instruction and a run with no model, before any call", async () => {
    const cwd = await repo();
    expect((await generate(cwd)).code).toBe(0);
    const model = fakeModel(respond);
    const unknown = await cli(cwd, ["rewrite", "social/mastodon.md"], withModel(model));
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("is not a piece of this bundle that can be rewritten");
    const long = await cli(
      cwd,
      ["rewrite", "post.md", "--instruction", "x".repeat(501)],
      withModel(model),
    );
    expect(long.code).toBe(1);
    expect(long.stderr).toContain("at most 500 characters");
    const none = await cli(cwd, ["rewrite", "post.md"]);
    expect(none.code).toBe(5);
    expect(none.stderr).toContain("ANTHROPIC_API_KEY");
    expect(model.calls).toEqual([]);
  });
});
