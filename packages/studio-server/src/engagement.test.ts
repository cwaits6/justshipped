// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { publishedText } from "@justshipped/core";
import { defineTargetPlugin } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { type TestStudio, testStudio, VERSION } from "./test-helpers";

let studio: TestStudio;
afterEach(() => studio.cleanup());
const base = `/api/bundles/${VERSION}`;

/** A scheduler that answers numbers, plus things it must not: another post, and text. */
function countingTarget() {
  const asked: unknown[] = [];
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
    async metrics(_ctx, request) {
      asked.push(request.posts);
      return [
        {
          channel: "bluesky",
          postId: "draft-7",
          url: "https://bsky.app/profile/pebble.example.com/post/7",
          likes: 9,
          replies: 2,
          comment: "a reply from someone",
        } as never,
        { channel: "x", postId: "someone-else", likes: 1000 },
      ];
    },
  });
  return { plugin, asked };
}

describe("engagement", () => {
  it("reads only the recorded posts, keeps numbers only, and never lists the file as text", async () => {
    const { plugin, asked } = countingTarget();
    studio = await testStudio({
      plugins: [plugin],
      configInput: { targets: [{ plugin: "pebble-drafts", id: "drafts" }] },
    });
    await writeFile(
      join(studio.dir, "published.json"),
      publishedText({
        drafts: { publishedAt: "2026-03-03T08:00:00.000Z", links: [], ids: { bluesky: "draft-7" } },
      }),
    );
    const before = await (await studio.app.request(`${base}/engagement`)).json();
    expect(before).toEqual({ engagement: null, readers: ["drafts"] });

    const refreshed = await studio.app.request(`${base}/engagement`, { method: "POST" });
    expect(refreshed.status).toBe(200);
    expect(asked).toEqual([[{ channel: "bluesky", postId: "draft-7" }]]);
    const view = (await refreshed.json()) as { engagement: { targets: object }; notes: string[] };
    expect(view.notes).toEqual([]);
    expect(view.engagement.targets).toEqual({
      drafts: {
        readAt: "2026-03-03T08:00:00.000Z",
        posts: [
          {
            channel: "bluesky",
            postId: "draft-7",
            url: "https://bsky.app/profile/pebble.example.com/post/7",
            likes: 9,
            replies: 2,
            readAt: "2026-03-03T08:00:00.000Z",
          },
        ],
        asked: [{ channel: "bluesky", postId: "draft-7", at: "2026-03-03T08:00:00.000Z" }],
        covers: ["bluesky"],
      },
    });
    const text = await readFile(join(studio.dir, "engagement.json"), "utf8");
    expect(text).not.toContain("reply from someone");
    expect(text).not.toContain("someone-else");

    const detail = (await (await studio.app.request(base)).json()) as {
      files: Record<string, string>;
    };
    expect(Object.keys(detail.files)).not.toContain("engagement.json");
  });

  it("offers a refresh for a scheduler plugin from npm that can read numbers", async () => {
    const { plugin, asked } = countingTarget();
    const loaded: string[] = [];
    studio = await testStudio({
      loadPlugin: async (name, kind) => {
        loaded.push(`${kind} ${name}`);
        return name === "justshipped-plugin-pebble" ? plugin : undefined;
      },
      configInput: { targets: [{ plugin: "justshipped-plugin-pebble", id: "drafts" }] },
    });
    await writeFile(
      join(studio.dir, "published.json"),
      publishedText({
        drafts: { publishedAt: "2026-03-03T08:00:00.000Z", links: [], ids: { bluesky: "draft-7" } },
      }),
    );
    const view = await (await studio.app.request(`${base}/engagement`)).json();
    expect(view).toEqual({ engagement: null, readers: ["drafts"] });
    expect(loaded).toContain("target justshipped-plugin-pebble");
    const refreshed = await studio.app.request(`${base}/engagement`, { method: "POST" });
    expect(refreshed.status).toBe(200);
    expect(asked).toEqual([[{ channel: "bluesky", postId: "draft-7" }]]);
  });
});
