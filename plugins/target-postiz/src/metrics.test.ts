// SPDX-License-Identifier: Apache-2.0
import { type Ctx, partlyRead } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { createPostizTarget, MAX_READS } from "./index";

const KEY = "postiz-test-key-value";

/** Shaped like Postiz's documented post analytics answer (docs.postiz.com, analytics/post). */
const ANALYTICS = [
  {
    label: "Impressions",
    data: [
      { total: "900", date: "2026-12-01" },
      { total: "400", date: "2026-12-02" },
    ],
    percentageChange: 12.5,
  },
  {
    label: "Likes",
    data: [
      { total: "150", date: "2026-12-01" },
      { total: "175", date: "2026-12-02" },
    ],
    aggregation: "latest",
    percentageChange: 16.7,
  },
  { label: "Comments", data: [{ total: "4", date: "2026-12-01" }], percentageChange: 0 },
  {
    label: "Engagement rate",
    data: [{ total: "3.1", date: "2026-12-01" }],
    aggregation: "average",
  },
];

interface Sent {
  method: string;
  url: URL;
  authorization: string | null;
  body: unknown;
}

function harness(
  answer: (sent: Sent) => unknown,
  env: Record<string, string> = { POSTIZ_API_KEY: KEY },
) {
  const sent: Sent[] = [];
  const logs: string[] = [];
  const log = (message: string) => void logs.push(message);
  const ctx: Ctx = {
    logger: { debug: log, info: log, warn: log, error: log },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const request: Sent = {
        method: init?.method ?? "GET",
        url: new URL(String(input)),
        authorization: new Headers(init?.headers).get("authorization"),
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
  const target = createPostizTarget({ sleep: async () => {} });
  return { ctx, sent, logs, target };
}

const posts = [
  { channel: "x", postId: "cm4pebblepost1" },
  { channel: "bluesky", postId: "cm4pebblepost2" },
  { channel: "linkedin", postId: "../integrations" },
];

describe("postiz metrics", () => {
  it("reads each post's analytics with a GET and matches the labels to numbers", async () => {
    const { ctx, sent, target } = harness((request) =>
      request.url.pathname.endsWith("/cm4pebblepost1") ? ANALYTICS : 404,
    );
    const answer = await target.metrics(ctx, { posts }, target.settings.parse({}));
    expect(answer).toEqual([
      { channel: "x", postId: "cm4pebblepost1", impressions: 1300, likes: 175, replies: 4 },
    ]);
    expect(
      sent.map((request) => `${request.method} ${request.url.pathname}${request.url.search}`),
    ).toEqual([
      "GET /public/v1/analytics/post/cm4pebblepost1?date=90",
      "GET /public/v1/analytics/post/cm4pebblepost2?date=90",
    ]);
    expect(
      sent.every((request) => request.authorization === KEY && request.body === undefined),
    ).toBe(true);
  });

  it("warns once and asks nothing without a key", async () => {
    const { ctx, sent, logs, target } = harness(() => [], {});
    expect(await target.metrics(ctx, { posts }, target.settings.parse({}))).toEqual([]);
    expect(sent).toEqual([]);
    expect(logs).toEqual(["Postiz: set POSTIZ_API_KEY to read how posts did"]);
  });

  it("names the status and the env var when refused", async () => {
    const { ctx, target } = harness(() => 401);
    await expect(target.metrics(ctx, { posts }, target.settings.parse({}))).rejects.toThrow(
      "Postiz answered 401: check the key in POSTIZ_API_KEY",
    );
  });

  it("keeps the posts read before a rate limit, and says the rest come next time", async () => {
    const many = ["p1", "p2", "p3", "p4"].map((postId) => ({ channel: postId, postId }));
    const { ctx, sent, target } = harness((request) =>
      request.url.pathname.endsWith("/p3") ? 429 : ANALYTICS,
    );
    const failure = await target.metrics(ctx, { posts: many }, target.settings.parse({})).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(partlyRead(failure)).toEqual({
      read: [
        { channel: "p1", postId: "p1", impressions: 1300, likes: 175, replies: 4 },
        { channel: "p2", postId: "p2", impressions: 1300, likes: 175, replies: 4 },
      ],
      asked: [
        { channel: "p1", postId: "p1" },
        { channel: "p2", postId: "p2" },
      ],
    });
    expect((failure as Error).message).toBe(
      "Postiz is rate limiting (30 analytics requests an hour); 2 post(s) are read on the next refresh",
    );
    // Nothing more is asked once it is rate limiting.
    expect(sent).toHaveLength(3);
  });

  it("names exactly the posts it dealt with when an unreadable id comes first", async () => {
    const mixed = [
      { channel: "bad", postId: "../integrations" },
      { channel: "p1", postId: "p1" },
      { channel: "p2", postId: "p2" },
      { channel: "p3", postId: "p3" },
      { channel: "p4", postId: "p4" },
    ];
    const { ctx, target } = harness((request) =>
      request.url.pathname.endsWith("/p2") ? 429 : ANALYTICS,
    );
    const failure = await target.metrics(ctx, { posts: mixed }, target.settings.parse({})).then(
      () => undefined,
      (error: unknown) => error,
    );
    // The skipped id and p1 were dealt with; p2 was refused, and p3 and p4 never asked.
    expect(partlyRead(failure)?.asked).toEqual([
      { channel: "bad", postId: "../integrations" },
      { channel: "p1", postId: "p1" },
    ]);
  });

  it("sends at most 25 analytics requests in one refresh", async () => {
    const many = Array.from({ length: 30 }, (_, index) => ({
      channel: `c${index}`,
      postId: `p${index}`,
    }));
    const { ctx, sent, logs, target } = harness(() => ANALYTICS);
    const answer = await target.metrics(ctx, { posts: many }, target.settings.parse({}));
    expect(answer).toHaveLength(MAX_READS);
    expect(sent).toHaveLength(25);
    expect(logs).toEqual([
      "Postiz: 5 post(s) not read this time: Postiz allows 30 analytics requests an hour, so a refresh reads 25. They are read on the next refresh.",
    ]);
  });
});
