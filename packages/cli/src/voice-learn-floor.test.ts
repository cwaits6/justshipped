// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCode, writeBundle } from "@justshipped/core";
import { fakeModel } from "@justshipped/core/testing";
import { type Override, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "./run";

const REPLY = {
  tone: ["Warm and plain."],
  words_to_use: ["in one look"],
  words_to_avoid: ["right away", "archive", "Pebble"],
  length: [],
  structure: [],
};

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "justshipped-voice-"));
});
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

async function config(extra = ""): Promise<void> {
  await writeFile(join(cwd, "justshipped.config.yaml"), `app:\n  name: Pebble\n${extra}`);
}

/** A Pebble bundle with `edits` edited files, one item titled "Archive old habits". */
async function bundleWithEdits(edits: number): Promise<void> {
  const dir = join(cwd, "releases", "1.2.0");
  const overrides: Override[] = Array.from({ length: edits }, (_, i) => ({
    kind: "text",
    target: `social/post-${i}.md`,
    value: `Your week, in one look ${i}.\n`,
    generated: `See how the week went at a glance ${i}.\n`,
  }));
  const bundle = ReleaseBundle.parse({
    schemaVersion: 1,
    app: "Pebble",
    version: "1.2.0",
    range: { from: "v1.1.0", to: "v1.2.0" },
    generatedAt: "2026-05-01T12:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [
      {
        id: "commit:aaa1",
        source: "git",
        title: "feat: archive old habits",
        folded: false,
        classification: {
          audience: "public",
          kind: "new",
          importance: 3,
          decidedBy: "rule",
          reason: "A feature.",
        },
      },
    ],
    items: [
      {
        id: "i1",
        title: "Archive old habits",
        summary: "Old habits move out of the way.",
        kind: "new",
        importance: 3,
        audience: "public",
        changeIds: ["commit:aaa1"],
      },
    ],
    genericLine: null,
    outputs: { changelog: { path: "changelog.md" } },
    overrides,
  });
  const files: Record<string, string> = { "changelog.md": "## New\n\n- Archive old habits\n" };
  for (const o of overrides) if (o.kind === "text") files[o.target] = o.generated ?? "";
  await writeBundle(dir, bundle, files);
  for (const o of overrides) if (o.kind === "text") await writeFile(join(dir, o.target), o.value);
}

async function learn(args: string[] = []) {
  const model = { ...fakeModel(() => ({ object: REPLY })), id: "ai-sdk" };
  const result = await run(["voice", "learn", ...args], {
    cwd,
    now: () => new Date("2026-05-04T12:00:00.000Z"),
    fetch: () => Promise.reject(new Error("no network in tests")),
    getEnv: (name) => (name === "ANTHROPIC_API_KEY" ? "placeholder" : undefined),
    models: [model],
  });
  return { ...result, calls: model.calls };
}

describe("voice learn", () => {
  it("says there are too few edits below the default floor of 5, and calls no model", async () => {
    await config();
    await bundleWithEdits(4);
    const result = await learn();
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(
      "Too few edits to learn from yet: 4 edits found, at least 5 needed",
    );
    expect(result.calls).toHaveLength(0);
  });

  it("proposes at the floor the config sets", async () => {
    await config("voice:\n  learn_min_edits: 2\n");
    await bundleWithEdits(2);
    const result = await learn();
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.calls).toHaveLength(1);
    expect(result.stderr).toContain("Learned from 2 edits.");
  });

  it("takes --min-edits over the config for one run", async () => {
    await config("voice:\n  learn_min_edits: 10\n");
    await bundleWithEdits(1);
    expect((await learn()).calls).toHaveLength(0);
    const once = await learn(["--min-edits", "1"]);
    expect(once.calls).toHaveLength(1);
    expect(once.stdout).toContain("# Voice profile");
  });

  it.each(["0", "abc", "1.5", "1001"])("refuses --min-edits %s", async (value) => {
    await config();
    const result = await learn(["--min-edits", value]);
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stderr).toContain("--min-edits takes a whole number from 1 to 1000");
  });

  it("never proposes avoiding the app's name or a word in an item's title", async () => {
    await config();
    await bundleWithEdits(5);
    const result = await learn();
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toContain("- right away");
    expect(result.stdout).not.toMatch(/^- archive$/im);
    expect(result.stdout).not.toMatch(/^- Pebble$/m);
    expect(result.stderr).toContain("2 words to avoid were left out");
    // The titles are used only to filter: they are not sent to the model.
    expect(result.calls[0]?.prompt).not.toContain("Archive old habits");
  });
});
