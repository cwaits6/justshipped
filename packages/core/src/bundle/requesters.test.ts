// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReleaseBundle, RequesterNotes } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeBundle } from "./bundle";
import { needsCopy, withPublicBundle, withTargetBundle } from "./internal";
import {
  isRequesterPath,
  REQUESTERS_DIR,
  readRequesterNotes,
  removeRequesterNotes,
  requesterFileName,
  saveRequesterNotes,
} from "./requesters";

const release: ReleaseBundle = {
  schemaVersion: 1,
  app: "Pebble",
  version: "1.2.0",
  prerelease: false,
  languages: ["en"],
  range: { from: "v1.1.0", to: "v1.2.0" },
  generatedAt: "2026-05-04T12:00:00.000Z",
  generator: { name: "justshipped", version: "0.0.0" },
  model: null,
  changes: [],
  items: [],
  genericLine: null,
  securityLine: null,
  outputs: { changelog: { path: "changelog.md" }, social: [], images: [] },
  fileHashes: {},
  overrides: [],
};

const notes = (itemId: string): RequesterNotes => ({
  schemaVersion: 1,
  version: "1.2.0",
  item: { id: itemId, title: "Streak sharing" },
  notes: [
    {
      key: "k1a2b3c4d5e6",
      requester: { name: "Acme Gyms" },
      source: "linear",
      ticket: "ticket:linear:PEB-12",
      subject: "Streak sharing is here",
      text: "Hi Acme Gyms,\n\nIt is here.\n",
      generatedHash: "0".repeat(64),
    },
  ],
  comments: [],
});

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-requesters-"));
  await writeBundle(dir, release, { "changelog.md": "## New\n" });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("isRequesterPath", () => {
  it("matches the folder and what is in it, in any case and form", () => {
    for (const path of [
      "internal/requesters",
      "internal/requesters/a.json",
      "Internal/Requesters/a.json",
      "sub/../internal/requesters/a.json",
      "../outside.json",
    ]) {
      expect(isRequesterPath(path), path).toBe(true);
    }
    for (const path of ["internal/support.md", "requesters/a.json", "internal/requesters.md"]) {
      expect(isRequesterPath(path), path).toBe(false);
    }
  });
});

describe("requesterFileName", () => {
  it("makes a slug of the item id, unique among the names taken", () => {
    expect(requesterFileName("item:commit:7eefbafc", new Set())).toBe("item-commit-7eefbafc.json");
    expect(requesterFileName("../../etc/passwd", new Set())).toBe("etc-passwd.json");
    expect(requesterFileName("éé", new Set())).toBe("ee.json");
    expect(requesterFileName("!!!", new Set())).toBe("item.json");
    expect(requesterFileName("a", new Set(["a.json", "a-2.json"]))).toBe("a-3.json");
    expect(requesterFileName("x".repeat(200), new Set())).toHaveLength(65);
  });
});

describe("saveRequesterNotes and readRequesterNotes", () => {
  it("writes and reads the files, and removes those a run no longer makes", async () => {
    await saveRequesterNotes(
      dir,
      new Map([
        ["a.json", notes("a")],
        ["b.json", notes("b")],
      ]),
    );
    expect([...(await readRequesterNotes(dir)).keys()]).toEqual(["a.json", "b.json"]);
    await saveRequesterNotes(dir, new Map([["b.json", notes("b")]]));
    expect(await readdir(join(dir, REQUESTERS_DIR))).toEqual(["b.json"]);
    await saveRequesterNotes(dir, new Map());
    expect(await readdir(join(dir, REQUESTERS_DIR))).toEqual([]);
  });

  it("reads nothing from a bundle without the folder, and skips a file that does not parse", async () => {
    expect((await readRequesterNotes(dir)).size).toBe(0);
    await mkdir(join(dir, REQUESTERS_DIR), { recursive: true });
    await writeFile(join(dir, REQUESTERS_DIR, "bad.json"), "{ not json");
    await writeFile(join(dir, REQUESTERS_DIR, "other.json"), '{"schemaVersion": 2}');
    expect((await readRequesterNotes(dir)).size).toBe(0);
  });

  it("refuses a folder that is a symlink", async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), "justshipped-requesters-elsewhere-"));
    try {
      await mkdir(join(dir, "internal"), { recursive: true });
      await symlink(elsewhere, join(dir, REQUESTERS_DIR));
      await expect(readRequesterNotes(dir)).rejects.toThrow(/symlink/);
      await expect(saveRequesterNotes(dir, new Map([["a.json", notes("a")]]))).rejects.toThrow(
        /symlink/,
      );
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });
});

describe("removeRequesterNotes", () => {
  it("removes the folder and all it holds, and does nothing when it is missing", async () => {
    await removeRequesterNotes(dir);
    await saveRequesterNotes(dir, new Map([["a.json", notes("a")]]));
    await writeFile(join(dir, REQUESTERS_DIR, "leftover.txt"), "sent\n");
    await removeRequesterNotes(dir);
    expect(existsSync(join(dir, REQUESTERS_DIR))).toBe(false);
    expect(existsSync(join(dir, "internal"))).toBe(true);
    expect(existsSync(join(dir, "changelog.md"))).toBe(true);
  });

  it("refuses a folder that is a symlink and never follows one inside it", async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), "justshipped-requesters-elsewhere-"));
    try {
      await writeFile(join(elsewhere, "keep.json"), "{}");
      await mkdir(join(dir, "internal"), { recursive: true });
      await symlink(elsewhere, join(dir, REQUESTERS_DIR));
      await expect(removeRequesterNotes(dir)).rejects.toThrow(/symlink/);
      expect(existsSync(join(elsewhere, "keep.json"))).toBe(true);

      await rm(join(dir, REQUESTERS_DIR));
      await mkdir(join(dir, REQUESTERS_DIR));
      await symlink(elsewhere, join(dir, REQUESTERS_DIR, "linked"));
      await removeRequesterNotes(dir);
      expect(existsSync(join(dir, REQUESTERS_DIR))).toBe(false);
      expect(existsSync(join(elsewhere, "keep.json"))).toBe(true);
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });
});

describe("public copies", () => {
  beforeEach(async () => {
    await mkdir(join(dir, "internal"), { recursive: true });
    await writeFile(join(dir, "internal", "support.md"), "Memo\n");
    await saveRequesterNotes(dir, new Map([["a.json", notes("a")]]));
  });

  it("leave the notes out, even a copy that keeps internal/", async () => {
    for (const keepInternal of [false, true]) {
      await withPublicBundle(
        dir,
        async (copy) => {
          expect(existsSync(join(copy, REQUESTERS_DIR))).toBe(false);
          expect(existsSync(join(copy, "internal", "support.md"))).toBe(keepInternal);
        },
        { keepInternal },
      );
    }
  });

  it("hand a target that sees internal/ a copy, never the folder itself", async () => {
    expect(await needsCopy(dir, [])).toBe(true);
    await withTargetBundle(dir, true, async (handle) => {
      expect(handle.dir).not.toBe(dir);
      expect(handle.source).toBe(dir);
      expect(existsSync(join(handle.dir, REQUESTERS_DIR))).toBe(false);
      expect(existsSync(join(handle.dir, "internal", "support.md"))).toBe(true);
    });
  });
});
