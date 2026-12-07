// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Config,
  type Ctx,
  defineTargetPlugin,
  type ReleaseBundle,
  type TargetPlugin,
} from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { publishTargets } from "../generate/publish";
import { readBundle, writeBundle } from "./bundle";
import {
  isInternalPath,
  namesInternal,
  publicRelease,
  SUPPORT_MEMO,
  targetSeesInternal,
  withPublicBundle,
} from "./internal";

const MEMO = "Tell customers the streak fix lands on Friday. Do not mention the outage.";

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
  outputs: {
    changelog: { path: "changelog.md" },
    social: [],
    images: [],
    versions: { support: { path: SUPPORT_MEMO }, developer: { path: "developer.md" } },
  },
  fileHashes: {},
  overrides: [
    { kind: "text", target: SUPPORT_MEMO, value: MEMO, generated: "The memo as written." },
    { kind: "text", target: "changelog.md", value: "## New\n\n- Streak reminders\n" },
    { kind: "exclude", changeId: "commit:a1" },
  ],
};

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-internal-"));
  await writeBundle(dir, release, {
    "changelog.md": "## New\n\n- Streak reminders\n",
    "developer.md": "## Changes\n\n- Streak reminders (#12)\n",
    [SUPPORT_MEMO]: `${MEMO}\n`,
    "internal/notes/more.md": "More for the team.\n",
  });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function walk(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1))
    .sort();
}

describe("isInternalPath", () => {
  it("is true for the folder and anything in it, in any case or spelling", () => {
    for (const path of [
      "internal",
      "internal/support.md",
      "./internal/a/b.md",
      "Internal/x.md",
      "sub/../internal/support.md",
      "social/./../Internal/support.md",
      "../internal/support.md",
      "../post.md",
    ]) {
      expect(isInternalPath(path)).toBe(true);
    }
    for (const path of [
      "internals/x.md",
      "changelog.md",
      "fr/internal/x.md",
      "developer.md",
      "internal/../post.md",
    ]) {
      expect(isInternalPath(path)).toBe(false);
    }
  });
});

describe("publicRelease", () => {
  it("drops every output, hash and text edit that names internal/ and keeps the rest", async () => {
    const saved = await readBundle(dir);
    expect(namesInternal(saved)).toBe(true);
    const shown = publicRelease(saved);
    expect(namesInternal(shown)).toBe(false);
    expect(shown.outputs.versions).toEqual({ developer: { path: "developer.md" } });
    expect(Object.keys(shown.fileHashes).sort()).toEqual(["changelog.md", "developer.md"]);
    expect(shown.overrides.map((override) => override.kind)).toEqual(["text", "exclude"]);
    expect(JSON.stringify(shown)).not.toContain(MEMO);
    const claim = { start: 0, end: 4, status: "unsupported" as const, reason: "", changeIds: [] };
    const withClaims = publicRelease({
      ...saved,
      claims: [
        { ...claim, file: SUPPORT_MEMO, text: MEMO, by: "rule" },
        { ...claim, file: "changelog.md", text: "Streak reminders", by: "rule" },
      ],
    });
    expect(withClaims.claims?.map((kept) => kept.file)).toEqual(["changelog.md"]);
    expect(JSON.stringify(shown)).not.toContain("internal/");
  });

  it("leaves out versions altogether when only the memo was written", () => {
    const shown = publicRelease({
      ...release,
      outputs: { ...release.outputs, versions: { support: { path: SUPPORT_MEMO } } },
    });
    expect(shown.outputs).not.toHaveProperty("versions");
  });
});

describe("withPublicBundle", () => {
  it("hands over a copy without internal/ and with a public release.json, then removes it", async () => {
    let seen = "";
    const files = await withPublicBundle(dir, async (copy) => {
      seen = copy;
      const all = await walk(copy);
      const manifest = await readFile(join(copy, "release.json"), "utf8");
      return { all, manifest, bundle: await readBundle(copy) };
    });
    expect(files.all).toEqual(["changelog.md", "developer.md", "release.json"]);
    expect(files.manifest).not.toContain("internal/");
    expect(files.manifest).not.toContain(MEMO);
    // Hashes stay as recorded, so an edited file still reads as edited.
    const own = await readBundle(dir);
    expect(files.bundle.fileHashes["changelog.md"]).toBe(own.fileHashes["changelog.md"]);
    expect(existsSync(seen)).toBe(false);
    // The bundle itself is untouched.
    expect(await walk(dir)).toContain(SUPPORT_MEMO);
  });

  it("links a large file into the copy instead of copying its bytes", async () => {
    const clip = join(dir, "video", "release-vertical.mp4");
    await mkdir(join(dir, "video"));
    await writeFile(clip, new Uint8Array(256 * 1024).fill(7));
    const linked = await withPublicBundle(dir, async (copy) => {
      const [own, copied] = await Promise.all([
        stat(clip),
        stat(join(copy, "video", "release-vertical.mp4")),
      ]);
      return { own, copied, manifest: await stat(join(copy, "release.json")) };
    });
    // Windows reports no inode numbers a test can compare.
    if (process.platform !== "win32") {
      expect(linked.copied.ino).toBe(linked.own.ino);
      expect(linked.copied.nlink).toBeGreaterThanOrEqual(2);
      // release.json is written fresh, never linked to the bundle's own.
      expect(linked.manifest.ino).not.toBe((await stat(join(dir, "release.json"))).ino);
    }
    // The copy is gone and the bundle's file is whole again, linked to nothing.
    const after = await stat(clip);
    expect(after.size).toBe(256 * 1024);
    if (process.platform !== "win32") expect(after.nlink).toBe(1);
  });

  it("removes the copy when the work fails", async () => {
    let seen = "";
    await expect(
      withPublicBundle(dir, async (copy) => {
        seen = copy;
        throw new Error("target failed");
      }),
    ).rejects.toThrow("target failed");
    expect(existsSync(seen)).toBe(false);
  });

  it("leaves out published.json, the run's own record", async () => {
    await writeFile(join(dir, "published.json"), '{ "schemaVersion": 1, "targets": {} }\n');
    const all = await withPublicBundle(dir, walk);
    expect(all).not.toContain("published.json");
  });

  it("refuses a bundle with a symlink in it", async () => {
    await symlink(join(dir, "changelog.md"), join(dir, "linked.md"));
    await expect(withPublicBundle(dir, walk)).rejects.toThrow(/symlink/);
  });
});

describe("targetSeesInternal", () => {
  const make = (id: string) =>
    defineTargetPlugin({
      id,
      kind: "target",
      version: "0.0.0",
      capabilities: { drafts: false, approval: false, media: "none", channels: [] },
      settings: z.object({ include_internal: z.boolean().default(false) }),
      async plan() {
        return { summary: "", actions: [] };
      },
      async publish() {
        return { links: [], ids: {} };
      },
    });
  const folder = make("folder");
  const zip = make("zip");
  const webhook = make("webhook");

  it("is true only for the first-party folder and zip targets with include_internal", () => {
    const firstParty = [folder, zip, webhook];
    expect(targetSeesInternal(folder, { include_internal: true }, firstParty)).toBe(true);
    expect(targetSeesInternal(zip, { include_internal: true }, firstParty)).toBe(true);
    expect(targetSeesInternal(folder, { include_internal: false }, firstParty)).toBe(false);
    expect(targetSeesInternal(folder, {}, firstParty)).toBe(false);
    expect(targetSeesInternal(webhook, { include_internal: true }, firstParty)).toBe(false);
    // A plugin that only takes the name is not the first-party one.
    expect(targetSeesInternal(make("folder"), { include_internal: true }, firstParty)).toBe(false);
  });
});

describe("publishTargets and internal/", () => {
  const ctx: Ctx = {
    cwd: "/repo",
    fetch: () => Promise.reject(new Error("no network in tests")),
    env: () => undefined,
    signal: new AbortController().signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  /** A target that records every file it was handed. */
  function recording(id: string): { plugin: TargetPlugin; seen: string[][] } {
    const seen: string[][] = [];
    const plugin = defineTargetPlugin({
      id,
      kind: "target",
      version: "0.0.0",
      capabilities: { drafts: true, approval: false, media: "none", channels: [] },
      settings: z.object({ include_internal: z.boolean().default(false) }),
      async plan(_ctx, handle) {
        seen.push(await walk(handle.dir));
        return { summary: "", actions: [] };
      },
      async publish(_ctx, handle) {
        seen.push(await walk(handle.dir));
        return { links: [], ids: {} };
      },
    });
    return { plugin, seen };
  }

  it("makes one public copy for a plan across several targets", async () => {
    const handed: string[] = [];
    const targets = ["pebble-a", "pebble-b", "pebble-c"].map((id) =>
      defineTargetPlugin({
        id,
        kind: "target",
        version: "0.0.0",
        capabilities: { drafts: true, approval: false, media: "none", channels: [] },
        settings: z.object({}),
        async plan(_ctx, handle) {
          handed.push(handle.dir);
          return { summary: "", actions: [] };
        },
        async publish() {
          return { links: [], ids: {} };
        },
      }),
    );
    await publishTargets({
      dir,
      config: Config.parse({ targets: targets.map((target) => ({ plugin: target.id })) }),
      configFile: "justshipped.config.yaml",
      targets,
      plan: true,
      ctx,
      now: () => new Date("2026-05-04T12:00:00.000Z"),
    });
    expect(handed).toHaveLength(3);
    expect(new Set(handed).size).toBe(1);
    expect(handed[0]).not.toBe(dir);
    expect(existsSync(handed[0] as string)).toBe(false);
  });

  it("hands every target a public copy unless it is folder or zip with include_internal", async () => {
    const folder = recording("folder");
    const scheduler = recording("pebble-drafts");
    for (const plan of [true, false]) {
      await publishTargets({
        dir,
        config: Config.parse({
          targets: [
            { plugin: "folder", include_internal: true },
            { plugin: "pebble-drafts", include_internal: true },
            { plugin: "folder", id: "public-folder" },
          ],
        }),
        configFile: "justshipped.config.yaml",
        targets: [folder.plugin, scheduler.plugin],
        plan,
        ctx,
        now: () => new Date("2026-05-04T12:00:00.000Z"),
      });
    }
    // Plan, then publish: each time the whole folder, then the public one.
    expect(folder.seen).toHaveLength(4);
    for (const [index, files] of folder.seen.entries()) {
      if (index % 2 === 0) expect(files).toContain(SUPPORT_MEMO);
      else expect(files.some(isInternalPath)).toBe(false);
    }
    expect(scheduler.seen).toHaveLength(2);
    for (const files of scheduler.seen) expect(files.some(isInternalPath)).toBe(false);
  });
});
