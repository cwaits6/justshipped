// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Config } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LEARNED_FILE,
  type LearnedFile,
  learnedPath,
  learnedPathProblem,
  learnedText,
  parseLearned,
  readLearned,
  writeLearned,
} from "./file";

const FILE: LearnedFile = {
  schemaVersion: 1,
  updatedAt: "2026-12-07T12:00:00.000Z",
  releases: [
    {
      version: "1.2.0",
      at: "2026-11-01T12:00:00.000Z",
      items: [
        { kind: "new", areas: ["streaks"] },
        { kind: "fixed", areas: [] },
      ],
      posts: { count: 2, interactions: 40, impressions: 900 },
      adoption: {
        streaks: {
          before: { users: 400, events: 9000, days: 28 },
          after: { users: 600, events: 13000, days: 28 },
        },
      },
    },
  ],
  areas: { streaks: { use: { ratio: 1.5, releases: 1 }, verdict: "none" } },
  kinds: { new: { posts: { ratio: 1, releases: 1 }, verdict: "none" } },
};

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "justshipped-learned-"));
});
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

describe("learnedPath", () => {
  it("is beside the voice profile: the config file's folder by default, or voice.profile's", () => {
    const config = Config.parse({});
    expect(learnedPath(cwd, config)).toBe(LEARNED_FILE);
    expect(learnedPath(cwd, config, join(cwd, "config", "justshipped.config.yaml"))).toBe(
      `config/${LEARNED_FILE}`,
    );
    const profiled = Config.parse({ voice: { profile: "docs/voice.md" } });
    expect(learnedPath(cwd, profiled)).toBe(`docs/${LEARNED_FILE}`);
  });

  it("refuses a place outside the repo, under .git, in the bundle folder, or a link", async () => {
    expect(await learnedPathProblem(cwd, `../${LEARNED_FILE}`, "releases")).toMatch(/inside/);
    expect(await learnedPathProblem(cwd, `.git/${LEARNED_FILE}`, "releases")).toMatch(/\.git/);
    await mkdir(join(cwd, "releases"));
    expect(await learnedPathProblem(cwd, `releases/${LEARNED_FILE}`, "releases")).toMatch(
      /bundle folder/,
    );
    const outside = await mkdtemp(join(tmpdir(), "justshipped-outside-"));
    try {
      await symlink(outside, join(cwd, "linked"));
      expect(await learnedPathProblem(cwd, `linked/${LEARNED_FILE}`, "releases")).toMatch(
        /outside the repo/,
      );
      await symlink(join(outside, "x.json"), join(cwd, LEARNED_FILE));
      expect(await learnedPathProblem(cwd, LEARNED_FILE, "releases")).toMatch(/symlink/);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
    expect(await learnedPathProblem(cwd, `docs/${LEARNED_FILE}`, "releases")).toMatch(
      /does not exist/,
    );
  });
});

describe("reading and writing the learned file", () => {
  it("round-trips, written atomically with no temp file left", async () => {
    await writeLearned(cwd, LEARNED_FILE, "releases", FILE);
    expect(await readFile(join(cwd, LEARNED_FILE), "utf8")).toBe(learnedText(FILE));
    expect(await readdir(cwd)).toEqual([LEARNED_FILE]);
    const warnings: string[] = [];
    expect(await readLearned(cwd, LEARNED_FILE, "releases", (m) => warnings.push(m))).toEqual(FILE);
    expect(warnings).toEqual([]);
  });

  it("holds only numbers, area ids, item kinds, versions and times", () => {
    const strings: string[] = [];
    const walk = (value: unknown, key: string) => {
      if (typeof value === "string") strings.push(`${key}=${value}`);
      else if (Array.isArray(value)) for (const entry of value) walk(entry, key);
      else if (typeof value === "object" && value !== null) {
        for (const [k, v] of Object.entries(value)) walk(v, k);
      } else expect(["number", "boolean"]).toContain(typeof value);
    };
    walk(JSON.parse(learnedText(FILE)), "");
    expect(strings).toEqual([
      "updatedAt=2026-12-07T12:00:00.000Z",
      "version=1.2.0",
      "at=2026-11-01T12:00:00.000Z",
      "kind=new",
      "areas=streaks",
      "kind=fixed",
      "verdict=none",
      "verdict=none",
    ]);
  });

  it("refuses to write a file that fails validation, leaving the old one", async () => {
    await writeLearned(cwd, LEARNED_FILE, "releases", FILE);
    const bad = { ...FILE, note: "a reply from someone" } as unknown as LearnedFile;
    await expect(writeLearned(cwd, LEARNED_FILE, "releases", bad)).rejects.toThrow();
    expect(await readFile(join(cwd, LEARNED_FILE), "utf8")).toBe(learnedText(FILE));
    expect(await readdir(cwd)).toEqual([LEARNED_FILE]);
  });

  it("is none, silently, when there is no file", async () => {
    const warnings: string[] = [];
    expect(await readLearned(cwd, LEARNED_FILE, "releases", (m) => warnings.push(m))).toBe(
      undefined,
    );
    expect(
      await readLearned(cwd, `docs/${LEARNED_FILE}`, "releases", (m) => warnings.push(m)),
    ).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  it.each([
    ["bad JSON", "{"],
    ["an extra text field", JSON.stringify({ ...FILE, note: "streaks did well" })],
    ["an area id that is not one", JSON.stringify({ ...FILE, areas: { "Not An Id": {} } })],
    [
      "a text where a count goes",
      JSON.stringify({
        ...FILE,
        releases: [{ ...FILE.releases[0], posts: { count: "2", interactions: 1, impressions: 1 } }],
      }),
    ],
    ["another schema version", JSON.stringify({ ...FILE, schemaVersion: 2 })],
  ])("ignores a file with %s, with one warning", async (_name, text) => {
    await writeFile(join(cwd, LEARNED_FILE), text);
    expect(parseLearned(text)).toBeUndefined();
    const warnings: string[] = [];
    expect(
      await readLearned(cwd, LEARNED_FILE, "releases", (m) => warnings.push(m)),
    ).toBeUndefined();
    expect(warnings).toEqual([
      `The learned file "${LEARNED_FILE}" was not used: it is not a valid learned file. Run "justshipped engagement" to write it again.`,
    ]);
  });
});
