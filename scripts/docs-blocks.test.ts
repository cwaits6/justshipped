// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { docCommands, parseLine, testBlocks } from "./docs-blocks";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("marked sh blocks", () => {
  it("finds only sh blocks that follow the marker", () => {
    const page = [
      "# Pebble",
      "",
      "```sh",
      "justshipped studio",
      "```",
      "",
      "<!-- test -->",
      "```sh",
      "npx justshipped generate --dry-run --no-ai",
      "```",
      "",
      "1. In a list:",
      "",
      "   <!-- test -->",
      "   ```sh",
      "   justshipped doctor",
      "   ```",
      "",
    ].join("\n");
    expect(testBlocks(page)).toEqual([
      "npx justshipped generate --dry-run --no-ai",
      "justshipped doctor",
    ]);
  });

  it("refuses a marker that is not followed by an sh block", () => {
    expect(() => testBlocks("<!-- test -->\n\n```yaml\napp: {}\n```\n")).toThrow(/sh block/);
  });

  it("turns a line into env and arguments", () => {
    expect(parseLine("npx justshipped generate --no-ai   # write the bundle")).toEqual({
      line: "npx justshipped generate --no-ai",
      env: {},
      args: ["generate", "--no-ai"],
    });
    expect(parseLine("NO_COLOR=1 justshipped generate --to v2.0.0")).toEqual({
      line: "NO_COLOR=1 justshipped generate --to v2.0.0",
      env: { NO_COLOR: "1" },
      args: ["generate", "--to", "v2.0.0"],
    });
    expect(parseLine("# a comment")).toBeUndefined();
    expect(parseLine("")).toBeUndefined();
  });

  it.each([
    "justshipped generate | cat",
    "justshipped generate && justshipped doctor",
    "justshipped generate > notes.txt",
    'justshipped generate --version "2.0.0"',
    "justshipped generate --to $TAG",
    "justshipped render releases/*",
    "justshipped doctor; ls",
    "rm -rf releases",
  ])("refuses %s", (line) => {
    expect(() => parseLine(line)).toThrow(/Cannot run/);
  });

  it.each(["README.md", "docs/getting-started.md"])("%s has marked blocks that parse", (page) => {
    expect(docCommands(read(page)).length).toBeGreaterThan(0);
  });

  it("the README quick start is the documented first command", () => {
    expect(docCommands(read("README.md"))[0]?.line).toBe(
      "npx justshipped generate --dry-run --no-ai",
    );
  });
});
