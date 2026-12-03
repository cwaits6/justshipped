// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Ctx, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeBundle } from "../bundle";
import { ExecPluginError, execPlugin } from "./index";

const TARGET = fileURLToPath(
  new URL("../../../../examples/exec-python-target/target.py", import.meta.url),
);
const hasPython = spawnSync("python3", ["--version"], { shell: false }).status === 0;
if (!hasPython) {
  console.warn("python3 is not on PATH: skipping the Python exec example round trip");
}

const pebble: ReleaseBundle = {
  schemaVersion: 1,
  app: "Pebble",
  version: "1.4.0",
  prerelease: false,
  languages: ["en"],
  range: { from: "v1.3.0", to: "v1.4.0" },
  generatedAt: "2026-11-30T12:00:00.000Z",
  generator: { name: "justshipped", version: "0.0.0" },
  model: null,
  changes: [],
  items: [],
  genericLine: null,
  securityLine: null,
  outputs: { changelog: { path: "changelog.md" }, social: [], images: [] },
  fileHashes: {},
  overrides: [],
};
const CHANGELOG = "## New\n\n- Streak reminders, so a habit never slips by unnoticed.\n";

describe.skipIf(!hasPython)("Python exec target (skipped when python3 is not on PATH)", () => {
  let root: string;
  const logged: string[] = [];
  const target = execPlugin({ kind: "target", id: "python-notes", command: ["python3", TARGET] });

  function ctx(): Ctx {
    const log = (message: string) => void logged.push(message);
    return {
      logger: { debug: log, info: log, warn: log, error: log },
      fetch: (() => Promise.reject(new Error("no network in tests"))) as unknown as typeof fetch,
      // The host passes PATH and the like through; python3 is found on PATH.
      env: (name) => process.env[name],
      cwd: root,
      signal: new AbortController().signal,
    };
  }

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "justshipped-exec-python-")));
    logged.length = 0;
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("round-trips plan and publish, writing the changelog to settings.path", async () => {
    const dir = join(root, "bundle");
    await writeBundle(dir, pebble, { "changelog.md": CHANGELOG });

    const plan = await target.plan(ctx(), { dir }, { path: "out/notes.md" });
    expect(plan).toEqual({
      summary: "Write the changelog to out/notes.md",
      actions: ["write out/notes.md"],
    });

    const published = await target.publish(ctx(), { dir }, { path: "out/notes.md" });
    const written = join(root, "out", "notes.md");
    expect(published).toEqual({ links: [], ids: { path: written } });
    expect(await readFile(written, "utf8")).toBe(CHANGELOG);
    expect(logged).toEqual(["python-notes: wrote the changelog for Pebble 1.4.0"]);
  });

  it("refuses a changelog that is a symlink to a file outside the bundle", async () => {
    const dir = join(root, "bundle");
    await writeBundle(
      dir,
      { ...pebble, outputs: { ...pebble.outputs, changelog: { path: "linked.md" } } },
      {
        "changelog.md": CHANGELOG,
      },
    );
    await writeFile(join(root, "outside.md"), "private notes\n");
    await symlink(join(root, "outside.md"), join(dir, "linked.md"));

    await expect(target.publish(ctx(), { dir }, { path: "out/notes.md" })).rejects.toThrow(
      "leaves the bundle",
    );
    await expect(readFile(join(root, "out", "notes.md"))).rejects.toThrow();
  });

  it("answers ok: false when the bundle is missing", async () => {
    const error = await target
      .publish(ctx(), { dir: join(root, "nowhere") }, { path: "notes.md" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ExecPluginError);
    expect((error as Error).message).toContain("FileNotFoundError");
  });
});
