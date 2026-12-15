// SPDX-License-Identifier: Apache-2.0
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Config } from "@justshipped/sdk";
import { afterAll, describe, expect, it } from "vitest";
import {
  ACCEPTED_CLAIMS_FILE,
  AcceptedClaimsError,
  acceptedClaimsPath,
  acceptedSet,
  addAccepted,
  claimSettingsOf,
  MAX_ACCEPTED_BYTES,
  MAX_ACCEPTED_ENTRIES,
  parseAccepted,
  readAccepted,
} from "./accepted";

const made: string[] = [];
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "js-accepted-"));
  made.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const now = () => new Date("2026-05-04T12:00:00.000Z");
const FILE = ACCEPTED_CLAIMS_FILE;
const valid = (accepted: unknown[]) => JSON.stringify({ schemaVersion: 1, accepted });

describe("acceptedClaimsPath", () => {
  const config = Config.parse({});

  it("is justshipped.claims.json beside the config file by default", () => {
    expect(config.claims.accepted_file).toBe("justshipped.claims.json");
    expect(acceptedClaimsPath("/repo", config)).toBe("justshipped.claims.json");
    expect(acceptedClaimsPath("/repo", config, "apps/web/justshipped.config.yaml")).toBe(
      "apps/web/justshipped.claims.json",
    );
    // A config file outside the repo puts it at the root.
    expect(acceptedClaimsPath("/repo", config, "/elsewhere/justshipped.config.yaml")).toBe(
      "justshipped.claims.json",
    );
  });

  it("follows claims.accepted_file", () => {
    const named = Config.parse({ claims: { accepted_file: "docs/true-of-pebble.json" } });
    expect(acceptedClaimsPath("/repo", named, "justshipped.config.yaml")).toBe(
      "docs/true-of-pebble.json",
    );
  });

  it("resolves a name that points up from the config file's folder", () => {
    const up = Config.parse({ claims: { accepted_file: "../justshipped.claims.json" } });
    expect(acceptedClaimsPath("/repo", up, "web/justshipped.config.yaml")).toBe(
      "justshipped.claims.json",
    );
    // Out of the repo: the ".." stays, and the path is refused where it is used.
    expect(acceptedClaimsPath("/repo", up, "justshipped.config.yaml")).toBe(
      "../justshipped.claims.json",
    );
  });
});

describe("parseAccepted", () => {
  it("reads a valid file", () => {
    expect(
      parseAccepted(valid([{ text: "pebble is a small habit tracker", note: "From the site" }])),
    ).toEqual({
      schemaVersion: 1,
      accepted: [{ text: "pebble is a small habit tracker", note: "From the site" }],
    });
  });

  it.each([
    ["not JSON", "{ nope", "it is not valid JSON"],
    [
      "an unknown key",
      JSON.stringify({ schemaVersion: 1, accepted: [], run: "rm -rf" }),
      "not valid",
    ],
    ["an unknown key in an entry", valid([{ text: "a", command: "x" }]), "not valid"],
    ["another schema version", JSON.stringify({ schemaVersion: 2, accepted: [] }), "not valid"],
    ["an empty sentence", valid([{ text: "" }]), "not valid"],
    ["a sentence that is too long", valid([{ text: "a".repeat(601) }]), "not valid"],
    ["a note that is too long", valid([{ text: "a", note: "n".repeat(201) }]), "not valid"],
    ["a sentence of two lines", valid([{ text: "one\ntwo" }]), "one line"],
    ["a bidi mark", valid([{ text: "safe\u202Etext" }]), "one line"],
    [
      "too many sentences",
      valid(Array.from({ length: MAX_ACCEPTED_ENTRIES + 1 }, (_, i) => ({ text: `s ${i}` }))),
      "not valid",
    ],
    [
      "a sentence shaped like a credential",
      valid([{ text: "the key is ghp_abcdefghijklmnopqrstuvwxyz0123456789" }]),
      "shaped like a secret",
    ],
    [
      "a file that is too large",
      `${valid([])}${" ".repeat(MAX_ACCEPTED_BYTES)}`,
      "larger than 256 KB",
    ],
  ])("refuses %s", (_name, text, problem) => {
    const parsed = parseAccepted(text);
    expect("problem" in parsed ? parsed.problem : "").toContain(problem);
  });

  it("never repeats the file's own text in the problem", () => {
    const parsed = parseAccepted(valid([{ text: "ghp_abcdefghijklmnopqrstuvwxyz0123456789" }]));
    expect(JSON.stringify(parsed)).not.toContain("ghp_");
    // A key the file may not have is its text too.
    const keyed = parseAccepted(
      JSON.stringify({
        schemaVersion: 1,
        accepted: [],
        ghp_abcdefghijklmnopqrstuvwxyz0123456789: 1,
      }),
    );
    expect(JSON.stringify(keyed)).not.toContain("ghp_");
    expect("problem" in keyed ? keyed.problem : "").toContain("it has a key that is not allowed");
  });
});

describe("readAccepted", () => {
  it("accepts nothing, without a problem, when there is no file", async () => {
    expect(await readAccepted(repo(), FILE)).toEqual({ entries: [] });
    expect(await readAccepted(repo(), "missing-folder/claims.json")).toEqual({ entries: [] });
  });

  it("matches a hand-written sentence however it is written", async () => {
    const cwd = repo();
    writeFileSync(join(cwd, FILE), valid([{ text: "Pebble is a small habit tracker." }]));
    const read = await readAccepted(cwd, FILE);
    expect(read.problem).toBe(undefined);
    expect([...acceptedSet(read.entries)]).toEqual(["pebble is a small habit tracker"]);
  });

  it("accepts nothing and names the file and the problem when it is not valid", async () => {
    const cwd = repo();
    writeFileSync(join(cwd, FILE), "{ nope");
    expect(await readAccepted(cwd, FILE)).toEqual({
      entries: [],
      problem:
        'The accepted-claims file "justshipped.claims.json" was not used: it is not valid JSON. No sentence is accepted until it is fixed.',
    });
  });

  it("refuses a path outside the repo, under .git, a symlink, and a folder", async () => {
    const cwd = repo();
    const outside = join(repo(), "claims.json");
    writeFileSync(outside, valid([{ text: "pebble is everywhere" }]));
    symlinkSync(outside, join(cwd, "linked.json"));
    mkdirSync(join(cwd, ".git"));
    writeFileSync(join(cwd, ".git", "claims.json"), valid([]));
    mkdirSync(join(cwd, "folder.json"));
    for (const [path, problem] of [
      ["../claims.json", "relative and inside the repo"],
      [outside, "relative and inside the repo"],
      [".git/claims.json", "under .git"],
      ["linked.json", "symlink"],
      ["folder.json", "not a file"],
    ] as const) {
      const read = await readAccepted(cwd, path);
      expect(read.entries).toEqual([]);
      expect(read.problem).toContain(problem);
    }
  });
});

describe("addAccepted", () => {
  it("creates the file, stores the compared form, and keeps it sorted", async () => {
    const cwd = repo();
    const first = await addAccepted(cwd, FILE, {
      text: "  Pebble is a **small** habit tracker.  ",
      note: "  From the site  ",
      now,
    });
    expect(first).toEqual({
      added: true,
      entry: {
        text: "pebble is a small habit tracker",
        note: "From the site",
        added: "2026-05-04",
      },
    });
    await addAccepted(cwd, FILE, { text: "A streak counts days in a row.", now });
    expect(readFileSync(join(cwd, FILE), "utf8")).toBe(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          accepted: [
            { text: "a streak counts days in a row", added: "2026-05-04" },
            { text: "pebble is a small habit tracker", note: "From the site", added: "2026-05-04" },
          ],
        },
        null,
        2,
      )}\n`,
    );
    // No temp file is left beside it.
    expect(readdirSync(cwd)).toEqual([FILE]);
  });

  it("adds a sentence once, however it is written", async () => {
    const cwd = repo();
    await addAccepted(cwd, FILE, { text: "Pebble is a small habit tracker.", now });
    const again = await addAccepted(cwd, FILE, { text: "pebble is a small habit tracker!", now });
    expect(again.added).toBe(false);
    expect((await readAccepted(cwd, FILE)).entries).toHaveLength(1);
  });

  it("never writes over a file it cannot use", async () => {
    const cwd = repo();
    writeFileSync(join(cwd, FILE), "{ nope");
    await expect(addAccepted(cwd, FILE, { text: "Pebble is small.", now })).rejects.toThrow(
      AcceptedClaimsError,
    );
    expect(readFileSync(join(cwd, FILE), "utf8")).toBe("{ nope");
  });

  it("refuses an empty sentence, one that is too long, one shaped like a secret, and a full file", async () => {
    const cwd = repo();
    const add = (text: string, note?: string) => addAccepted(cwd, FILE, { text, note, now });
    await expect(add(" . ")).rejects.toThrow("Give the sentence to accept.");
    await expect(add("a".repeat(601))).rejects.toThrow("longer than 600 characters");
    await expect(add("Pebble is small.", "n".repeat(201))).rejects.toThrow(
      "The note is longer than 200 characters.",
    );
    await expect(add("the key is ghp_abcdefghijklmnopqrstuvwxyz0123456789")).rejects.toThrow(
      "shaped like a secret",
    );
    // A shape that needs its upper case is found before the sentence is lower-cased.
    await expect(add("-----BEGIN PRIVATE KEY----- is the header")).rejects.toThrow(
      "shaped like a secret",
    );
    expect(readdirSync(cwd)).toEqual([]);
    writeFileSync(
      join(cwd, FILE),
      valid(Array.from({ length: MAX_ACCEPTED_ENTRIES }, (_, i) => ({ text: `sentence ${i}` }))),
    );
    await expect(add("One more.")).rejects.toThrow("is full (500 sentences)");
  });

  it("refuses to write outside the repo", async () => {
    await expect(
      addAccepted(repo(), "../claims.json", { text: "Pebble is small.", now }),
    ).rejects.toThrow("relative and inside the repo");
  });
});

describe("claimSettingsOf", () => {
  it("gives the known facts, the level and the accepted sentences", async () => {
    const cwd = repo();
    await addAccepted(cwd, FILE, { text: "Pebble is a small habit tracker.", now });
    const config = Config.parse({
      app: {
        name: "Pebble",
        audience: "People building habits.",
        site: "https://pebble.example.com",
      },
      claims: { level: "strict" },
    });
    const settings = await claimSettingsOf(cwd, config, join(cwd, "justshipped.config.yaml"));
    expect(settings).toEqual({
      audience: "People building habits.",
      site: "https://pebble.example.com",
      level: "strict",
      accepted: new Set(["pebble is a small habit tracker"]),
      acceptedFile: FILE,
    });
  });

  it("does not read the file when the check is off, and reports a file it cannot use", async () => {
    const cwd = repo();
    writeFileSync(join(cwd, FILE), "{ nope");
    const off = await claimSettingsOf(cwd, Config.parse({ claims: { level: "off" } }));
    expect(off.problem).toBe(undefined);
    expect(off.accepted).toEqual(new Set());
    const on = await claimSettingsOf(cwd, Config.parse({}));
    expect(on.problem).toContain("it is not valid JSON");
    expect(on.accepted).toEqual(new Set());
  });
});
