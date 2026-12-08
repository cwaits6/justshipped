// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Config,
  type Ctx,
  defineSourcePlugin,
  type FeatureUsageQuery,
  type ReleaseBundle,
} from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { writeBundle } from "../bundle";
import { LEARNED_FILE, parseLearned } from "./file";
import { refreshLearned } from "./refresh";

const NOW = new Date("2026-12-07T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function release(version: string, generatedAt: string, areas: string[]): ReleaseBundle {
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
    items: [
      {
        id: "item-1",
        title: "Streak levels",
        summary: "",
        kind: "new",
        importance: 3,
        audience: "public",
        changeIds: ["commit:a1"],
        ...(areas.length > 0 ? { areas } : {}),
      },
      {
        id: "item-2",
        title: "Admin tools",
        summary: "",
        kind: "improved",
        importance: 3,
        audience: "internal",
        changeIds: ["commit:b2"],
        areas: ["billing"],
      },
    ],
    genericLine: null,
    securityLine: null,
    outputs: { changelog: { path: "changelog.md" }, social: [], images: [] },
    fileHashes: {},
    overrides: [],
  };
}

let cwd: string;
let queries: FeatureUsageQuery[];
let failure: Error | undefined;
let answer: (query: FeatureUsageQuery) => { event: string; events: number; users: number }[];
const warnings: string[] = [];
const ctx: Ctx = {
  cwd: "/repo",
  fetch: () => Promise.reject(new Error("no network in tests")),
  env: () => undefined,
  signal: new AbortController().signal,
  logger: { debug() {}, info() {}, warn: (m) => void warnings.push(m), error() {} },
};
// Stands in for the posthog plugin: the core never imports a plugin package.
const analytics = defineSourcePlugin({
  id: "pebble-analytics",
  kind: "source",
  version: "0.0.0",
  settings: z.object({ project_id: z.string() }),
  collect: async () => [],
  async usage(_ctx, query) {
    queries.push(query);
    if (failure !== undefined) throw failure;
    return answer(query);
  },
});
const config = Config.parse({
  app: {
    name: "Pebble",
    areas: {
      streaks: { name: "Streaks", events: ["streak_level_up", "streak_viewed"] },
      reminders: { events: ["reminder_snoozed"] },
      billing: { events: ["upgrade"] },
    },
  },
  sources: [{ plugin: "git" }, { plugin: "pebble-analytics", project_id: "4242" }],
});

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "justshipped-refresh-learned-"));
  queries = [];
  failure = undefined;
  warnings.length = 0;
  answer = (query) =>
    query.events.map((event) =>
      // Twice as many people after the release as before.
      query.from < "2026-11-01T12:00:00.000Z"
        ? { event, events: 1000, users: 100 }
        : { event, events: 2000, users: 200 },
    );
  await writeBundle(
    join(cwd, "releases", "1.2.0"),
    release("1.2.0", "2026-11-01T12:00:00.000Z", ["streaks"]),
    {
      "changelog.md": "## New\n",
    },
  );
});
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

function refresh(dir = "1.2.0", now = NOW) {
  return refreshLearned({
    cwd,
    config,
    configFile: join(cwd, "justshipped.config.yaml"),
    sources: [analytics],
    dir: join(cwd, "releases", dir),
    ctx,
    now: () => now,
    warn: (m) => void warnings.push(m),
  });
}

async function learnedFile() {
  return parseLearned(await readFile(join(cwd, LEARNED_FILE), "utf8"));
}

describe("refreshLearned", () => {
  it("counts the touched areas' events in equal windows before and after the release", async () => {
    const outcome = await refresh();
    expect(warnings).toEqual([]);
    // Only the public item's area: the internal item's billing is never asked about.
    expect(queries).toEqual([
      {
        events: ["streak_level_up", "streak_viewed"],
        from: new Date(Date.parse("2026-11-01T12:00:00.000Z") - 28 * DAY).toISOString(),
        to: "2026-11-01T12:00:00.000Z",
      },
      {
        events: ["streak_level_up", "streak_viewed"],
        from: "2026-11-01T12:00:00.000Z",
        to: new Date(Date.parse("2026-11-01T12:00:00.000Z") + 28 * DAY).toISOString(),
      },
    ]);
    expect(outcome).toMatchObject({ path: LEARNED_FILE, written: true, releases: 1 });
    const file = await learnedFile();
    expect(file?.releases).toEqual([
      {
        version: "1.2.0",
        at: "2026-11-01T12:00:00.000Z",
        items: [{ kind: "new", areas: ["streaks"] }],
        adoption: {
          streaks: {
            before: { users: 200, events: 2000, days: 28 },
            after: { users: 400, events: 4000, days: 28 },
          },
        },
      },
    ]);
    // One release is not enough to call anything.
    expect(file?.areas.streaks).toEqual({ use: { ratio: 2, releases: 1 }, verdict: "none" });
  });

  it("counts from the first publish, over as many days as the release has been out", async () => {
    await writeFile(
      join(cwd, "releases", "1.2.0", "published.json"),
      JSON.stringify({
        schemaVersion: 1,
        targets: {
          buffer: { publishedAt: "2026-11-20T12:00:00.000Z", links: [], ids: {} },
          webhook: { publishedAt: "2026-11-19T12:00:00.000Z", links: [], ids: {} },
        },
      }),
    );
    await refresh();
    expect(queries[1]).toMatchObject({
      from: "2026-11-19T12:00:00.000Z",
      to: new Date(Date.parse("2026-11-19T12:00:00.000Z") + 18 * DAY).toISOString(),
    });
    expect(queries[0]?.from).toBe(
      new Date(Date.parse("2026-11-19T12:00:00.000Z") - 18 * DAY).toISOString(),
    );
  });

  it("asks nothing for a release out under a week", async () => {
    const outcome = await refresh("1.2.0", new Date("2026-11-05T12:00:00.000Z"));
    expect(queries).toEqual([]);
    expect(outcome.adoption.skipped).toBe("the release has been out under 7 days");
  });

  it("makes one call, not two, when the first counts nothing (no key: the plugin warned)", async () => {
    answer = () => [];
    const outcome = await refresh();
    expect(queries).toHaveLength(1);
    expect(outcome.adoption.skipped).toContain("counted nothing");
    expect(warnings).toEqual([]);
  });

  it("warns once on a failed query, keeps the earlier adoption, and still writes", async () => {
    await refresh();
    const before = await learnedFile();
    failure = new Error("PostHog request failed with HTTP 500.");
    const outcome = await refresh();
    expect(warnings).toEqual([
      'Adoption from "pebble-analytics" was not read: PostHog request failed with HTTP 500.',
    ]);
    expect(outcome.written).toBe(true);
    expect((await learnedFile())?.releases).toEqual(before?.releases);
  });

  it("drops a failed query's reason when it is shaped like a secret", async () => {
    failure = new Error("Bad key ghp_pebbleFakeTokenForTests0123456789");
    await refresh();
    expect(warnings).toEqual(['Adoption from "pebble-analytics" was not read']);
  });

  it("learns posts from other bundles' engagement.json, and keeps their earlier adoption", async () => {
    await refresh();
    await writeBundle(
      join(cwd, "releases", "1.3.0"),
      release("1.3.0", "2026-12-01T12:00:00.000Z", ["reminders"]),
      { "changelog.md": "## New\n" },
    );
    await writeFile(
      join(cwd, "releases", "1.3.0", "engagement.json"),
      JSON.stringify({
        schemaVersion: 1,
        readAt: NOW.toISOString(),
        targets: {
          buffer: {
            readAt: NOW.toISOString(),
            posts: [
              { channel: "x", postId: "p1", impressions: 500, likes: 9, reposts: 1 },
              { channel: "bluesky", postId: "p2" },
            ],
          },
        },
      }),
    );
    queries = [];
    const outcome = await refresh("1.3.0");
    expect(outcome.adoption.skipped).toBe("the release has been out under 7 days");
    const file = await learnedFile();
    expect(
      file?.releases.map((row) => [row.version, row.posts, row.adoption !== undefined]),
    ).toEqual([
      ["1.3.0", { count: 1, interactions: 10, impressions: 500 }, false],
      ["1.2.0", undefined, true],
    ]);
  });

  it("does nothing for a roundup, and warns when the place is refused", async () => {
    const roundup = await refreshLearned({
      cwd,
      config,
      configFile: join(cwd, "justshipped.config.yaml"),
      sources: [analytics],
      dir: join(cwd, "releases", "roundups", "2026-11"),
      ctx,
      now: () => NOW,
      warn: (m) => void warnings.push(m),
    });
    expect(roundup.written).toBe(false);
    const inBundles = await refreshLearned({
      cwd,
      config: Config.parse({ ...config, voice: { profile: "releases/voice.md" } }),
      configFile: join(cwd, "justshipped.config.yaml"),
      sources: [analytics],
      dir: join(cwd, "releases", "1.2.0"),
      ctx,
      now: () => NOW,
      warn: (m) => void warnings.push(m),
    });
    expect(inBundles.written).toBe(false);
    expect(warnings).toEqual([
      "The learned file was not written: it may not be in the bundle folder.",
    ]);
    expect(queries).toEqual([]);
  });
});

describe("refreshLearned when the file cannot be written", () => {
  it("warns and goes on instead of failing the refresh", async () => {
    const { mkdir } = await import("node:fs/promises");
    // A folder where the file goes: the rename fails.
    await mkdir(join(cwd, LEARNED_FILE, "x"), { recursive: true });
    const outcome = await refresh();
    expect(outcome.written).toBe(false);
    // It could not be read (it is a folder), nor written over.
    expect(warnings).toEqual([
      expect.stringContaining("was not used: it could not be read"),
      expect.stringMatching(/^The learned file was not written: /),
    ]);
  });
});
