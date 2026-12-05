// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { mixpostTarget } from "./index";

const KEY = "test-key-1f3a";

/** Shaped like Mixpost's documented post and post-analytics answers (docs.mixpost.app/api). */
const PUBLISHED_POST = {
  id: 41,
  uuid: "6a1f-pebble-x",
  status: "published",
  published_at: "2026-12-01 15:00:00",
  accounts: [
    {
      id: 1,
      name: "Pebble",
      username: "pebble",
      provider: "twitter",
      external_url: "https://x.com/pebble/status/1860000000000000002",
    },
  ],
  versions: [{ content: [{ body: "Pebble 1.4.0 is out" }] }],
};
const ANALYTICS = {
  summary: {
    totals: { views: 300, likes: 12, comments: 2, shares: 4 },
    trends: { views: [{ date: "2026-12-01", value: 220 }] },
    engagement_rate: 4,
  },
  winner: null,
  accounts: [
    {
      account_id: 1,
      metrics: [
        { key: "IMPRESSION_COUNT", label: "Impression", value: 300 },
        { key: "LIKE_COUNT", label: "Like", value: 12 },
      ],
    },
  ],
};

interface Sent {
  method: string;
  path: string;
  body: unknown;
}

function harness(
  answer: (sent: Sent) => unknown,
  env: Record<string, string> = { MIXPOST_API_KEY: KEY },
) {
  const sent: Sent[] = [];
  const logs: string[] = [];
  const log = (message: string) => void logs.push(message);
  const ctx: Ctx = {
    logger: { debug: log, info: log, warn: log, error: log },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const request = {
        method: init?.method ?? "GET",
        path: new URL(String(input)).pathname,
        body: init?.body,
      };
      sent.push(request);
      const body = answer(request);
      return typeof body === "number" ? new Response("{}", { status: body }) : Response.json(body);
    }) as typeof fetch,
    env: (name) => env[name],
    cwd: "/",
    signal: new AbortController().signal,
  };
  return { ctx, sent, logs };
}

const settings = mixpostTarget.settings.parse({
  host: "https://mixpost.pebble.example.com/mixpost",
  workspace: "ws-1",
  channels: { x: "11", linkedin: "22" },
});

const posts = [
  { channel: "x", postId: "6a1f-pebble-x" },
  { channel: "linkedin", postId: "6a1f-pebble-li" },
  // Not an id this target records: never put into a path.
  { channel: "bluesky", postId: "../accounts" },
];

describe("mixpost metrics", () => {
  it("reads a published post and its totals with GET requests only", async () => {
    const { ctx, sent } = harness((request) => {
      if (request.path.endsWith("/posts/6a1f-pebble-x")) return PUBLISHED_POST;
      if (request.path.endsWith("/posts/6a1f-pebble-x/analytics")) return ANALYTICS;
      if (request.path.endsWith("/posts/6a1f-pebble-li")) return { data: { status: "draft" } };
      throw new Error(`unexpected ${request.method} ${request.path}`);
    });
    expect(await mixpostTarget.metrics(ctx, { posts }, settings)).toEqual([
      {
        channel: "x",
        postId: "6a1f-pebble-x",
        url: "https://x.com/pebble/status/1860000000000000002",
        at: "2026-12-01T15:00:00Z",
        impressions: 300,
        likes: 12,
        replies: 2,
        reposts: 4,
      },
    ]);
    expect(sent.map((request) => `${request.method} ${request.path}`)).toEqual([
      "GET /mixpost/api/ws-1/posts/6a1f-pebble-x",
      "GET /mixpost/api/ws-1/posts/6a1f-pebble-x/analytics",
      "GET /mixpost/api/ws-1/posts/6a1f-pebble-li",
    ]);
    expect(sent.every((request) => request.body === undefined)).toBe(true);
  });

  it("warns once and asks nothing without a token", async () => {
    const { ctx, sent, logs } = harness(() => ({}), {});
    expect(await mixpostTarget.metrics(ctx, { posts }, settings)).toEqual([]);
    expect(sent).toEqual([]);
    expect(logs).toEqual(["Mixpost: set MIXPOST_API_KEY to read how posts did"]);
  });

  it("names the status and the env var when refused", async () => {
    const { ctx } = harness(() => 401);
    await expect(mixpostTarget.metrics(ctx, { posts }, settings)).rejects.toThrow(
      "Mixpost GET /posts/6a1f-pebble-x failed: 401 (check the token in MIXPOST_API_KEY)",
    );
  });
});
