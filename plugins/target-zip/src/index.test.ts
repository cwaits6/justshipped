// SPDX-License-Identifier: Apache-2.0
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundle, zipBundle } from "@justshipped/core";
import type { Ctx, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { zipTarget } from "./index";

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
const settings = (path: string) => zipTarget.settings.parse({ path });

async function write(bundle: ReleaseBundle): Promise<void> {
  await writeBundle(dir, bundle, { "changelog.md": "## New\n\n- Streak reminders.\n" });
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "justshipped-zip-")));
  dir = join(root, "bundle");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("zip target", () => {
  it("writes <app>-<version>-bundle.zip holding the whole bundle", async () => {
    await write(pebble);
    const file = join(root, "dist", "Pebble-1.4.0-bundle.zip");
    const plan = await zipTarget.plan(ctx(), { dir }, settings("dist"));
    expect(plan.actions).toEqual([`write ${file}`]);
    const result = await zipTarget.publish(ctx(), { dir }, settings("dist"));
    expect(result).toEqual({ links: [], ids: { path: file } });
    expect(new Uint8Array(await readFile(file))).toEqual(await zipBundle(dir));
    // A re-run replaces the file.
    await zipTarget.publish(ctx(), { dir }, settings(join(root, "dist")));
    expect(await readdir(join(root, "dist"))).toEqual(["Pebble-1.4.0-bundle.zip"]);
  });

  it("keeps an app or version with separators to one file name", async () => {
    await write({ ...pebble, app: "../Pebble Web", version: "api/v2.0.0" });
    await zipTarget.publish(ctx(), { dir }, settings("dist"));
    expect(await readdir(join(root, "dist"))).toEqual(["Pebble-Web-api-v2.0.0-bundle.zip"]);
  });

  it("refuses a path inside the bundle a copy was handed over from", async () => {
    await write(pebble);
    const source = join(root, "own");
    await mkdir(source);
    const handle = { dir, source };
    await expect(zipTarget.plan(ctx(), handle, settings("own/dist"))).rejects.toThrow(
      "inside the bundle",
    );
    await expect(zipTarget.publish(ctx(), handle, settings("own/dist"))).rejects.toThrow(
      "inside the bundle",
    );
  });

  it("refuses a path inside the bundle", async () => {
    await write(pebble);
    for (const path of [dir, "bundle/zips"]) {
      await expect(zipTarget.publish(ctx(), { dir }, settings(path))).rejects.toThrow(
        "inside the bundle",
      );
    }
    expect((await readdir(dir)).sort()).toEqual(["changelog.md", "release.json"]);
  });

  it("refuses to write through a symlink that leads into the bundle", async () => {
    await write(pebble);
    await mkdir(join(root, "dist"));
    await symlink(join(dir, "changelog.md"), join(root, "dist", "Pebble-1.4.0-bundle.zip"));
    await expect(zipTarget.plan(ctx(), { dir }, settings("dist"))).rejects.toThrow(
      "inside the bundle",
    );
    await expect(zipTarget.publish(ctx(), { dir }, settings("dist"))).rejects.toThrow(
      "inside the bundle",
    );
    expect(await readFile(join(dir, "changelog.md"), "utf8")).toContain("Streak");
  });

  it("refuses to write through a symlink that leads anywhere else", async () => {
    await write(pebble);
    await mkdir(join(root, "dist"));
    await writeFile(join(root, "notes.txt"), "mine\n");
    await symlink(join(root, "notes.txt"), join(root, "dist", "Pebble-1.4.0-bundle.zip"));
    await expect(zipTarget.plan(ctx(), { dir }, settings("dist"))).rejects.toThrow("symlink");
    await expect(zipTarget.publish(ctx(), { dir }, settings("dist"))).rejects.toThrow("symlink");
    expect(await readFile(join(root, "notes.txt"), "utf8")).toBe("mine\n");
  });

  it("refuses a dangling symlink at the zip's name and leaves its target absent", async () => {
    await write(pebble);
    await mkdir(join(root, "dist"));
    await symlink(join(root, "planted.zip"), join(root, "dist", "Pebble-1.4.0-bundle.zip"));
    await expect(zipTarget.plan(ctx(), { dir }, settings("dist"))).rejects.toThrow("symlink");
    await expect(zipTarget.publish(ctx(), { dir }, settings("dist"))).rejects.toThrow("symlink");
    await expect(lstat(join(root, "planted.zip"))).rejects.toThrow();
  });

  it("refuses a dangling symlink as the zip's folder and leaves its target absent", async () => {
    await write(pebble);
    await symlink(join(root, "planted"), join(root, "dist"));
    await expect(zipTarget.plan(ctx(), { dir }, settings("dist"))).rejects.toThrow("symlink");
    await expect(zipTarget.publish(ctx(), { dir }, settings("dist/zips"))).rejects.toThrow(
      "symlink",
    );
    await expect(lstat(join(root, "planted"))).rejects.toThrow();
  });
});
