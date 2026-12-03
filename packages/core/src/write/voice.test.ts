// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readVoiceExamples, VOICE_EXAMPLES_CAP } from "./voice";

let outer: string;
let repo: string;

beforeEach(async () => {
  outer = await mkdtemp(join(tmpdir(), "justshipped-voice-"));
  repo = join(outer, "pebble");
  await mkdir(join(repo, "notes"), { recursive: true });
});

afterEach(async () => {
  await rm(outer, { recursive: true, force: true });
});

describe("readVoiceExamples", () => {
  it("reads examples in order", async () => {
    await writeFile(join(repo, "notes/1.0.md"), "Check-ins are here.\n");
    await writeFile(join(repo, "notes/1.1.md"), "\nA weekly summary, every Sunday.\n");
    const result = await readVoiceExamples(repo, ["notes/1.0.md", "notes/1.1.md"]);
    expect(result).toEqual({
      examples: [
        { path: "notes/1.0.md", text: "Check-ins are here." },
        { path: "notes/1.1.md", text: "A weekly summary, every Sunday." },
      ],
      warnings: [],
    });
  });

  it("refuses a path outside the repo", async () => {
    await writeFile(join(outer, "outside.md"), "Private notes from another folder.");
    await writeFile(join(repo, "notes/1.0.md"), "Check-ins are here.");
    const result = await readVoiceExamples(repo, [
      "../outside.md",
      join(outer, "outside.md"),
      "notes/../../outside.md",
      "notes/1.0.md",
    ]);
    expect(result.examples).toEqual([{ path: "notes/1.0.md", text: "Check-ins are here." }]);
    expect(result.warnings).toHaveLength(3);
    for (const warning of result.warnings) expect(warning).toContain("inside the repo");
    expect(JSON.stringify(result)).not.toContain("Private notes");
  });

  it("refuses a symlink that leads outside the repo", async () => {
    await mkdir(join(outer, "private"));
    await writeFile(join(outer, "private/notes.md"), "Private notes from another folder.");
    await writeFile(join(repo, "notes/1.0.md"), "Check-ins are here.");
    await symlink(join(outer, "private/notes.md"), join(repo, "notes/linked.md"));
    await symlink(join(outer, "private"), join(repo, "linked"));
    const result = await readVoiceExamples(repo, [
      "notes/linked.md",
      "linked/notes.md",
      "notes/1.0.md",
    ]);
    expect(result.examples).toEqual([{ path: "notes/1.0.md", text: "Check-ins are here." }]);
    expect(result.warnings).toHaveLength(2);
    for (const warning of result.warnings) expect(warning).toContain("outside the repo");
    expect(JSON.stringify(result)).not.toContain("Private notes");
  });

  it("reads a symlink that stays inside the repo", async () => {
    await writeFile(join(repo, "notes/1.0.md"), "Check-ins are here.");
    await symlink(join(repo, "notes/1.0.md"), join(repo, "notes/latest.md"));
    const result = await readVoiceExamples(repo, ["notes/latest.md"]);
    expect(result).toEqual({
      examples: [{ path: "notes/latest.md", text: "Check-ins are here." }],
      warnings: [],
    });
  });

  it("warns about a file that cannot be read", async () => {
    const result = await readVoiceExamples(repo, ["notes/missing.md"]);
    expect(result.examples).toEqual([]);
    expect(result.warnings).toEqual(['Voice example "notes/missing.md" could not be read.']);
  });

  it("cuts examples at the cap", async () => {
    await writeFile(join(repo, "notes/a.md"), "a".repeat(6000));
    await writeFile(join(repo, "notes/b.md"), "b".repeat(6000));
    await writeFile(join(repo, "notes/c.md"), "c".repeat(100));
    const result = await readVoiceExamples(repo, ["notes/a.md", "notes/b.md", "notes/c.md"]);
    expect(result.examples.map((example) => example.path)).toEqual(["notes/a.md", "notes/b.md"]);
    expect(result.examples[1]?.text).toBe("b".repeat(2000));
    const total = result.examples.reduce((sum, example) => sum + example.text.length, 0);
    expect(total).toBe(VOICE_EXAMPLES_CAP);
    expect(result.warnings).toEqual([
      'Voice examples are capped at 8000 characters: "notes/b.md" was cut.',
      "Voice examples are capped at 8000 characters: 1 later example was left out.",
    ]);
  });

  it("does not cut through a surrogate pair", async () => {
    await writeFile(join(repo, "notes/a.md"), `${"a".repeat(VOICE_EXAMPLES_CAP - 1)}🪨🪨`);
    const result = await readVoiceExamples(repo, ["notes/a.md"]);
    expect(result.examples[0]?.text).toBe("a".repeat(VOICE_EXAMPLES_CAP - 1));
  });

  it("adds no empty example when the cut keeps nothing", async () => {
    await writeFile(join(repo, "notes/a.md"), "a".repeat(VOICE_EXAMPLES_CAP - 1));
    await writeFile(join(repo, "notes/b.md"), "🪨 rocks");
    const result = await readVoiceExamples(repo, ["notes/a.md", "notes/b.md"]);
    expect(result.examples.map((example) => example.path)).toEqual(["notes/a.md"]);
    expect(result.warnings).toEqual([
      'Voice examples are capped at 8000 characters: "notes/b.md" was cut.',
    ]);
  });
});
