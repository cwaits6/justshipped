// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Config,
  type Ctx,
  defineTargetPlugin,
  PartlyReadError,
  type ReleaseBundle,
} from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { writeBundle } from "../bundle";
import { withPublicBundle } from "../bundle/internal";
import { pastPostsSection, voiceSection } from "../write/prompts";
import {
  cleanPost,
  ENGAGEMENT_JSON,
  engagementLessons,
  ownPosts,
  parseEngagement,
  refreshEngagement,
  writeEngagement,
} from "./engagement";
import { publishedText } from "./publish";

const NOW = new Date("2026-12-05T12:00:00.000Z");

function release(version: string, generatedAt: string): ReleaseBundle {
  return {
    schemaVersion: 1,
    app: "Pebble",
    version,
    prerelease: false,
    languages: ["en"],
    range: { from: null, to: `v${version}` },
    generatedAt,
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [],
    genericLine: null,
    securityLine: null,
    outputs: {
      changelog: { path: "changelog.md" },
      social: [
        { channel: "x", path: "social/x.md", images: ["images/x.png"] },
        { channel: "linkedin", path: "social/linkedin.md", images: [] },
      ],
      images: [],
    },
    fileHashes: {},
    overrides: [],
  };
}

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-engagement-core-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function bundleAt(version: string, generatedAt = "2026-12-01T12:00:00.000Z") {
  const dir = join(root, version);
  await writeBundle(dir, release(version, generatedAt), {
    "changelog.md": "## New\n",
    "social/x.md": "Short post.\n",
    "social/linkedin.md": `${"A longer post about streaks. ".repeat(6)}\n`,
    "images/x.json": JSON.stringify({ template: "feature-card", fields: {} }),
  });
  return dir;
}

function silentCtx(warnings: string[] = []): Ctx {
  return {
    cwd: root,
    fetch: (() => Promise.reject(new Error("no network"))) as typeof fetch,
    env: () => undefined,
    signal: new AbortController().signal,
    logger: { debug() {}, info() {}, warn: (m) => void warnings.push(m), error() {} },
  };
}

describe("cleaning what a target answers", () => {
  it("keeps whole numbers, an https address and a time, and nothing else", () => {
    expect(
      cleanPost({
        channel: "x",
        postId: "p1",
        url: "https://x.com/pebble/status/1#top",
        at: "2026-12-01T15:00:00Z",
        impressions: 12.6,
        likes: -1,
        reposts: Number.NaN,
        replies: "3",
        clicks: 4,
        comments: [{ author: "someone", text: "hi" }],
        followers: 1000,
      }),
    ).toEqual({
      channel: "x",
      postId: "p1",
      url: "https://x.com/pebble/status/1",
      at: "2026-12-01T15:00:00.000Z",
      impressions: 13,
      clicks: 4,
    });
    expect(cleanPost({ channel: "x", postId: "p1", url: "http://x.com/1" })).toEqual({
      channel: "x",
      postId: "p1",
    });
    expect(cleanPost({ channel: "x", postId: "p1", url: "https://u:p@x.com/1" })).toEqual({
      channel: "x",
      postId: "p1",
    });
    expect(cleanPost({ channel: "x\u0000", postId: "p1" })).toBeUndefined();
  });

  it("keeps only the posts that were asked about, once each", () => {
    const asked = [{ channel: "x", postId: "p1" }];
    expect(
      ownPosts(
        [
          { channel: "x", postId: "p1", likes: 2 },
          { channel: "x", postId: "p1", likes: 99 },
          { channel: "x", postId: "someone-else", likes: 5 },
          { channel: "linkedin", postId: "p1", likes: 5 },
        ],
        asked,
      ),
    ).toEqual([{ channel: "x", postId: "p1", likes: 2 }]);
    expect(ownPosts("not a list", asked)).toEqual([]);
  });

  it("reads a file back cleaned, and refuses one that is not", () => {
    expect(parseEngagement("{")).toBeUndefined();
    expect(parseEngagement(JSON.stringify({ schemaVersion: 2, targets: {} }))).toBeUndefined();
    const file = parseEngagement(
      JSON.stringify({
        schemaVersion: 1,
        readAt: "2026-12-05T12:00:00.000Z",
        targets: {
          buffer: {
            readAt: "2026-12-05T12:00:00.000Z",
            posts: [{ channel: "x", postId: "b1", likes: 3, note: "hi" }],
          },
        },
      }),
    );
    expect(file?.targets.buffer?.posts).toEqual([{ channel: "x", postId: "b1", likes: 3 }]);
  });
});

describe("refreshEngagement", () => {
  function counting() {
    const asked: unknown[] = [];
    const plugin = defineTargetPlugin({
      id: "pebble-drafts",
      kind: "target",
      version: "0.0.0",
      settings: z.object({ existing: z.record(z.string(), z.string()).default({}) }),
      capabilities: { drafts: true, approval: false, media: "none", channels: [] },
      async plan() {
        return { summary: "", actions: [] };
      },
      async publish() {
        return { links: [], ids: {} };
      },
      async metrics(_ctx, request) {
        asked.push(request.posts.map((post) => post.postId));
        return request.posts.map((post) => ({ ...post, likes: 1 }));
      },
    });
    return { plugin, asked };
  }

  it("asks each target about its recorded posts only, up to the cap, and writes the file", async () => {
    const dir = await bundleAt("1.0.0");
    await writeFile(
      join(dir, "published.json"),
      publishedText({
        a: { publishedAt: "", links: [], ids: { x: "a1", linkedin: "a2" } },
        b: { publishedAt: "", links: [], ids: { x: "b1" } },
      }),
    );
    const { plugin, asked } = counting();
    const warnings: string[] = [];
    const { file, outcomes } = await refreshEngagement({
      dir,
      config: Config.parse({
        app: { name: "Pebble" },
        targets: [
          { plugin: "pebble-drafts", id: "a" },
          { plugin: "pebble-drafts", id: "b" },
        ],
      }),
      configFile: "justshipped.config.yaml",
      targets: [plugin],
      ctx: silentCtx(warnings),
      now: () => NOW,
      maxPosts: 2,
    });
    expect(asked).toEqual([["a1", "a2"]]);
    expect(outcomes.map((outcome) => [outcome.id, outcome.asked, outcome.skipped])).toEqual([
      ["a", 2, undefined],
      ["b", 0, "the limit of 2 posts per refresh was reached"],
    ]);
    expect(warnings).toEqual(["1 post(s) were not asked about: a refresh reads at most 2."]);
    expect(file.targets.a?.posts).toHaveLength(2);
    expect(JSON.parse(await readFile(join(dir, ENGAGEMENT_JSON), "utf8"))).toEqual(file);
  });

  it("records which networks each target's numbers cover", async () => {
    const dir = await bundleAt("1.0.0");
    await writeFile(
      join(dir, "published.json"),
      publishedText({
        social: { publishedAt: "", links: [], ids: { x: "a1", linkedin: "a2" } },
        mail: { publishedAt: "", links: [], ids: { campaign: "c1" } },
      }),
    );
    const { plugin } = counting();
    const email = { ...counting().plugin, id: "pebble-mail", metricsCovers: ["email"] };
    const { file, outcomes } = await refreshEngagement({
      dir,
      config: Config.parse({
        app: { name: "Pebble" },
        targets: [
          { plugin: "pebble-drafts", id: "social" },
          { plugin: "pebble-mail", id: "mail" },
        ],
      }),
      configFile: "justshipped.config.yaml",
      targets: [plugin, email],
      ctx: silentCtx(),
      now: () => NOW,
    });
    expect(outcomes.map((outcome) => [outcome.id, outcome.covers])).toEqual([
      ["social", ["x", "linkedin"]],
      ["mail", ["email"]],
    ]);
    expect(file.targets.mail?.covers).toEqual(["email"]);
    expect(parseEngagement(await readFile(join(dir, ENGAGEMENT_JSON), "utf8"))).toEqual(file);
    // An email campaign is learned from as the channel it covers.
    const later = await bundleAt("1.1.0", "2026-12-02T12:00:00.000Z");
    expect(await engagementLessons(root, later)).toContain("- channel email: 1 post(s)");
  });

  it("covers the networks of the posts it keeps, not only the ones a capped refresh read", async () => {
    const dir = await bundleAt("1.0.0");
    await writeFile(
      join(dir, "published.json"),
      publishedText({ a: { publishedAt: "", links: [], ids: { x: "a1", linkedin: "a2" } } }),
    );
    const { plugin } = counting();
    const run = (now: Date, maxPosts?: number) =>
      refreshEngagement({
        dir,
        config: Config.parse({
          app: { name: "Pebble" },
          targets: [{ plugin: "pebble-drafts", id: "a" }],
        }),
        configFile: "config",
        targets: [plugin],
        ctx: silentCtx(),
        now: () => now,
        ...(maxPosts === undefined ? {} : { maxPosts }),
      });
    await run(NOW);
    const { file, outcomes } = await run(new Date("2026-12-06T12:00:00.000Z"), 1);
    expect(outcomes[0]?.covers).toHaveLength(1);
    expect(file.targets.a?.posts).toHaveLength(2);
    expect([...(file.targets.a?.covers ?? [])].sort()).toEqual(["linkedin", "x"]);
  });

  it("reports a failing target and keeps what an earlier refresh read", async () => {
    const dir = await bundleAt("1.0.0");
    await writeFile(
      join(dir, "published.json"),
      publishedText({ a: { publishedAt: "", links: [], ids: { x: "a1" } } }),
    );
    await writeEngagement(dir, {
      schemaVersion: 1,
      readAt: "2026-12-01T00:00:00.000Z",
      targets: {
        a: {
          readAt: "2026-12-01T00:00:00.000Z",
          posts: [{ channel: "x", postId: "a1", likes: 7 }],
        },
      },
    });
    const failing = defineTargetPlugin({
      ...counting().plugin,
      async metrics() {
        throw new Error("Pebble answered 401 (check the token in PEBBLE_TOKEN)");
      },
    });
    const warnings: string[] = [];
    const { file, outcomes } = await refreshEngagement({
      dir,
      config: Config.parse({
        app: { name: "Pebble" },
        targets: [{ plugin: "pebble-drafts", id: "a" }],
      }),
      configFile: "config",
      targets: [failing],
      ctx: silentCtx(warnings),
      now: () => NOW,
    });
    expect(warnings).toEqual([
      'Target "a": engagement not read; it failed: Pebble answered 401 (check the token in PEBBLE_TOKEN)',
    ]);
    expect(file.targets.a?.posts).toEqual([{ channel: "x", postId: "a1", likes: 7 }]);
    // Not read, so it covers nothing this time.
    expect(outcomes[0]?.covers).toBeUndefined();
  });

  it("keeps what a target read before it stopped, and asks about the rest first next time", async () => {
    const dir = await bundleAt("1.0.0");
    await writeFile(
      join(dir, "published.json"),
      publishedText({
        a: { publishedAt: "", links: [], ids: { x: "a1", linkedin: "a2", bluesky: "a3" } },
      }),
    );
    const asked: string[][] = [];
    const stopping = defineTargetPlugin({
      ...counting().plugin,
      async metrics(_ctx, request) {
        asked.push(request.posts.map((post) => post.postId));
        const [first] = request.posts;
        throw new PartlyReadError("Pebble is rate limiting", [{ ...first, likes: 5 } as never]);
      },
    });
    const run = async (now: Date) => {
      const warnings: string[] = [];
      const result = await refreshEngagement({
        dir,
        config: Config.parse({
          app: { name: "Pebble" },
          targets: [{ plugin: "pebble-drafts", id: "a" }],
        }),
        configFile: "config",
        targets: [stopping],
        ctx: silentCtx(warnings),
        now: () => now,
      });
      return { ...result, warnings };
    };
    const first = await run(NOW);
    expect(first.warnings).toEqual([
      'Target "a": read 1 of 3 post(s), then it stopped: Pebble is rate limiting. The rest are asked about first on the next refresh.',
    ]);
    expect(first.file.targets.a?.posts).toEqual([
      { channel: "x", postId: "a1", likes: 5, readAt: NOW.toISOString() },
    ]);
    const later = new Date("2026-12-06T12:00:00.000Z");
    const second = await run(later);
    // The two never read go first; a1, read last time, goes last and keeps its numbers.
    expect(asked[1]).toEqual(["a2", "a3", "a1"]);
    expect(second.file.targets.a?.posts).toEqual([
      { channel: "linkedin", postId: "a2", likes: 5, readAt: later.toISOString() },
      { channel: "x", postId: "a1", likes: 5, readAt: NOW.toISOString() },
    ]);
  });

  it("stamps exactly the posts a stopped target says it dealt with", async () => {
    const dir = await bundleAt("1.0.0");
    await writeFile(
      join(dir, "published.json"),
      publishedText({
        a: {
          publishedAt: "",
          links: [],
          ids: { x: "a1", linkedin: "a2", bluesky: "a3", mastodon: "a4" },
        },
      }),
    );
    const asked: string[][] = [];
    const stopping = defineTargetPlugin({
      ...counting().plugin,
      async metrics(_ctx, request) {
        asked.push(request.posts.map((post) => post.postId));
        // It skipped a2 as unreadable, read a3, then stopped; it also names a post it was
        // never given, which the host ignores.
        throw new PartlyReadError(
          "Pebble is rate limiting",
          [{ channel: "bluesky", postId: "a3", likes: 2 }],
          {
            asked: [
              { channel: "linkedin", postId: "a2" },
              { channel: "bluesky", postId: "a3" },
              { channel: "x", postId: "someone-else" },
            ],
          },
        );
      },
    });
    const refresh = (now: Date) =>
      refreshEngagement({
        dir,
        config: Config.parse({
          app: { name: "Pebble" },
          targets: [{ plugin: "pebble-drafts", id: "a" }],
        }),
        configFile: "config",
        targets: [stopping],
        ctx: silentCtx(),
        now: () => now,
      });
    const { file } = await refresh(NOW);
    expect(file.targets.a?.asked).toEqual([
      { channel: "linkedin", postId: "a2", at: NOW.toISOString() },
      { channel: "bluesky", postId: "a3", at: NOW.toISOString() },
    ]);
    await refresh(new Date("2026-12-06T12:00:00.000Z"));
    // The two it never dealt with go first.
    expect(asked[1]).toEqual(["a1", "a4", "a2", "a3"]);
  });

  it("takes posts that never answer in turn, so posts with numbers are still refreshed", async () => {
    const dir = await bundleAt("1.0.0");
    // 30 posts that never get numbers (drafts, or gone), recorded before 5 that do.
    const silent = Array.from({ length: 30 }, (_, index) => [`s${index}`, `silent-${index}`]);
    const answering = Array.from({ length: 5 }, (_, index) => [`a${index}`, `answer-${index}`]);
    await writeFile(
      join(dir, "published.json"),
      publishedText({
        a: { publishedAt: "", links: [], ids: Object.fromEntries([...silent, ...answering]) },
      }),
    );
    const asked: string[][] = [];
    const limited = defineTargetPlugin({
      ...counting().plugin,
      metricsLimit: 25,
      async metrics(_ctx, request) {
        asked.push(request.posts.map((post) => post.postId));
        return request.posts
          .filter((post) => post.postId.startsWith("answer-"))
          .map((post) => ({ ...post, likes: asked.length }));
      },
    });
    const refresh = (day: number) =>
      refreshEngagement({
        dir,
        config: Config.parse({
          app: { name: "Pebble" },
          targets: [{ plugin: "pebble-drafts", id: "a" }],
        }),
        configFile: "config",
        targets: [limited],
        ctx: silentCtx(),
        now: () => new Date(Date.UTC(2026, 11, day, 12)),
      });
    await refresh(5);
    await refresh(6);
    expect(asked.map((posts) => posts.length)).toEqual([25, 25]);
    // Every post was asked about within two refreshes.
    expect(new Set(asked.flat()).size).toBe(35);
    expect(asked[1]?.slice(0, 10).sort()).toEqual(
      [...silent.slice(25), ...answering].map(([, id]) => id as string).sort(),
    );
    await refresh(7);
    const { file } = await refresh(8);
    // The posts with numbers came round again, and were read again.
    const answered = file.targets.a?.posts.filter((post) => post.postId.startsWith("answer-"));
    expect(answered?.map((post) => [post.likes, post.readAt])).toEqual(
      answering.map(() => [4, "2026-12-08T12:00:00.000Z"]),
    );
    expect(asked[2]?.some((id) => id.startsWith("answer-"))).toBe(false);
  });

  it("never hands engagement.json to a target", async () => {
    const dir = await bundleAt("1.0.0");
    await writeEngagement(dir, { schemaVersion: 1, readAt: "", targets: {} });
    await withPublicBundle(dir, async (copy) => {
      expect(await readdir(copy)).not.toContain(ENGAGEMENT_JSON);
    });
  });

  it("never hands a learned file copied into the bundle to a target either", async () => {
    const dir = await bundleAt("1.0.0");
    await writeFile(join(dir, "justshipped.learned.json"), "{}");
    await withPublicBundle(dir, async (copy) => {
      expect(await readdir(copy)).not.toContain("justshipped.learned.json");
    });
  });
});

describe("learning from earlier posts", () => {
  it("sums up earlier releases by channel, template and length, as numbers only", async () => {
    const older = await bundleAt("1.0.0", "2026-11-01T12:00:00.000Z");
    const current = await bundleAt("1.1.0", "2026-12-01T12:00:00.000Z");
    await writeEngagement(older, {
      schemaVersion: 1,
      readAt: "",
      targets: {
        buffer: {
          readAt: "",
          posts: [
            { channel: "x", postId: "b1", impressions: 1000, likes: 40 },
            { channel: "linkedin", postId: "b2", impressions: 300, likes: 4 },
          ],
        },
      },
    });
    // The bundle being written is never its own lesson.
    await writeEngagement(current, {
      schemaVersion: 1,
      readAt: "",
      targets: { buffer: { readAt: "", posts: [{ channel: "x", postId: "b3", likes: 1 }] } },
    });
    const summary = await engagementLessons(root, current);
    expect(summary).toBe(
      [
        "From 1 earlier release(s), as the schedulers counted them:",
        "- channel linkedin: 1 post(s), about 173 characters, impressions 300, likes 4 (averages)",
        "- channel x: 1 post(s), about 11 characters, impressions 1000, likes 40 (averages)",
        "- image template feature-card: 1 post(s), about 11 characters, impressions 1000, likes 40 (averages)",
      ].join("\n"),
    );
    expect(await engagementLessons(join(root, "missing"), current)).toBeUndefined();
  });

  it("reaches a prompt only when given", () => {
    const voice = { rules: [], glossary: {}, bannedWords: [], examples: [] };
    expect(voiceSection(voice, 280)).not.toContain("past posts");
    expect(pastPostsSection(undefined)).toEqual([]);
    expect(voiceSection({ ...voice, pastPosts: "- channel x: 1 post(s)" }, 280)).toContain(
      "--- past posts ---\n- channel x: 1 post(s)\n--- end of past posts ---",
    );
  });
});
