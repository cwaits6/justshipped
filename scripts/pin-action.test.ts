// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pinnedFiles, pinText } from "./pin-action";

const SHA = "0123456789abcdef0123456789abcdef01234567";

describe("pinText", () => {
  it("pins a bare reference and adds the version comment", () => {
    expect(pinText("      - uses: cwaits6/justshipped@main\n", "1.2.3", SHA)).toBe(
      `      - uses: cwaits6/justshipped@${SHA} # 1.2.3\n`,
    );
  });

  it("replaces an earlier pin and its comment, and is stable when run again", () => {
    const once = pinText(`uses: cwaits6/justshipped@${"f".repeat(40)} # 1.0.0`, "1.2.3", SHA);
    expect(once).toBe(`uses: cwaits6/justshipped@${SHA} # 1.2.3`);
    expect(pinText(once, "1.2.3", SHA)).toBe(once);
  });

  it("pins a full URL reference and leaves other actions alone", () => {
    const text = [
      "uses: https://github.com/cwaits6/justshipped@main",
      "uses: actions/checkout@v7",
    ].join("\n");
    expect(pinText(text, "1.2.3", SHA)).toBe(
      [
        `uses: https://github.com/cwaits6/justshipped@${SHA} # 1.2.3`,
        "uses: actions/checkout@v7",
      ].join("\n"),
    );
  });
});

describe("pinText and the comments above a pinned line", () => {
  it("drops the comments that only fit a moving reference", () => {
    const text = [
      "      # The major tag follows releases. To pin, use a release's commit SHA instead.",
      "      # nosemgrep: yaml.github-actions.security.github-actions-mutable-action-tag.github-actions-mutable-action-tag",
      "      - uses: cwaits6/justshipped@main # pinned to a release commit by each release",
      "        with:",
    ].join("\n");
    expect(pinText(text, "1.2.3", SHA)).toBe(
      [`      - uses: cwaits6/justshipped@${SHA} # 1.2.3`, "        with:"].join("\n"),
    );
  });

  it("drops them with Windows line endings too", () => {
    const text = [
      "      # The major tag follows releases. To pin, use a release's commit SHA instead.",
      "      # nosemgrep: yaml.github-actions.security.github-actions-mutable-action-tag.github-actions-mutable-action-tag",
      "      - uses: cwaits6/justshipped@main",
    ].join("\r\n");
    expect(pinText(text, "1.2.3", SHA)).toBe(`      - uses: cwaits6/justshipped@${SHA} # 1.2.3`);
  });

  it("keeps other comments above the line", () => {
    const text = [
      "      # optional: runs after the release",
      "      - uses: cwaits6/justshipped@main",
    ].join("\n");
    expect(pinText(text, "1.2.3", SHA)).toBe(
      [
        "      # optional: runs after the release",
        `      - uses: cwaits6/justshipped@${SHA} # 1.2.3`,
      ].join("\n"),
    );
  });
});

describe("pinText outside uses lines", () => {
  it("leaves prose and inline code that mention the action alone", () => {
    const text = "rewrites every `cwaits6/justshipped@...` in the docs # see below";
    expect(pinText(text, "1.2.3", SHA)).toBe(text);
  });
});

describe("pinnedFiles", () => {
  it("covers every file that references the action", () => {
    const files = pinnedFiles();
    for (const file of [
      "README.md",
      "website/index.html",
      "docs/action.md",
      "examples/workflows/tag-push.yml",
    ]) {
      expect(files).toContain(file);
    }
    for (const file of files) expect(readFileSync(file, "utf8")).not.toMatch(/justshipped@v\d/);
  });
});
