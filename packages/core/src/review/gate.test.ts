// SPDX-License-Identifier: Apache-2.0
// `require_approval` through a publish: a target is gated by the plugin it resolves to, never by
// the id its config entry gives it, and a roundup's copy holds no text that was not approved.
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  Config,
  type Ctx,
  defineTargetPlugin,
  type ReleaseBundle,
  type RoundupBundle,
} from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { writeBundle } from "../bundle";
import { PUBLISHED_JSON, publishTargets } from "../generate/publish";
import { ROUNDUP_JSON, writeRoundup } from "../roundup/manifest";
import { withRoundupAsRelease } from "../roundup/publish";
import { gateSkip, roundupWithout } from "./gate";
import { reviewPieces, setReviewState } from "./reviews";

const NOW = () => new Date("2026-12-05T10:00:00.000Z");

const release: ReleaseBundle = {
  schemaVersion: 1,
  app: "Pebble",
  version: "2.0.0",
  prerelease: false,
  languages: ["en"],
  range: { from: "v1.9.0", to: "v2.0.0" },
  generatedAt: "2026-12-04T12:00:00.000Z",
  generator: { name: "justshipped", version: "0.0.0" },
  model: null,
  changes: [],
  items: [],
  genericLine: null,
  securityLine: null,
  outputs: {
    changelog: { path: "changelog.md" },
    post: { path: "post.md" },
    social: [{ channel: "x", path: "social/x.md", images: [] }],
    images: [],
  },
  fileHashes: {},
  overrides: [],
};

const RELEASE_FILES = {
  "changelog.md": "## New\n\n- Streak reminders\n",
  "post.md": "# Pebble 2.0\n\nStreaks remind you.\n",
  "social/x.md": "Pebble 2.0 reminds you of your streak.\n",
};

const EDITED = "Pebble 2.0 is the best habit tracker ever made, unreviewed.";

const roundupManifest: RoundupBundle = {
  schemaVersion: 1,
  app: "Pebble",
  name: "2026-11",
  period: "November 2026",
  range: { from: "2026-11-01", to: "2026-11-30" },
  languages: ["en"],
  generatedAt: "2026-12-01T12:00:00.000Z",
  generator: { name: "justshipped", version: "0.0.0" },
  sources: [],
  items: [],
  model: null,
  outputs: {
    post: { path: "post.md" },
    social: [{ channel: "x", path: "social/x.md", images: [] }],
    images: [],
  },
  fileHashes: {},
  overrides: [
    { kind: "text", target: "post.md", value: `# November\n\n${EDITED}\n`, generated: "# Nov\n" },
  ],
};

const ROUNDUP_FILES = {
  "post.md": "# November\n\nStreak reminders arrived.\n",
  "social/x.md": "Pebble in November: streak reminders.\n",
};

function makeCtx(warnings: string[]): Ctx {
  return {
    cwd: "/repo",
    fetch: () => Promise.reject(new Error("no network in tests")),
    env: () => undefined,
    signal: new AbortController().signal,
    logger: { debug() {}, info() {}, warn: (message) => warnings.push(message), error() {} },
  };
}

/** A target that records every file it is handed, with its text. */
function capture(id: string, seen: Map<string, string>[]) {
  return defineTargetPlugin({
    id,
    kind: "target",
    version: "0.0.0",
    capabilities: { drafts: true, approval: false, media: "none", channels: [] },
    settings: z.object({}).passthrough(),
    async plan() {
      return { summary: "", actions: [] };
    },
    async publish(_ctx, handle) {
      const files = new Map<string, string>();
      for (const entry of await readdir(handle.dir, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const path = join(entry.parentPath, entry.name);
        files.set(relative(handle.dir, path).replace(/\\/g, "/"), await readFile(path, "utf8"));
      }
      seen.push(files);
      return { links: [], ids: {} };
    },
  });
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-gate-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function publish(
  targets: unknown[],
  rest: Partial<Parameters<typeof publishTargets>[0]> & { warnings?: string[] } = {},
) {
  const { warnings = [], ...options } = rest;
  return publishTargets({
    dir,
    config: Config.parse({ app: { name: "Pebble" }, targets, review: { require_approval: true } }),
    configFile: "justshipped.config.yaml",
    targets: [],
    plan: false,
    ctx: makeCtx(warnings),
    now: NOW,
    ...options,
  });
}

describe("require_approval on a release", () => {
  beforeEach(async () => {
    await writeBundle(dir, release, RELEASE_FILES);
  });

  it("skips an exec target named like a first-party target while the changelog waits", async () => {
    const pieces = reviewPieces(release.outputs);
    // The pieces the first-party devto and buffer targets send are approved.
    for (const piece of ["post", "social-x"]) {
      await setReviewState(dir, pieces, { piece, state: "approved", author: "Ana", now: NOW });
    }
    // A command that cannot run: were either target run, the publish would fail.
    const command = [join(dir, "no-such-command")];
    const outcomes = await publish([
      { plugin: "exec", id: "devto", command },
      { plugin: "exec", id: "buffer", command },
    ]);
    expect(outcomes).toEqual([
      { id: "devto", plugin: "devto", skipped: "Not approved yet: Changelog." },
      { id: "buffer", plugin: "buffer", skipped: "Not approved yet: Changelog." },
    ]);
    expect(existsSync(join(dir, PUBLISHED_JSON))).toBe(false);
  });

  it("skips an exec target named after a scheduler when the bundle has no social posts", async () => {
    const plain: ReleaseBundle = {
      ...release,
      outputs: { changelog: { path: "changelog.md" }, social: [], images: [] },
    };
    await writeBundle(dir, plain, { "changelog.md": RELEASE_FILES["changelog.md"] });
    const outcomes = await publish([
      { plugin: "exec", id: "buffer", command: [join(dir, "no-such-command")] },
    ]);
    expect(outcomes).toEqual([
      { id: "buffer", plugin: "buffer", skipped: "Not approved yet: Changelog." },
    ]);
  });

  it("says in the outcome what a plugin of your own with a first-party id leaves out", async () => {
    const pieces = reviewPieces(release.outputs);
    await setReviewState(dir, pieces, {
      piece: "changelog",
      state: "approved",
      author: "Ana",
      now: NOW,
    });
    const seen: Map<string, string>[] = [];
    const devto = capture("devto", seen);
    const warnings: string[] = [];
    const outcomes = await publish([{ plugin: "pebble-devto", id: "devto" }], {
      loadPlugin: async () => devto,
      warnings,
    });
    const note = "Left out, not approved yet: X post, Blog post.";
    expect(outcomes).toEqual([{ id: "devto", plugin: "devto", links: [], ids: {}, leftOut: note }]);
    // The outcome carries it and the command prints it once: it is not also a warning.
    expect(warnings.join("\n")).not.toContain("Left out");
    expect([...(seen[0]?.keys() ?? [])].sort()).toEqual(["changelog.md", "release.json"]);
  });
});

describe("require_approval on a roundup", () => {
  beforeEach(async () => {
    await writeRoundup(dir, roundupManifest, ROUNDUP_FILES);
    // A person's edit to the post, not approved.
    await writeFile(join(dir, "post.md"), `# November\n\n${EDITED}\n`);
    const pieces = reviewPieces(roundupManifest.outputs);
    await setReviewState(dir, pieces, {
      piece: "social-x",
      state: "approved",
      author: "Ana",
      now: NOW,
    });
  });

  it("hands a target no text of a piece that is not approved, roundup.json included", async () => {
    const seen: Map<string, string>[] = [];
    const folder = capture("pebble-folder", seen);
    const warnings: string[] = [];
    const outcomes = await publish([{ plugin: "pebble-folder" }], {
      targets: [folder],
      warnings,
    });
    expect(outcomes[0]?.leftOut).toBe("Left out, not approved yet: Blog post.");
    const files = seen[0];
    expect(files).toBeDefined();
    for (const [path, text] of files ?? []) {
      expect(text, path).not.toContain(EDITED);
      expect(text, path).not.toContain("Streak reminders arrived");
    }
    expect(files?.has("post.md")).toBe(false);
    expect(files?.get("social/x.md")).toBe(ROUNDUP_FILES["social/x.md"]);
    const handed = JSON.parse(files?.get(ROUNDUP_JSON) ?? "{}") as RoundupBundle;
    expect(handed.outputs.post).toBeUndefined();
    expect(handed.outputs.social.map((post) => post.channel)).toEqual(["x"]);
    expect(Object.keys(handed.fileHashes)).toEqual(["social/x.md"]);
    expect(handed.overrides).toEqual([]);
  });

  it("leaves out a piece's files however its path is spelled", () => {
    const aliased: RoundupBundle = {
      ...roundupManifest,
      outputs: { ...roundupManifest.outputs, post: { path: "./post.md" } },
      fileHashes: { "post.md": "a", "social//x.md": "b" },
      overrides: [
        { kind: "text", target: "Post.md", value: EDITED, generated: "" },
        { kind: "text", target: "social/./x.md", value: EDITED, generated: "" },
      ],
    };
    const leftOut = reviewPieces(aliased.outputs).filter((piece) => piece.id === "post");
    const handed = roundupWithout(aliased, leftOut);
    expect(handed.outputs.post).toBeUndefined();
    expect(Object.keys(handed.fileHashes)).toEqual(["social//x.md"]);
    expect(handed.overrides).toEqual([aliased.overrides[1]]);
  });

  it("reads . and .. segments in a text edit's path, and drops one that leaves the bundle", () => {
    const aliased: RoundupBundle = {
      ...roundupManifest,
      fileHashes: { "sub/../post.md": "a", "../post.md": "b", "social/x.md": "c" },
      overrides: [
        { kind: "text", target: "sub/../post.md", value: EDITED, generated: "" },
        { kind: "text", target: "./post.md", value: EDITED, generated: "" },
        { kind: "text", target: "social/../post.md", value: EDITED, generated: "" },
        { kind: "text", target: "../post.md", value: EDITED, generated: "" },
        { kind: "text", target: "social/x.md", value: "Kept.", generated: "" },
      ],
    };
    const leftOut = reviewPieces(aliased.outputs).filter((piece) => piece.id === "post");
    const handed = roundupWithout(aliased, leftOut);
    expect(Object.keys(handed.fileHashes)).toEqual(["social/x.md"]);
    expect(handed.overrides).toEqual([aliased.overrides[4]]);
    expect(JSON.stringify(handed)).not.toContain(EDITED);
  });

  it("copies roundup.json as it is when nothing is left out", async () => {
    const bytes = await readFile(join(dir, ROUNDUP_JSON), "utf8");
    const staged = await withRoundupAsRelease(dir, async (copy) =>
      readFile(join(copy, ROUNDUP_JSON), "utf8"),
    );
    expect(staged).toBe(bytes);
  });
});

describe("the fastlane target's pieces", () => {
  const fastlane = defineTargetPlugin({
    id: "fastlane",
    kind: "target",
    version: "0.0.0",
    capabilities: { drafts: false, approval: false, media: "none", channels: [] },
    settings: z.object({}).passthrough(),
    async plan() {
      return { summary: "", actions: [] };
    },
    async publish() {
      return { links: [], ids: {} };
    },
  });
  const piece = (id: string, label: string) => ({ id, label }) as never;
  const gate = {
    pieces: [piece("app-store", "App Store text"), piece("play", "Google Play text")],
    unapproved: [piece("play", "Google Play text")],
  };

  it("waits only for the text of the stores it writes", () => {
    expect(gateSkip(fastlane, [fastlane], gate, { stores: ["app_store"] })).toBeUndefined();
    expect(gateSkip(fastlane, [fastlane], gate, { stores: ["app_store", "play"] })).toBe(
      "Not approved yet: Google Play text.",
    );
    // Without a stores setting it writes both, so it waits for both.
    expect(gateSkip(fastlane, [fastlane], gate, {})).toBe("Not approved yet: Google Play text.");
  });
});
