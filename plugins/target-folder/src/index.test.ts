// SPDX-License-Identifier: Apache-2.0
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundle } from "@justshipped/core";
import type { Ctx, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { folderTarget } from "./index";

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
  outputs: {
    changelog: { path: "changelog.md" },
    social: [{ channel: "x", path: "social/x.md", images: [] }],
    images: [],
  },
  fileHashes: {},
  overrides: [],
};

let root: string;
let dir: string;

function ctx(): Ctx {
  const log = () => {};
  return {
    logger: { debug: log, info: log, warn: log, error: log },
    fetch: (() => Promise.reject(new Error("no network in tests"))) as unknown as typeof fetch,
    env: () => undefined,
    cwd: root,
    signal: new AbortController().signal,
  };
}
const settings = (path: string) => folderTarget.settings.parse({ path });

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "justshipped-folder-")));
  dir = join(root, "bundle");
  await writeBundle(dir, pebble, {
    "changelog.md": "## New\n\n- Streak reminders.\n",
    "social/x.md": "Pebble 1.4.0 is out.\n",
  });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("folder target", () => {
  it("copies the whole bundle to an absolute path, keeping files already there", async () => {
    const out = join(root, "site", "releases");
    await mkdir(out, { recursive: true });
    await writeFile(join(out, "keep.txt"), "mine\n");
    await writeFile(join(out, "changelog.md"), "old\n");

    const plan = await folderTarget.plan(ctx(), { dir }, settings(out));
    expect(plan).toEqual({ summary: `Copy the bundle to ${out}`, actions: ["copy 3 file(s)"] });
    const result = await folderTarget.publish(ctx(), { dir }, settings(out));
    expect(result).toEqual({ links: [], ids: { path: out } });
    expect(await readFile(join(out, "changelog.md"), "utf8")).toBe(
      "## New\n\n- Streak reminders.\n",
    );
    expect(await readFile(join(out, "social", "x.md"), "utf8")).toBe("Pebble 1.4.0 is out.\n");
    expect(JSON.parse(await readFile(join(out, "release.json"), "utf8")).app).toBe("Pebble");
    expect(await readFile(join(out, "keep.txt"), "utf8")).toBe("mine\n");
  });

  it("resolves a relative path against the working directory", async () => {
    await folderTarget.publish(ctx(), { dir }, settings("public/notes"));
    expect(await readFile(join(root, "public", "notes", "social", "x.md"), "utf8")).toBe(
      "Pebble 1.4.0 is out.\n",
    );
  });

  it("refuses the bundle itself, a folder inside it, and a symlink into it", async () => {
    await symlink(join(dir, "social"), join(root, "shortcut"));
    for (const path of [
      dir,
      "bundle",
      join(dir, "copy", "deeper"),
      "bundle/../bundle/social",
      "shortcut",
      "shortcut/new",
    ]) {
      await expect(folderTarget.plan(ctx(), { dir }, settings(path))).rejects.toThrow(
        "inside the bundle",
      );
      await expect(folderTarget.publish(ctx(), { dir }, settings(path))).rejects.toThrow(
        "inside the bundle",
      );
    }
  });

  it("refuses a folder inside the bundle a copy was handed over from", async () => {
    const source = join(root, "own");
    await mkdir(source);
    const handle = { dir, source };
    for (const path of [source, join(source, "copy")]) {
      await expect(folderTarget.plan(ctx(), handle, settings(path))).rejects.toThrow(
        "inside the bundle",
      );
      await expect(folderTarget.publish(ctx(), handle, settings(path))).rejects.toThrow(
        "inside the bundle",
      );
    }
    await expect(readFile(join(source, "copy", "changelog.md"))).rejects.toThrow();
  });

  it("refuses a folder above the bundle when a file would land on a bundle file", async () => {
    await mkdir(join(dir, "bundle"));
    await writeFile(join(dir, "bundle", "changelog.md"), "nested\n");
    await expect(folderTarget.plan(ctx(), { dir }, settings(root))).rejects.toThrow(
      "inside the bundle",
    );
    await expect(folderTarget.publish(ctx(), { dir }, settings(root))).rejects.toThrow(
      "inside the bundle",
    );
    expect(await readFile(join(dir, "changelog.md"), "utf8")).toContain("Streak");
    await expect(readFile(join(root, "changelog.md"))).rejects.toThrow();
  });

  it("refuses a destination entry that is a symlink into the bundle", async () => {
    const out = join(root, "out");
    await mkdir(out);
    await symlink(join(dir, "release.json"), join(out, "changelog.md"));
    const manifest = await readFile(join(dir, "release.json"), "utf8");
    await expect(folderTarget.publish(ctx(), { dir }, settings(out))).rejects.toThrow(
      "inside the bundle",
    );
    expect(await readFile(join(dir, "release.json"), "utf8")).toBe(manifest);
    await expect(readFile(join(out, "release.json"))).rejects.toThrow();
  });

  it("refuses to write through a symlink in the destination to a file elsewhere", async () => {
    const out = join(root, "out");
    await mkdir(join(root, "elsewhere"));
    await writeFile(join(root, "elsewhere", "notes.md"), "mine\n");
    await mkdir(out);
    await symlink(join(root, "elsewhere", "notes.md"), join(out, "changelog.md"));
    await symlink(join(root, "elsewhere"), join(out, "social"));
    await expect(folderTarget.plan(ctx(), { dir }, settings(out))).rejects.toThrow(
      "through a symlink",
    );
    await expect(folderTarget.publish(ctx(), { dir }, settings(out))).rejects.toThrow(
      "through a symlink",
    );
    expect(await readFile(join(root, "elsewhere", "notes.md"), "utf8")).toBe("mine\n");
    await expect(readFile(join(root, "elsewhere", "x.md"))).rejects.toThrow();
    await expect(readFile(join(out, "release.json"))).rejects.toThrow();
  });

  it("refuses a dangling symlink at a destination file and leaves its target absent", async () => {
    const out = join(root, "out");
    await mkdir(out);
    await symlink(join(root, "planted.md"), join(out, "changelog.md"));
    await expect(folderTarget.plan(ctx(), { dir }, settings(out))).rejects.toThrow(
      "through a symlink",
    );
    await expect(folderTarget.publish(ctx(), { dir }, settings(out))).rejects.toThrow(
      "through a symlink",
    );
    await expect(lstat(join(root, "planted.md"))).rejects.toThrow();
    await expect(readFile(join(out, "release.json"))).rejects.toThrow();
  });

  it("refuses a dangling symlink at a destination folder and leaves its target absent", async () => {
    const out = join(root, "out");
    await mkdir(out);
    await symlink(join(root, "planted"), join(out, "social"));
    await expect(folderTarget.plan(ctx(), { dir }, settings(out))).rejects.toThrow(
      "through a symlink",
    );
    await expect(folderTarget.publish(ctx(), { dir }, settings(out))).rejects.toThrow(
      "through a symlink",
    );
    await expect(lstat(join(root, "planted"))).rejects.toThrow();
    await expect(readFile(join(out, "changelog.md"))).rejects.toThrow();
  });

  it("refuses a dangling symlink as the destination itself", async () => {
    await symlink(join(root, "planted"), join(root, "out"));
    for (const path of ["out", "out/deeper"]) {
      await expect(folderTarget.publish(ctx(), { dir }, settings(path))).rejects.toThrow(
        "is a symlink",
      );
    }
    await expect(lstat(join(root, "planted"))).rejects.toThrow();
  });

  it("allows a sibling whose name starts with the bundle's name", async () => {
    await folderTarget.publish(ctx(), { dir }, settings("bundle-copy"));
    expect(await readFile(join(root, "bundle-copy", "changelog.md"), "utf8")).toContain("Streak");
  });

  it("copies nothing when the bundle holds a symlink", async () => {
    await writeFile(join(root, "outside.md"), "private notes\n");
    await symlink(join(root, "outside.md"), join(dir, "social", "linked.md"));
    const out = join(root, "out");
    await expect(folderTarget.publish(ctx(), { dir }, settings(out))).rejects.toThrow("symlink");
    await expect(readFile(join(out, "changelog.md"))).rejects.toThrow();
  });
});
