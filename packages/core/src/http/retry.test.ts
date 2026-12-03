// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { parseRetryAfter, retryingFetch, type Sleep } from "./retry";

const URL_ = "https://pebble.example.com/api/habits";
const NOW = Date.parse("2026-12-03T12:00:00Z");

type Answer = Response | Error;

function harness(answers: Answer[], options: { retries?: number; maxWaitMs?: number } = {}) {
  const calls: { method: string; body: unknown }[] = [];
  const sleeps: number[] = [];
  const base = (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    calls.push({ method: init?.method ?? "GET", body: init?.body });
    const answer = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (answer instanceof Error) throw answer;
    // A fresh copy each time: a clone's body is a tee, whose cancel waits for the other branch.
    if (answer === undefined) return new Response("{}");
    return new Response("{}", { status: answer.status, headers: answer.headers });
  }) as typeof fetch;
  const sleep: Sleep = async (ms) => {
    sleeps.push(ms);
  };
  const fetch = retryingFetch(base, { ...options, sleep, random: () => 0.5, now: () => NOW });
  return { fetch, calls, sleeps };
}

const limited = (retryAfter?: string, status = 429) =>
  new Response("slow down", {
    status,
    headers: retryAfter === undefined ? {} : { "Retry-After": retryAfter },
  });
const ok = () => new Response("{}", { status: 200 });

describe("parseRetryAfter", () => {
  it("reads delta seconds and HTTP dates", () => {
    expect(parseRetryAfter("7", NOW)).toBe(7000);
    expect(parseRetryAfter("1.5", NOW)).toBe(1500);
    expect(parseRetryAfter(new Date(NOW + 30_000).toUTCString(), NOW)).toBe(30_000);
    expect(parseRetryAfter(new Date(NOW - 30_000).toUTCString(), NOW)).toBe(0);
    expect(parseRetryAfter(null, NOW)).toBeUndefined();
    expect(parseRetryAfter("soon", NOW)).toBeUndefined();
  });
});

describe("retryingFetch", () => {
  it("waits the seconds Retry-After names on a 429, then sends again", async () => {
    const { fetch, calls, sleeps } = harness([limited("7"), ok()]);
    const response = await fetch(URL_);
    expect(response.status).toBe(200);
    expect(sleeps).toEqual([7000]);
    expect(calls).toHaveLength(2);
  });

  it("waits until the HTTP date Retry-After names on a 503", async () => {
    const date = new Date(NOW + 12_000).toUTCString();
    const { fetch, sleeps } = harness([limited(date, 503), ok()]);
    expect((await fetch(URL_)).status).toBe(200);
    expect(sleeps).toEqual([12_000]);
  });

  it("sends a POST again after a 429 but not after a 503", async () => {
    const limitedPost = harness([limited("1"), ok()]);
    expect((await limitedPost.fetch(URL_, { method: "POST", body: "{}" })).status).toBe(200);
    expect(limitedPost.calls).toHaveLength(2);

    const unavailablePost = harness([limited("1", 503), ok()]);
    expect((await unavailablePost.fetch(URL_, { method: "POST", body: "{}" })).status).toBe(503);
    expect(unavailablePost.calls).toHaveLength(1);
  });

  it("backs off exponentially with jitter when there is no Retry-After", async () => {
    const { fetch, calls, sleeps } = harness([limited(), limited(), limited(), limited()]);
    const response = await fetch(URL_);
    expect(response.status).toBe(429);
    // 500, 1000, 2000 ceilings at a jitter of 0.5: three quarters of each.
    expect(sleeps).toEqual([375, 750, 1500]);
    expect(calls).toHaveLength(4);
  });

  it("returns the response instead of waiting longer than maxWaitMs", async () => {
    const { fetch, calls, sleeps } = harness([limited("753"), ok()], { maxWaitMs: 60_000 });
    const response = await fetch(URL_);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("753");
    expect(sleeps).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("does not retry other statuses", async () => {
    const { fetch, calls } = harness([new Response("", { status: 500 }), ok()]);
    expect((await fetch(URL_)).status).toBe(500);
    expect(calls).toHaveLength(1);
  });

  it("never sends a streamed body twice", async () => {
    const { fetch, calls, sleeps } = harness([limited("1"), ok()]);
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{}"));
        controller.close();
      },
    });
    const init = { method: "POST", body, duplex: "half" } as RequestInit;
    expect((await fetch(URL_, init)).status).toBe(429);
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it("never sends a Request with a body twice", async () => {
    const { fetch, calls } = harness([limited("1"), ok()]);
    const request = new Request(URL_, { method: "POST", body: "{}" });
    expect((await fetch(request)).status).toBe(429);
    expect(calls).toHaveLength(1);
  });

  it("sends an in-memory body again", async () => {
    const { fetch, calls } = harness([limited("1"), ok()]);
    expect((await fetch(URL_, { method: "POST", body: '{"name":"Read"}' })).status).toBe(200);
    expect(calls.map((c) => c.body)).toEqual(['{"name":"Read"}', '{"name":"Read"}']);
  });

  it("retries a network error for an idempotent method", async () => {
    const { fetch, calls } = harness([new TypeError("fetch failed"), ok()]);
    expect((await fetch(URL_, { method: "PUT", body: "{}" })).status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it("does not retry a network error for POST or PATCH", async () => {
    for (const method of ["POST", "PATCH"]) {
      const { fetch, calls, sleeps } = harness([new TypeError("fetch failed"), ok()]);
      await expect(fetch(URL_, { method, body: "{}" })).rejects.toThrow("fetch failed");
      expect(calls).toHaveLength(1);
      expect(sleeps).toEqual([]);
    }
  });

  it("still retries a 429 on POST, since the service did not act on it", async () => {
    const { fetch, calls } = harness([limited("1"), ok()]);
    expect((await fetch(URL_, { method: "POST", body: "{}" })).status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it("gives up after the set number of retries", async () => {
    const { fetch, calls } = harness([new TypeError("fetch failed")], { retries: 2 });
    await expect(fetch(URL_)).rejects.toThrow("fetch failed");
    expect(calls).toHaveLength(3);
  });

  it("stops when the signal aborts during a wait", async () => {
    const controller = new AbortController();
    const calls: string[] = [];
    const base = (async () => {
      calls.push("call");
      return limited("30");
    }) as unknown as typeof fetch;
    const sleep: Sleep = (_ms, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        controller.abort(new Error("cancelled"));
      });
    const fetch = retryingFetch(base, { sleep, signal: controller.signal });
    await expect(fetch(URL_)).rejects.toThrow("cancelled");
    expect(calls).toHaveLength(1);
  });

  it("honors the request's own signal during a wait", async () => {
    const controller = new AbortController();
    let calls = 0;
    const base = (async () => {
      calls++;
      return limited("30");
    }) as unknown as typeof fetch;
    const sleep: Sleep = (_ms, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        controller.abort(new Error("request cancelled"));
      });
    const fetch = retryingFetch(base, { sleep });
    await expect(fetch(URL_, { signal: controller.signal })).rejects.toThrow("request cancelled");
    expect(calls).toBe(1);
  });

  it("does not retry a network error once the signal has aborted", async () => {
    const controller = new AbortController();
    let calls = 0;
    const base = (async () => {
      calls++;
      controller.abort(new Error("cancelled"));
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const fetch = retryingFetch(base, { sleep: async () => {}, signal: controller.signal });
    await expect(fetch(URL_)).rejects.toThrow("fetch failed");
    expect(calls).toBe(1);
  });
});
