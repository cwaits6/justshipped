// SPDX-License-Identifier: Apache-2.0
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { insideBundle, linkOnBundlePath, readInsideBundle } from "./links";

// #160: Bun's `realpath` on macOS can answer with another hard link's name, and a target's
// public copy is hard-linked to the bundle, so a realpath comparison refused files that pass
// through no link. The check must not depend on `realpath` at all: here it always lies.
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const lie = async () => "/somewhere/else/entirely";
  return { ...actual, default: { ...actual, realpath: lie }, realpath: lie };
});

let root: string;
let dir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-links-"));
  dir = join(root, "bundle");
  await mkdir(join(dir, "social"), { recursive: true });
  await writeFile(join(dir, "email.md"), "Pebble 1.4.0 adds streak freezes.\n");
  await writeFile(join(dir, "social", "x.md"), "Pebble 1.4.0 is out.\n");
  await writeFile(join(root, "private.md"), "private\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("linkOnBundlePath", () => {
  it("passes a file and a nested file with no link on the way", async () => {
    expect(await linkOnBundlePath(dir, "email.md")).toBe(false);
    expect(await linkOnBundlePath(dir, "social/x.md")).toBe(false);
    expect(await insideBundle(dir, "social/x.md")).toBe(join(dir, "social", "x.md"));
    expect(new TextDecoder().decode(await readInsideBundle(dir, "email.md"))).toContain("Pebble");
  });

  it("refuses a file symlink, a folder symlink and a symlink to outside the bundle", async () => {
    await symlink(join(dir, "email.md"), join(dir, "alias.md"));
    await symlink(join(dir, "social"), join(dir, "posts"));
    await symlink(join(root, "private.md"), join(dir, "social", "private.md"));
    for (const rel of ["alias.md", "posts/x.md", "social/private.md"]) {
      expect(await linkOnBundlePath(dir, rel)).toBe(true);
      await expect(readInsideBundle(dir, rel)).rejects.toThrow(/passes through a symlink/);
    }
  });

  it("refuses paths that leave the bundle before looking at the disk", async () => {
    for (const rel of ["../private.md", "social/../../private.md", join(root, "private.md"), ""]) {
      await expect(linkOnBundlePath(dir, rel)).rejects.toThrow(/Refusing/);
    }
  });

  it("throws for a missing file unless told a missing entry is fine", async () => {
    await expect(linkOnBundlePath(dir, "missing/file.md")).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await linkOnBundlePath(dir, "missing/file.md", { missingOk: true })).toBe(false);
    expect(await linkOnBundlePath(dir, "email.md/under", { missingOk: true })).toBe(false);
    await symlink(join(root, "elsewhere"), join(dir, "gone"));
    expect(await linkOnBundlePath(dir, "gone/file.md", { missingOk: true })).toBe(true);
  });

  it("does not judge the bundle folder itself", async () => {
    await symlink(dir, join(root, "linked-bundle"));
    expect(await linkOnBundlePath(join(root, "linked-bundle"), "social/x.md")).toBe(false);
  });

  it("never refuses a fresh hard-linked copy, however many checks run at once", async () => {
    const files: string[] = [];
    for (let i = 0; i < 20; i++) files.push(`social/post-${i}.md`);
    for (const rel of files) await writeFile(join(dir, rel), `${rel}\n`);
    for (let round = 0; round < 25; round++) {
      // A new copy each round, as `withPublicBundle` makes one for every publish.
      const copy = join(root, `copy-${round}`);
      await mkdir(join(copy, "social"), { recursive: true });
      for (const rel of files) await link(join(dir, rel), join(copy, rel));
      const checks = files.flatMap((rel) => [
        // Reading the original name first is what made the copy's name resolve to it.
        readFile(join(dir, rel)).then(() => readInsideBundle(copy, rel)),
        insideBundle(dir, rel),
      ]);
      await expect(Promise.all(checks)).resolves.toHaveLength(files.length * 2);
      await rm(copy, { recursive: true, force: true });
    }
  });
});
