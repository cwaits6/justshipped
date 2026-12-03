// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReleaseBundle } from "@justshipped/sdk";
import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeBundle } from "./bundle";
import { zipBundle } from "./zip";

const bundle: ReleaseBundle = {
  schemaVersion: 1,
  app: "Pebble",
  version: "1.2.0",
  prerelease: false,
  languages: ["en"],
  range: { from: "v1.1.0", to: "v1.2.0" },
  generatedAt: "2026-11-30T12:00:00.000Z",
  generator: { name: "justshipped", version: "0.0.0" },
  model: null,
  changes: [],
  items: [],
  genericLine: "Bug fixes and performance improvements.",
  securityLine: null,
  outputs: { changelog: { path: "changelog.md" }, social: [], images: [] },
  fileHashes: {},
  overrides: [],
};

const files = {
  "changelog.md": "# Pebble 1.2.0\n\nStreak reminders now arrive on time.\n",
  "social/x.md": "Pebble 1.2.0: reminders that keep your streak alive.\n",
  "images/hero.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff]),
};

let root: string;
let dir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-zip-"));
  dir = join(root, "1.2.0");
  await writeBundle(dir, bundle, files);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("zipBundle", () => {
  it("is byte-identical across two runs", async () => {
    const first = await zipBundle(dir);
    const second = await zipBundle(dir);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
  });

  it("unzips to the bundle's files, in sorted order", async () => {
    const unzipped = unzipSync(await zipBundle(dir));
    expect(Object.keys(unzipped)).toEqual([
      "changelog.md",
      "images/hero.png",
      "release.json",
      "social/x.md",
    ]);
    expect(strFromU8(unzipped["changelog.md"] as Uint8Array)).toBe(files["changelog.md"]);
    expect(strFromU8(unzipped["social/x.md"] as Uint8Array)).toBe(files["social/x.md"]);
    expect(new Uint8Array(unzipped["images/hero.png"] as Uint8Array)).toEqual(
      files["images/hero.png"],
    );
    expect(JSON.parse(strFromU8(unzipped["release.json"] as Uint8Array)).app).toBe("Pebble");
  });

  it("skips a leftover release.json temp file", async () => {
    await writeFile(join(dir, ".release.json.abc.tmp"), "{}");
    expect(Object.keys(unzipSync(await zipBundle(dir)))).not.toContain(".release.json.abc.tmp");
  });

  it("refuses a symlinked file", async () => {
    await writeFile(join(root, "outside.txt"), "outside");
    await symlink(join(root, "outside.txt"), join(dir, "linked.txt"));
    await expect(zipBundle(dir)).rejects.toThrow(/"linked.txt": it is a symlink/);
  });

  it("refuses a symlinked folder", async () => {
    await mkdir(join(root, "elsewhere"));
    await symlink(join(root, "elsewhere"), join(dir, "social", "more"));
    await expect(zipBundle(dir)).rejects.toThrow(/"social\/more": it is a symlink/);
  });

  it("refuses a symlinked bundle folder", async () => {
    await symlink(dir, join(root, "alias"));
    await expect(zipBundle(join(root, "alias"))).rejects.toThrow(/folder on its path is a symlink/);
  });

  it("refuses a bundle folder below a linked folder inside the working directory", async () => {
    const outside = join(root, "elsewhere");
    await mkdir(outside);
    await writeBundle(join(outside, "1.2.0"), bundle, files);
    const checkout = join(root, "checkout");
    await mkdir(checkout);
    await symlink(outside, join(checkout, "bundles"));
    const cwd = process.cwd();
    process.chdir(checkout);
    try {
      await expect(zipBundle("bundles/1.2.0")).rejects.toThrow(/folder on its path is a symlink/);
    } finally {
      process.chdir(cwd);
    }
    expect(await readdir(outside)).toEqual(["1.2.0"]);
  });

  it("refuses a file named __proto__ rather than dropping it or zipping junk", async () => {
    await writeFile(join(dir, "__proto__"), "odd");
    await expect(zipBundle(dir)).rejects.toThrow(/"__proto__" is not a usable file name/);
  });
});
