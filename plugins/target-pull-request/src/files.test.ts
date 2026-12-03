// SPDX-License-Identifier: Apache-2.0
import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanBundles, pebbleBundle } from "./__fixtures__/harness";
import { branchName, bundleFiles, repoPath, safeVersion } from "./files";

afterEach(cleanBundles);

describe("repoPath", () => {
  it.each([
    "",
    "  ",
    "../x",
    "a/../../x",
    "a/..",
    "/etc/x",
    "C:\\x",
    "c:x",
    "\\\\server\\share\\x",
    "\\x",
    "docs\\..\\x",
    ".git/config",
    "docs/.GIT/hooks/pre-commit",
    "a\0b",
    "a\nb",
    ".",
    "./",
    "%2e%2e/x",
    "docs/%2E%2E%2Fx",
    "docs%5c..%5cx",
  ])("refuses %j", (value) => {
    expect(() => repoPath(value)).toThrow();
  });

  it.each([
    ["docs/changelog.md", "docs/changelog.md"],
    ["./docs//changelog.md", "docs/changelog.md"],
    ["docs\\releases\\1.4.0.md", "docs/releases/1.4.0.md"],
    ["..docs/a..b.md", "..docs/a..b.md"],
    [".github/notes.md", ".github/notes.md"],
  ])("accepts %j", (value, expected) => {
    expect(repoPath(value)).toBe(expected);
  });
});

describe("safeVersion", () => {
  it("turns any version into one path segment", () => {
    expect(safeVersion("1.4.0")).toBe("1.4.0");
    expect(safeVersion("api/v2.0.0")).toBe("api-v2.0.0");
    expect(safeVersion("../../etc/1.0")).toBe("etc-1.0");
    expect(() => safeVersion("///")).toThrow();
  });
});

describe("branchName", () => {
  it.each(["justshipped/1.4.0", "main", "release-notes/pebble_1.4.0"])("accepts %j", (value) => {
    expect(branchName(value)).toBe(value);
  });

  it.each(["-x", "a..b", "a b", "/a", "a/", "a//b", "a.lock", "a/.b", "a~1", "a:b", "x@{1}", "@"])(
    "refuses %j",
    (value) => {
      expect(() => branchName(value)).toThrow();
    },
  );
});

describe("bundleFiles", () => {
  it("puts the whole bundle under bundle_dir when copy is absent", async () => {
    const dir = await pebbleBundle({ "social/x.md": "Pebble 1.4.0 is out." });
    const files = await bundleFiles(dir, "1.4.0", { bundle_dir: "site/releases/{version}" });
    expect(files.map((file) => file.path)).toEqual([
      "site/releases/1.4.0/changelog.md",
      "site/releases/1.4.0/release.json",
      "site/releases/1.4.0/social/x.md",
    ]);
    expect(new TextDecoder().decode(files[2]?.bytes)).toBe("Pebble 1.4.0 is out.");
  });

  it("copies only the named files, with {version} in the repository path", async () => {
    const dir = await pebbleBundle();
    const files = await bundleFiles(dir, "api/v1.4.0", {
      copy: { "changelog.md": "content/changelog/{version}.md" },
      bundle_dir: "releases/{version}",
    });
    expect(files.map((file) => file.path)).toEqual(["content/changelog/api-v1.4.0.md"]);
  });

  it("keeps a version from climbing out of the repository", async () => {
    const dir = await pebbleBundle();
    const files = await bundleFiles(dir, "../../1.4.0", {
      copy: { "changelog.md": "docs/{version}/notes.md" },
      bundle_dir: "releases/{version}",
    });
    expect(files.map((file) => file.path)).toEqual(["docs/1.4.0/notes.md"]);
  });

  it.each([
    [{ "changelog.md": "../outside.md" }],
    [{ "changelog.md": "docs/../../outside.md" }],
    [{ "changelog.md": "/etc/outside.md" }],
    [{ "changelog.md": "C:\\outside.md" }],
    [{ "changelog.md": "docs\\..\\..\\outside.md" }],
    [{ "changelog.md": ".git/hooks/post-checkout" }],
    [{ "../release.json": "docs/release.json" }],
    [{ "/etc/hosts": "docs/hosts" }],
  ])("refuses the copy entry %j", async (copy) => {
    const dir = await pebbleBundle();
    await expect(bundleFiles(dir, "1.4.0", { copy, bundle_dir: "releases" })).rejects.toThrow(
      /Refusing/,
    );
  });

  it("refuses a traversal in bundle_dir", async () => {
    const dir = await pebbleBundle();
    await expect(bundleFiles(dir, "1.4.0", { bundle_dir: "../{version}" })).rejects.toThrow(
      /Refusing/,
    );
  });

  it("refuses a bundle file that links outside the bundle", async () => {
    const outside = await pebbleBundle();
    const dir = await pebbleBundle();
    await symlink(join(outside, "changelog.md"), join(dir, "linked.md"));
    await expect(
      bundleFiles(dir, "1.4.0", {
        copy: { "linked.md": "docs/linked.md" },
        bundle_dir: "releases",
      }),
    ).rejects.toThrow(/outside the bundle/);
    const whole = await bundleFiles(dir, "1.4.0", { bundle_dir: "releases" });
    expect(whole.map((file) => file.path)).not.toContain("releases/linked.md");
  });

  it("refuses two bundle files mapped to one path and a missing bundle file", async () => {
    const dir = await pebbleBundle();
    await expect(
      bundleFiles(dir, "1.4.0", {
        copy: { "changelog.md": "docs/a.md", "release.json": "docs//a.md" },
        bundle_dir: "releases",
      }),
    ).rejects.toThrow(/same path/);
    await expect(
      bundleFiles(dir, "1.4.0", { copy: { "post.md": "docs/post.md" }, bundle_dir: "releases" }),
    ).rejects.toThrow(/no file/);
  });
});
