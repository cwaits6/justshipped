// SPDX-License-Identifier: Apache-2.0
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { bundleFolderName, comparedPath, localizedPath, safeJoin } from "./paths";

const fakeToken = ["ghp", "Pebble0Fake0Token0Abcdefghijklmnopq"].join("_");

const root = resolve("/tmp/pebble-bundles/1.2.0");

describe("safeJoin", () => {
  it("joins ordinary relative paths inside the root", () => {
    expect(safeJoin(root, "changelog.md")).toBe(join(root, "changelog.md"));
    expect(safeJoin(root, "social/x.md")).toBe(join(root, "social", "x.md"));
    expect(safeJoin(root, "..notes.md")).toBe(join(root, "..notes.md"));
  });

  it.each([
    ["../../etc", "parent traversal"],
    ["a/../../b", "traversal hidden mid-path"],
    ["a/..", "a trailing parent segment"],
    ["..\\..\\etc", "Windows-style traversal"],
    ["/etc/passwd", "a POSIX absolute path"],
    ["C:\\Windows\\system32", "a Windows absolute path"],
    ["\\\\server\\share", "a UNC path"],
    ["changelog.md\0.png", "a NUL byte"],
    ["", "an empty path"],
    [".", "the root itself"],
  ])("rejects %j (%s)", (rel) => {
    expect(() => safeJoin(root, rel)).toThrow(/Refusing/);
  });

  it.each([`/${fakeToken}.md`, `../${fakeToken}.md`])(
    "does not echo a rejected path shaped like a secret (%#)",
    (rel) => {
      expect(() => safeJoin(root, rel)).toThrow(/shaped like a secret/);
      expect(() => safeJoin(root, rel)).not.toThrow(fakeToken);
    },
  );
});

describe("comparedPath", () => {
  it("reads every spelling of a bundle path as one", () => {
    for (const path of [
      "post.md",
      "./post.md",
      "POST.md",
      "sub/../post.md",
      "a/./b/../../post.md",
    ]) {
      expect(comparedPath(path)).toBe("post.md");
    }
    expect(comparedPath("social//x.md")).toBe("social/x.md");
    expect(comparedPath("social\\x.md")).toBe("social/x.md");
    expect(comparedPath("..notes.md")).toBe("..notes.md");
  });

  it("gives no form for a path that leaves the bundle", () => {
    for (const path of ["..", "../post.md", "sub/../../post.md", "..\\post.md"]) {
      expect(comparedPath(path)).toBeUndefined();
    }
  });
});

describe("bundleFolderName", () => {
  it.each([
    ["1.2.0", "1.2.0"],
    ["v1.2.0", "v1.2.0"],
    ["web@1.2.0", "web@1.2.0"],
    ["api/v2.0.0", "api-v2.0.0"],
    ["2026.11.30", "2026.11.30"],
    ["1.2.0-beta.1+build.7", "1.2.0-beta.1+build.7"],
  ])("maps %j to %j", (version, name) => {
    expect(bundleFolderName(version)).toBe(name);
  });

  it.each(["../../etc", "a/../../b", "/etc/passwd", "C:\\Windows", "web\0@1.2.0", "api\\v2.0.0"])(
    "turns hostile %j into one safe folder",
    (version) => {
      const name = bundleFolderName(version);
      expect(name).not.toMatch(/[\\/:\0]/);
      expect(name).not.toMatch(/^\./);
      expect(safeJoin(root, name)).toBe(join(root, name));
    },
  );

  it("rejects a version with nothing usable in it", () => {
    expect(() => bundleFolderName("///")).toThrow();
    expect(() => bundleFolderName("..")).toThrow();
  });
});

describe("localizedPath", () => {
  const languages = ["en", "fr"];

  it("keeps the plain name for the first language", () => {
    expect(localizedPath("changelog.md", "en", languages)).toBe("changelog.md");
  });

  it("puts other languages' files under a folder named for the language", () => {
    expect(localizedPath("changelog.md", "fr", languages)).toBe("fr/changelog.md");
    expect(localizedPath("social/x.md", "fr", languages)).toBe("fr/social/x.md");
    expect(localizedPath("images/feature-card-x.png", "fr", languages)).toBe(
      "fr/images/feature-card-x.png",
    );
  });

  it("refuses a language that is not a plain tag, since it names a folder", () => {
    expect(() => localizedPath("changelog.md", "../x", ["en", "../x"])).toThrow(/language tag/);
  });

  it("rejects a language that is not configured", () => {
    expect(() => localizedPath("changelog.md", "de", languages)).toThrow(/not one of/);
  });
});
