// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LEARNED_FILE, learnedText, publishedText } from "@justshipped/core";
import { defineTargetPlugin } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type TestStudio, testStudio, VERSION } from "./test-helpers";

let studio: TestStudio;
afterEach(() => studio.cleanup());

const FILE = {
  schemaVersion: 1 as const,
  updatedAt: "2026-03-01T08:00:00.000Z",
  releases: [
    {
      version: "1.0.0",
      at: "2026-02-01T08:00:00.000Z",
      items: [{ kind: "new" as const, areas: ["streaks"] }],
      posts: { count: 1, interactions: 20, impressions: 300 },
    },
  ],
  areas: { streaks: { use: { ratio: 1.4, releases: 2 }, verdict: "up" as const } },
  kinds: { fixed: { posts: { ratio: 0.6, releases: 2 }, verdict: "down" as const } },
};

describe("GET /api/learned", () => {
  it("is null with no learned file", async () => {
    studio = await testStudio();
    const view = await (await studio.app.request("/api/learned")).json();
    expect(view).toEqual({ path: LEARNED_FILE, on: false, learned: null, names: {}, notes: [] });
  });

  it("answers the verdicts, numbers and ids only, with the configured area names", async () => {
    studio = await testStudio({
      configInput: {
        app: { name: "Pebble", areas: { streaks: { name: "Streaks" }, billing: {} } },
        outputs: { learn_from_engagement: true },
      },
    });
    await writeFile(join(studio.cwd, LEARNED_FILE), learnedText(FILE));
    const view = await (await studio.app.request("/api/learned")).json();
    expect(view).toEqual({
      path: LEARNED_FILE,
      on: true,
      learned: { updatedAt: FILE.updatedAt, releases: 1, areas: FILE.areas, kinds: FILE.kinds },
      names: { streaks: "Streaks" },
      notes: [],
    });
  });

  it("says why an invalid file is not used", async () => {
    studio = await testStudio();
    await writeFile(join(studio.cwd, LEARNED_FILE), "{");
    const view = (await (await studio.app.request("/api/learned")).json()) as {
      learned: unknown;
      notes: string[];
    };
    expect(view.learned).toBeNull();
    expect(view.notes).toEqual([expect.stringContaining("not a valid learned file")]);
  });
});

describe("Refresh numbers with learning on", () => {
  it("rebuilds the learned file beside the config, never in the bundle", async () => {
    const plugin = defineTargetPlugin({
      id: "pebble-drafts",
      kind: "target",
      version: "0.0.0",
      settings: z.object({ existing: z.record(z.string(), z.string()).default({}) }),
      capabilities: { drafts: true, approval: false, media: "none", channels: ["bluesky"] },
      async plan() {
        return { summary: "", actions: [] };
      },
      async publish() {
        return { links: [], ids: {} };
      },
      async metrics() {
        return [{ channel: "bluesky", postId: "draft-7", likes: 9, replies: 2 }];
      },
    });
    studio = await testStudio({
      plugins: [plugin],
      configInput: {
        targets: [{ plugin: "pebble-drafts", id: "drafts" }],
        outputs: { learn_from_engagement: true },
      },
    });
    await writeFile(
      join(studio.dir, "published.json"),
      publishedText({
        drafts: { publishedAt: "2026-03-01T08:00:00.000Z", links: [], ids: { bluesky: "draft-7" } },
      }),
    );
    const refreshed = await studio.app.request(`/api/bundles/${VERSION}/engagement`, {
      method: "POST",
    });
    expect(refreshed.status).toBe(200);
    expect(((await refreshed.json()) as { notes: string[] }).notes).toEqual([]);
    const learned = JSON.parse(await readFile(join(studio.cwd, LEARNED_FILE), "utf8"));
    expect(learned.releases).toEqual([
      expect.objectContaining({
        version: VERSION,
        at: "2026-03-01T08:00:00.000Z",
        posts: { count: 1, interactions: 11, impressions: 0 },
      }),
    ]);
    const detail = (await (await studio.app.request(`/api/bundles/${VERSION}`)).json()) as {
      files: Record<string, string>;
    };
    expect(Object.keys(detail.files).some((file) => file.includes("learned"))).toBe(false);
  });
});
