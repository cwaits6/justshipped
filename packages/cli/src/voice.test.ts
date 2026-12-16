// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readBundle } from "@justshipped/core";
import {
  buildFixtureRepo,
  type FakeReply,
  type FixtureRepo,
  fakeModel,
} from "@justshipped/core/testing";
import type { ModelRequest } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunEnv, run } from "./run";

const NOW = new Date("2026-05-04T12:00:00.000Z");
const KEY = (name: string) => (name === "ANTHROPIC_API_KEY" ? "placeholder" : undefined);
const PROFILE_FILE = "justshipped.voice.md";
// One edit is all this fixture has: the floor is lowered to it.
const CONFIG = "app:\n  name: Pebble\nvoice:\n  learn_min_edits: 1\n";

const REPLY = {
  tone: ["Warm and plain."],
  words_to_use: ["in a blink"],
  words_to_avoid: ["faster"],
  length: ["One short line per item."],
  structure: [],
};

/** The prompt with every data block cut out: what the model could read as instructions. */
const outsideData = (prompt: string) =>
  prompt.replace(/<data name="[a-z_-]+">\n[\s\S]*?\n<\/data>/g, "");

function cli(cwd: string, args: string[], env: Partial<RunEnv> = {}) {
  return run(args, {
    cwd,
    now: () => NOW,
    fetch: () => Promise.reject(new Error("no network in tests")),
    getEnv: () => undefined,
    renderer: null,
    ...env,
  });
}

function learner(reply: (req: ModelRequest<unknown>) => FakeReply = () => ({ object: REPLY })) {
  return { ...fakeModel(reply), id: "ai-sdk" };
}

let repo: FixtureRepo;
let changelog: string;
let before: string;
let edited: string;

// Builds a git repo and runs generate twice: seconds on a loaded machine.
beforeAll(async () => {
  repo = await buildFixtureRepo("squash-merge");
  await writeFile(join(repo.dir, "justshipped.config.yaml"), CONFIG);
  expect((await cli(repo.dir, ["generate", "--no-ai"])).code).toBe(0);
  const [version] = await readdir(join(repo.dir, "releases"));
  changelog = join(repo.dir, "releases", version ?? "", "changelog.md");
  before = await readFile(changelog, "utf8");
  edited = before.replace(/^- (.+)$/m, "- $1, in a blink");
  expect(edited).not.toBe(before);
  // A person's edit in any editor, found by the next run.
  await writeFile(changelog, edited);
  expect((await cli(repo.dir, ["generate", "--no-ai"])).code).toBe(0);
}, 60_000);

afterAll(async () => {
  await repo?.cleanup();
});

describe("justshipped voice learn", () => {
  it("keeps the text an edit replaced in release.json", async () => {
    const bundle = await readBundle(join(changelog, ".."));
    expect(bundle.overrides).toEqual([
      {
        kind: "text",
        target: "changelog.md",
        value: edited,
        generated: before,
        covers: expect.any(Array),
      },
    ]);
  });

  it("sends the pairs to the model in data blocks and prints a proposal, writing nothing", async () => {
    const model = learner();
    const result = await cli(repo.dir, ["voice", "learn"], { getEnv: KEY, models: [model] });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("# Voice profile");
    expect(result.stdout).toContain("- in a blink");
    expect(result.stderr).toContain("Learned from 1 edit.");
    expect(result.stderr).toContain("Nothing was saved");
    expect(existsSync(join(repo.dir, PROFILE_FILE))).toBe(false);

    expect(model.calls).toHaveLength(1);
    const prompt = model.calls[0]?.prompt ?? "";
    const edits = /<data name="edits">\n([\s\S]*?)\n<\/data>/.exec(prompt)?.[1];
    expect(JSON.parse(edits ?? "null")).toEqual([{ file: "changelog.md", before, after: edited }]);
    expect(outsideData(prompt)).not.toContain("in a blink");
  });

  it("saves the proposal with --write", async () => {
    const result = await cli(repo.dir, ["voice", "learn", "--write"], {
      getEnv: KEY,
      models: [learner()],
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toContain(`Saved to ${PROFILE_FILE}.`);
    expect(await readFile(join(repo.dir, PROFILE_FILE), "utf8")).toBe(result.stdout);
    await rm(join(repo.dir, PROFILE_FILE));
  });

  it("does nothing with --no-ai or with no model, and says so", async () => {
    const model = learner();
    const off = await cli(repo.dir, ["voice", "learn", "--no-ai", "--write"], {
      getEnv: KEY,
      models: [model],
    });
    expect(off).toMatchObject({ code: 0, stdout: "" });
    expect(off.stderr).toContain("needs an AI model");
    const none = await cli(repo.dir, ["voice", "learn", "--write"], { models: [model] });
    expect(none).toMatchObject({ code: 0, stdout: "" });
    expect(none.stderr).toContain("none is set up");
    expect(model.calls).toHaveLength(0);
    expect(existsSync(join(repo.dir, PROFILE_FILE))).toBe(false);
  });

  it("refuses an unknown subcommand and a --since with no bundle", async () => {
    expect((await cli(repo.dir, ["voice", "forget"])).code).toBe(1);
    const since = await cli(repo.dir, ["voice", "learn", "--since", "0.0.1"], {
      getEnv: KEY,
      models: [learner()],
    });
    expect(since.code).toBe(1);
    expect(since.stderr).toContain("no bundle for version");
  });
});

describe("the voice profile in generate", () => {
  /** A model that records each prompt and fails, so every stage after it runs by rules. */
  const recorder = () =>
    learner(() => {
      throw new Error("unavailable");
    });
  const writingPrompts = (model: ReturnType<typeof recorder>) =>
    model.calls
      .map((call) => call.prompt)
      .filter((prompt) => prompt.includes('<data name="voice">'));

  it("puts the profile in the write prompt outside the data blocks", async () => {
    const profile = "# Voice profile\n\n## Tone\n\n- Warm and plain.";
    await writeFile(join(repo.dir, PROFILE_FILE), `${profile}\n`);
    try {
      const model = recorder();
      const result = await cli(repo.dir, ["generate", "--dry-run=full", "--allow-rules-fallback"], {
        getEnv: KEY,
        models: [model],
      });
      expect(result.code).toBe(0);
      const prompts = writingPrompts(model);
      expect(prompts.length).toBeGreaterThan(0);
      for (const prompt of prompts) {
        expect(outsideData(prompt)).toContain(`--- voice profile ---\n${profile}\n`);
      }
    } finally {
      await rm(join(repo.dir, PROFILE_FILE), { force: true });
    }
  });

  it("changes nothing when the file is missing", async () => {
    const model = recorder();
    const result = await cli(repo.dir, ["generate", "--dry-run=full", "--allow-rules-fallback"], {
      getEnv: KEY,
      models: [model],
    });
    expect(result.code).toBe(0);
    expect(result.stderr).not.toContain("voice profile");
    expect(writingPrompts(model).length).toBeGreaterThan(0);
    for (const prompt of model.calls) expect(prompt.prompt).not.toContain("voice profile");
  });

  it("refuses an oversize or credential-shaped profile with a warning", async () => {
    for (const [text, why] of [
      [`- ${"Short. ".repeat(700)}`, "larger than 4 KB"],
      [`- Sign with ghp_${"A1b2C3d4".repeat(4)}`, "shaped like a secret"],
    ] as const) {
      await writeFile(join(repo.dir, PROFILE_FILE), text);
      const model = recorder();
      const result = await cli(repo.dir, ["generate", "--dry-run=full", "--allow-rules-fallback"], {
        getEnv: KEY,
        models: [model],
      });
      expect(result.code, why).toBe(0);
      expect(result.stderr, why).toContain(`The voice profile "${PROFILE_FILE}" was not used: `);
      expect(result.stderr, why).toContain(why);
      for (const call of model.calls) expect(call.prompt, why).not.toContain("voice profile");
    }
    await rm(join(repo.dir, PROFILE_FILE), { force: true });
  });

  it("refuses a profile outside the repo with a warning", async () => {
    await writeFile(
      join(repo.dir, "justshipped.config.yaml"),
      "app:\n  name: Pebble\nvoice:\n  profile: ../voice.md\n",
    );
    try {
      const result = await cli(repo.dir, ["generate", "--dry-run=full", "--allow-rules-fallback"], {
        getEnv: KEY,
        models: [recorder()],
      });
      expect(result.code).toBe(0);
      expect(result.stderr).toContain("must be relative and inside the repo");
    } finally {
      await writeFile(join(repo.dir, "justshipped.config.yaml"), CONFIG);
    }
  });
});
