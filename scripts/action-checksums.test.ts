// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACTION_ASSETS, actionChecksums } from "./action-checksums";

const CHECKSUMS_DIR = new URL("../action/checksums/", import.meta.url);

const hex = (n: number) => n.toString(16).repeat(64);
const line = (n: number, name: string) => `${hex(n)}  ${name}\n`;
const all = ACTION_ASSETS.map((name, i) => line(i + 1, name));

describe("actionChecksums", () => {
  it("keeps one sorted line per executable, whatever the input order", () => {
    const out = actionChecksums([...all].reverse().join(""));
    expect(out).toBe(all.join(""));
  });

  it("accepts the binary-mode marker sha256sum may write", () => {
    const input = all.join("").replace("  justshipped-linux-x64", " *justshipped-linux-x64");
    expect(actionChecksums(input)).toBe(all.join(""));
  });

  it("refuses a SHA256SUMS missing an executable", () => {
    expect(() => actionChecksums(all.slice(1).join(""))).toThrow(/no checksum for/);
  });

  it("refuses an executable listed twice", () => {
    expect(() => actionChecksums(all.join("") + line(9, "justshipped-linux-x64"))).toThrow(
      /more than once/,
    );
  });

  it("refuses files the action never installs", () => {
    expect(() => actionChecksums(all.join("") + line(9, "pebble-notes.txt"))).toThrow(
      /unexpected file/,
    );
  });

  it("refuses malformed digests and paths", () => {
    expect(() => actionChecksums(all.join("").replace(hex(1), "A".repeat(64)))).toThrow(
      /unexpected line/,
    );
    expect(() => actionChecksums(all.join("").replace(hex(1), "a".repeat(63)))).toThrow(
      /unexpected line/,
    );
    expect(() => actionChecksums(`${all.join("")}${hex(9)}  ../justshipped-linux-x64\n`)).toThrow(
      /unexpected line/,
    );
  });
});

describe("action/checksums", () => {
  const files = readdirSync(CHECKSUMS_DIR);

  it("records 0.2.0, the first release with committed checksums", () => {
    expect(files).toContain("0.2.0.sha256");
  });

  it("holds only <stable version>.sha256 files, each exactly as the script writes it", () => {
    for (const file of files) {
      expect(file).toMatch(/^\d+\.\d+\.\d+\.sha256$/);
      const content = readFileSync(new URL(file, CHECKSUMS_DIR), "utf8");
      expect(actionChecksums(content)).toBe(content);
    }
  });
});
