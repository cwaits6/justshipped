// SPDX-License-Identifier: Apache-2.0
// Points every `uses: cwaits6/justshipped@...` in the docs, example workflows and website at a release
// commit, with the version as a comment, so copied snippets are pinned and never stale:
//
//   uses: cwaits6/justshipped@<40-hex sha> # 1.2.3
//
//   bun scripts/pin-action.ts <version> <sha>
//
// Run by the release workflow after each release; safe to run again with the same values.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * A `uses:` line naming the action, with an optional trailing comment. Only `uses:` lines:
 * prose that mentions the action, such as an inline code span, is left alone.
 */
const USES =
  /(uses:[ \t]*(?:https:\/\/github\.com\/)?cwaits6\/justshipped)@[^\s#`]+(?:[ \t]+#[^\n]*)?/g;

/**
 * Comment lines that only fit a moving `@main` reference: once the line under them is pinned
 * to a commit they are wrong, so pinning drops them.
 */
const MOVING_REF_COMMENTS = [
  /^[ \t]*# The major tag follows releases\. To pin, use a release's commit SHA instead\.[ \t]*\r?$/,
  /^[ \t]*# nosemgrep: [^\n]*github-actions-mutable-action-tag[ \t]*\r?$/,
];

const isMovingRefComment = (line: string) => MOVING_REF_COMMENTS.some((re) => re.test(line));

export function pinText(text: string, version: string, sha: string): string {
  const pinned = text.replace(USES, (_match, uses: string) => `${uses}@${sha} # ${version}`);
  const lines = pinned.split("\n");
  const kept: string[] = [];
  for (const line of lines) {
    if (/^[ \t]*(?:- )?uses:[ \t]*(?:https:\/\/github\.com\/)?cwaits6\/justshipped@/.test(line)) {
      while (kept.length > 0 && isMovingRefComment(kept[kept.length - 1] ?? "")) kept.pop();
    }
    kept.push(line);
  }
  return kept.join("\n");
}

export function pinnedFiles(root = ROOT): string[] {
  const list = (dir: string, ext: string) =>
    readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(ext))
      .map((name) => join(dir, name));
  return [
    "README.md",
    "website/index.html",
    ...list("docs", ".md"),
    ...list("examples/workflows", ".yml"),
  ];
}

if (import.meta.main) {
  const [version, sha] = process.argv.slice(2);
  if (!version || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    console.error("Usage: bun scripts/pin-action.ts <version, such as 1.2.3> <commit sha>");
    process.exit(2);
  }
  if (!sha || !/^[0-9a-f]{40}$/.test(sha)) {
    console.error("The commit sha must be 40 lowercase hex characters.");
    process.exit(2);
  }
  for (const file of pinnedFiles()) {
    const path = join(ROOT, file);
    const before = readFileSync(path, "utf8");
    const after = pinText(before, version, sha);
    if (after !== before) {
      writeFileSync(path, after);
      console.log(`pinned ${relative(ROOT, path)}`);
    }
  }
}
