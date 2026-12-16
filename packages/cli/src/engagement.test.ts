// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishedText, withPublicBundle, writeBundle } from "@justshipped/core";
import type { ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "./run";

const NOW = new Date("2026-12-05T12:00:00.000Z");
const KEY = "pebble-test-key-value";
const HOST = "https://mixpost.pebble.example.com/mixpost";

const release: ReleaseBundle = {
  schemaVersion: 1,
  app: "Pebble",
  version: "1.2.0",
  prerelease: false,
  languages: ["en"],
  range: { from: "v1.1.0", to: "v1.2.0" },
  generatedAt: "2026-12-01T12:00:00.000Z",
  generator: { name: "justshipped", version: "0.0.0" },
  model: null,
  changes: [],
  items: [],
  genericLine: null,
  securityLine: null,
  outputs: {
    changelog: { path: "changelog.md" },
    social: [
      { channel: "x", path: "social/x.md", images: [] },
      { channel: "bluesky", path: "social/bluesky.md", images: [] },
    ],
    images: [],
  },
  fileHashes: {},
  overrides: [],
};

let cwd: string;
let bundle: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "justshipped-engagement-"));
  bundle = join(cwd, "releases", "1.2.0");
  await writeBundle(bundle, release, {
    "changelog.md": "## New\n\n- Streak reminders\n",
    "social/x.md": "Pebble 1.2.0 adds streak reminders.\n",
    "social/bluesky.md": "Streak reminders are here.\n",
  });
  await writeFile(
    join(cwd, "justshipped.config.json"),
    JSON.stringify({
      app: { name: "Pebble" },
      targets: [
        { plugin: "mixpost", host: HOST, workspace: "ws1", channels: { x: "1", bluesky: "2" } },
        { plugin: "webhook", url: "https://hooks.pebble.example.com/justshipped" },
      ],
    }),
  );
  await writeFile(
    join(bundle, "published.json"),
    publishedText({
      mixpost: {
        publishedAt: "2026-12-01T12:00:00.000Z",
        links: [],
        ids: { x: "m1", bluesky: "m2" },
      },
      webhook: { publishedAt: "2026-12-01T12:00:00.000Z", links: [], ids: {} },
    }),
  );
});
afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

function mixpost() {
  const sent: string[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    sent.push(`${init?.method ?? "GET"} ${url.pathname}`);
    if (url.pathname.endsWith("/posts/m1")) {
      return Response.json({
        status: "published",
        published_at: "2026-12-02 09:30:00",
        accounts: [{ name: "Pebble", external_url: "https://x.com/pebble/status/7" }],
        versions: [{ content: [{ body: "a reply from someone: great!" }] }],
      });
    }
    if (url.pathname.endsWith("/posts/m1/analytics")) {
      return Response.json({
        summary: { totals: { views: 420, likes: 17, comments: 3, shares: 1 } },
      });
    }
    if (url.pathname.endsWith("/posts/m2")) return Response.json({ status: "draft" });
    return Response.json({}, { status: 404 });
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

describe("justshipped engagement", () => {
  it("reads the recorded posts with GETs and keeps their numbers in engagement.json", async () => {
    const { fetch, sent } = mixpost();
    const result = await run(["engagement", "releases/1.2.0"], {
      cwd,
      now: () => NOW,
      fetch,
      getEnv: (name) => (name === "MIXPOST_API_KEY" ? KEY : undefined),
    });
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("mixpost: 1 of 2 post(s) have numbers");
    expect(result.stdout).toContain("  numbers for: x, bluesky");
    expect(result.stdout).toContain("x: 420 impressions, 17 likes, 1 reposts, 3 replies");
    expect(sent.every((line) => line.startsWith("GET "))).toBe(true);
    const text = await readFile(join(bundle, "engagement.json"), "utf8");
    expect(JSON.parse(text)).toEqual({
      schemaVersion: 1,
      readAt: NOW.toISOString(),
      targets: {
        mixpost: {
          readAt: NOW.toISOString(),
          posts: [
            {
              channel: "x",
              postId: "m1",
              url: "https://x.com/pebble/status/7",
              at: "2026-12-02T09:30:00.000Z",
              impressions: 420,
              likes: 17,
              reposts: 1,
              readAt: NOW.toISOString(),
              replies: 3,
            },
          ],
          // Both were asked about; only the published one had numbers.
          asked: [
            { channel: "x", postId: "m1", at: NOW.toISOString() },
            { channel: "bluesky", postId: "m2", at: NOW.toISOString() },
          ],
          // Mixpost reads every network it drafts for: the channels asked about.
          covers: ["x", "bluesky"],
        },
      },
    });
    expect(text).not.toContain("great");
    expect(text).not.toContain(KEY);
  });

  it("warns once with no key, and prints JSON", async () => {
    const { fetch, sent } = mixpost();
    const result = await run(["engagement", "releases/1.2.0", "--json"], {
      cwd,
      now: () => NOW,
      fetch,
      getEnv: () => undefined,
    });
    expect(result.code).toBe(0);
    expect(sent).toEqual([]);
    expect(result.stderr).toBe("warning: Mixpost: set MIXPOST_API_KEY to read how posts did\n");
    const json = JSON.parse(result.stdout);
    expect(json.targets).toEqual([
      { id: "mixpost", plugin: "mixpost", asked: 2, covers: ["x", "bluesky"], posts: [] },
      { id: "webhook", plugin: "webhook", asked: 0, skipped: "it cannot read how posts did" },
    ]);
  });

  it("reports a failed read by its status and env var, and keeps going", async () => {
    const fetch = (async () => Response.json({}, { status: 401 })) as typeof globalThis.fetch;
    const result = await run(["engagement", "releases/1.2.0"], {
      cwd,
      now: () => NOW,
      fetch,
      getEnv: (name) => (name === "MIXPOST_API_KEY" ? KEY : undefined),
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("(check the token in MIXPOST_API_KEY)");
    expect(result.stderr).not.toContain(KEY);
  });

  it("is never part of what a target is handed", async () => {
    const { fetch } = mixpost();
    await run(["engagement", "releases/1.2.0"], {
      cwd,
      now: () => NOW,
      fetch,
      getEnv: (name) => (name === "MIXPOST_API_KEY" ? KEY : undefined),
    });
    await withPublicBundle(bundle, async (copy) => {
      await expect(readFile(join(copy, "engagement.json"))).rejects.toThrow();
      await expect(readFile(join(copy, "published.json"))).rejects.toThrow();
    });
  });
});
