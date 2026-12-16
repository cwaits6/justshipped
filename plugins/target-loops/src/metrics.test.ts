// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { type Ctx, PartlyReadError } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { createLoopsTarget, LOOPS_API } from "./index";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));

const SENT = "clc4m6n8p0q2r4s6t8u0v2x4";
const DRAFT = "cld1a3b5c7d9e1f3g5h7j9k1";
const target = createLoopsTarget();
const settings = target.settings.parse({});
/** A throwaway key made for each run: no real key is ever needed. */
const KEY = `test-${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;

function run(
  answers: Record<string, { status: number; body: unknown }>,
  key: string | undefined = KEY,
) {
  const requests: { method: string; url: string; headers: Headers; body: unknown }[] = [];
  const lines: string[] = [];
  const ctx: Ctx = {
    cwd: "/repo",
    fetch: (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({
        method: init?.method ?? "GET",
        url,
        headers: new Headers(init?.headers),
        body: init?.body,
      });
      const answer = answers[new URL(url).pathname];
      if (answer === undefined) throw new Error(`unexpected request ${url}`);
      return Response.json(answer.body, { status: answer.status });
    }) as typeof fetch,
    env: (name) => (name === "LOOPS_API_KEY" ? key : undefined),
    signal: new AbortController().signal,
    logger: { debug() {}, info() {}, warn: (m) => void lines.push(m), error() {} },
  };
  return { ctx, requests, lines };
}

const path = (id: string) => `/api/v1/campaigns/${id}/metrics`;

describe("loops metrics", () => {
  it("reads a sent campaign's opens and clicks, with GET only, and covers email", async () => {
    const { ctx, requests } = run({
      [path(SENT)]: { status: 200, body: fixture("campaign-metrics") },
    });
    const read = await target.metrics?.(
      ctx,
      { posts: [{ channel: "campaign", postId: SENT }] },
      settings,
    );
    expect(read).toEqual([{ channel: "campaign", postId: SENT, impressions: 540, clicks: 87 }]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "GET",
      url: `${LOOPS_API}${path(SENT)}`,
      body: undefined,
    });
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(target.metricsCovers).toEqual(["email"]);
    expect(target.metricsLimit).toBe(25);
  });

  it("has no numbers for a campaign not sent yet, and never asks about a draft to a person", async () => {
    const { ctx, requests } = run({
      [path(DRAFT)]: { status: 400, body: fixture("error-metrics-not-sent") },
    });
    const read = await target.metrics?.(
      ctx,
      {
        posts: [
          { channel: "campaign", postId: DRAFT },
          { channel: "requester:abc123", postId: SENT },
          { channel: "campaign", postId: "../secret" },
        ],
      },
      settings,
    );
    expect(read).toEqual([]);
    expect(requests.map((request) => request.url)).toEqual([`${LOOPS_API}${path(DRAFT)}`]);
  });

  it.each([
    ["a refusal with other words", { success: false, message: "Invalid campaign id." }],
    ["a refusal with no message", { success: false }],
    [
      "the words past the first kilobyte",
      { pad: "x".repeat(2048), message: "Campaign has not been sent." },
    ],
  ])("fails the read on a 400 that is %s, naming only the status", async (_name, body) => {
    const { ctx } = run({ [path(SENT)]: { status: 400, body } });
    const error = await target
      .metrics?.(ctx, { posts: [{ channel: "campaign", postId: SENT }] }, settings)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message.startsWith(`Loops GET ${path(SENT)} answered 400`)).toBe(true);
    expect(message).not.toContain("Invalid campaign id");
    expect(message).not.toContain("has not been sent");
    expect(message).not.toContain(KEY);
  });

  it("warns once and reads nothing with no key", async () => {
    const { ctx, requests, lines } = run({}, "");
    const read = await target.metrics?.(
      ctx,
      { posts: [{ channel: "campaign", postId: SENT }] },
      settings,
    );
    expect(read).toEqual([]);
    expect(requests).toEqual([]);
    expect(lines).toEqual(["loops: set LOOPS_API_KEY to read how the campaign did"]);
  });

  it("stops part-way on a refusal, keeping what it read, and never names the key", async () => {
    const { ctx } = run({
      [path(SENT)]: { status: 200, body: fixture("campaign-metrics") },
      [path(DRAFT)]: { status: 401, body: { success: false } },
    });
    const posts = [
      { channel: "campaign", postId: SENT },
      { channel: "campaign", postId: DRAFT },
    ];
    const error = await target.metrics?.(ctx, { posts }, settings).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PartlyReadError);
    const partly = error as PartlyReadError;
    expect(partly.read).toEqual([
      { channel: "campaign", postId: SENT, impressions: 540, clicks: 87 },
    ]);
    expect(partly.asked).toEqual([{ channel: "campaign", postId: SENT }]);
    expect(partly.message).toBe(
      `Loops GET ${path(DRAFT)} answered 401: check the API key, and that the content API is on for the team`,
    );
    expect(partly.message).not.toContain(KEY);
  });

  it("stops part-way, keeping what it read, when an answer is not the numbers", async () => {
    const { ctx } = run({
      [path(SENT)]: { status: 200, body: fixture("campaign-metrics") },
      [path(DRAFT)]: { status: 200, body: null },
    });
    const posts = [
      { channel: "campaign", postId: SENT },
      { channel: "campaign", postId: DRAFT },
    ];
    const error = await target.metrics?.(ctx, { posts }, settings).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PartlyReadError);
    const partly = error as PartlyReadError;
    expect(partly.read).toEqual([
      { channel: "campaign", postId: SENT, impressions: 540, clicks: 87 },
    ]);
    expect(partly.asked).toEqual([{ channel: "campaign", postId: SENT }]);
  });

  it("fails the read on a body with neither number, so the counts read before stay", async () => {
    const { ctx } = run({ [path(SENT)]: { status: 200, body: {} } });
    const error = await target
      .metrics?.(ctx, { posts: [{ channel: "campaign", postId: SENT }] }, settings)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PartlyReadError);
  });

  it("keeps a zero as a number", async () => {
    const { ctx } = run({ [path(SENT)]: { status: 200, body: { opens: 0 } } });
    const read = await target.metrics?.(
      ctx,
      { posts: [{ channel: "campaign", postId: SENT }] },
      settings,
    );
    expect(read).toEqual([{ channel: "campaign", postId: SENT, impressions: 0 }]);
  });
});
