// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { GitError, type GitRunner } from "./git";
import { changelogSection, readToolNotes, TOOL_NOTES_MAX } from "./tool-notes";

const CHANGELOG = `# Changelog

## [1.2.0](https://github.com/example/pebble/compare/v1.1.0...v1.2.0) (2026-03-02)

### Features

* add streak reminders

### Bug Fixes

* keep streaks across time zones

## 1.2.0-beta.1

* a pre-release

## 1.1.0

* an older release
`;

describe("changelogSection", () => {
  it("returns the text under a linked version heading, up to the next version", () => {
    expect(changelogSection(CHANGELOG, "1.2.0")).toBe(
      "### Features\n\n* add streak reminders\n\n### Bug Fixes\n\n* keep streaks across time zones",
    );
  });

  it("reads a plain heading and does not confuse a version with its pre-release", () => {
    expect(changelogSection(CHANGELOG, "1.1.0")).toBe("* an older release");
    expect(changelogSection(CHANGELOG, "1.2.0-beta.1")).toBe("* a pre-release");
  });

  it("ignores a version that only appears in body text or a code block", () => {
    const markdown = "# Changelog\n\n```\n## 3.0.0\n```\n\nSee 3.0.0 soon.\n";
    expect(changelogSection(markdown, "3.0.0")).toBeUndefined();
    expect(changelogSection(CHANGELOG, "9.9.9")).toBeUndefined();
  });

  it("matches a whole version only, with or without a leading v", () => {
    const markdown = "## 11.2.3\n\n* eleven\n\n## 1.2.30\n\n* thirty\n\n## pebble v1.2.3\n\n* it\n";
    expect(changelogSection(markdown, "1.2.3")).toBe("* it");
    expect(changelogSection("## 1.2.3+build.5\n\n* build\n", "1.2.3")).toBeUndefined();
  });

  it("reads a version as plain text, never as a pattern", () => {
    expect(changelogSection("## 1x2y3\n\n* other\n", "1.2.3")).toBeUndefined();
    expect(changelogSection("## 1.2.3\n\n* it\n", ".*")).toBeUndefined();
  });

  it("does not take a version that is the tail of another version", () => {
    const markdown =
      "## 2.0.0-1.2.3\n\n* a pre-release\n\n## 2.0.0+1.2.3\n\n* a build\n\n## 1.2.3\n\n* the release\n";
    expect(changelogSection(markdown, "1.2.3")).toBe("* the release");
    expect(changelogSection("## pebble-1.2.3\n\n* by component\n", "1.2.3")).toBe("* by component");
    expect(changelogSection("## pebble-v1.2.3\n\n* by tag\n", "1.2.3")).toBe("* by tag");
  });

  it("caps the length", () => {
    const markdown = `## 1.0.0\n\n${"x".repeat(TOOL_NOTES_MAX * 2)}\n`;
    expect(changelogSection(markdown, "1.0.0")).toHaveLength(TOOL_NOTES_MAX);
  });
});

describe("readToolNotes", () => {
  const sha = "a".repeat(40);
  const git: GitRunner = async (args) => {
    if (args.at(-1) === `${sha}:CHANGELOG.md`) return CHANGELOG;
    throw new GitError(
      `git show failed: fatal: path '${String(args.at(-1))}' does not exist in '${sha}'`,
      128,
    );
  };

  it("reads CHANGELOG.md at the given commit", async () => {
    expect(await readToolNotes({ git, ref: sha, version: "1.1.0" })).toBe("* an older release");
  });

  it("returns undefined when the file is missing", async () => {
    expect(
      await readToolNotes({ git, ref: sha, version: "1.1.0", path: "docs/CHANGELOG.md" }),
    ).toBeUndefined();
  });

  it("reports a git failure that is not a missing file", async () => {
    const broken: GitRunner = async () => {
      throw new GitError("git show failed: fatal: detected dubious ownership in repository", 128);
    };
    await expect(readToolNotes({ git: broken, ref: sha, version: "1.1.0" })).rejects.toThrow(
      "dubious ownership",
    );
  });

  it("refuses a ref that is not a commit sha", async () => {
    await expect(readToolNotes({ git, ref: "--output=x", version: "1.1.0" })).rejects.toThrow(
      "hex commit sha",
    );
  });
});
