// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fetchCommitPulls, type GitHubClient } from "./api";

const SHA = "a".repeat(40);
const TOKEN = "pebble-test-token-value";
const FIRST = `https://api.github.com/repos/example/pebble/commits/${SHA}/pulls?per_page=100`;

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));
}

function client(token?: string, apiUrl = "https://api.github.com"): GitHubClient {
  return { apiUrl, owner: "example", repo: "pebble", token, tokenEnv: "GITHUB_TOKEN" };
}

interface Recorded {
  url: string;
  headers: Headers;
}

/** Serves the given responses by exact URL; any other URL fails the test. */
function replay(responses: Record<string, () => Response>) {
  const requests: Recorded[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, headers: new Headers(init?.headers) });
    const respond = responses[url];
    if (respond === undefined) throw new Error(`Unexpected request to ${url}`);
    return respond();
  }) as typeof globalThis.fetch;
  return { requests, ctx: { fetch, signal: new AbortController().signal } };
}

describe("fetchCommitPulls", () => {
  it("follows the next page link", async () => {
    const second = `${FIRST}&page=2`;
    const { ctx, requests } = replay({
      [FIRST]: () =>
        Response.json(fixture("paginated-page-1"), {
          headers: { link: `<${second}>; rel="next", <${second}>; rel="last"` },
        }),
      [second]: () =>
        Response.json(fixture("paginated-page-2"), {
          headers: { link: `<${FIRST}>; rel="prev", <${FIRST}>; rel="first"` },
        }),
    });
    const pulls = await fetchCommitPulls(ctx, client(), SHA);
    expect(pulls.map((pull) => pull.number)).toEqual([21, 22]);
    expect(requests.map((request) => request.url)).toEqual([FIRST, second]);
  });

  it("sends no Authorization header without a token", async () => {
    const { ctx, requests } = replay({ [FIRST]: () => Response.json([]) });
    await fetchCommitPulls(ctx, client(), SHA);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers.has("authorization")).toBe(false);
    expect(requests[0]?.headers.get("accept")).toBe("application/vnd.github+json");
  });

  it("sends the token as a Bearer header when one is set", async () => {
    const { ctx, requests } = replay({ [FIRST]: () => Response.json([]) });
    await fetchCommitPulls(ctx, client(TOKEN), SHA);
    expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  it("does not follow a next link to another origin", async () => {
    const { ctx, requests } = replay({
      [FIRST]: () =>
        Response.json(fixture("paginated-page-1"), {
          headers: { link: '<https://pebble.example.com/steal?page=2>; rel="next"' },
        }),
    });
    const pulls = await fetchCommitPulls(ctx, client(TOKEN), SHA);
    expect(pulls).toHaveLength(1);
    expect(requests).toHaveLength(1);
  });

  it("uses the configured API root", async () => {
    const root = "https://github.pebble.example.com/api/v3";
    const url = `${root}/repos/example/pebble/commits/${SHA}/pulls?per_page=100`;
    const { ctx, requests } = replay({ [url]: () => Response.json([]) });
    await fetchCommitPulls(ctx, client(undefined, root), SHA);
    expect(requests).toHaveLength(1);
  });

  it("treats a commit GitHub does not have as having no pull requests", async () => {
    const { ctx } = replay({
      [FIRST]: () => Response.json({ message: "No commit found" }, { status: 422 }),
    });
    expect(await fetchCommitPulls(ctx, client(), SHA)).toEqual([]);
  });

  it.each([
    ["429", () => new Response("", { status: 429 })],
    ["403 with no requests left", () => limited({ "x-ratelimit-remaining": "0" })],
    ["403 with retry-after", () => limited({ "retry-after": "60" })],
  ])("says a %s response is a rate limit", async (_name, respond) => {
    const anonymous = replay({ [FIRST]: respond });
    await expect(fetchCommitPulls(anonymous.ctx, client(), SHA)).rejects.toThrow(
      /rate limit reached.*unauthenticated.*GITHUB_TOKEN/,
    );

    const authed = replay({ [FIRST]: respond });
    const error = await fetchCommitPulls(authed.ctx, client(TOKEN), SHA).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toMatch(/rate limit reached/);
    expect(String(error)).not.toContain(TOKEN);
  });

  it("reports other failures by status and path, without the token", async () => {
    for (const status of [401, 403, 404, 500]) {
      const { ctx } = replay({ [FIRST]: () => new Response("{}", { status }) });
      const error = await fetchCommitPulls(ctx, client(TOKEN), SHA).catch((e: Error) => e);
      expect(String(error)).toContain(`HTTP ${status} for /repos/example/pebble/commits/${SHA}`);
      expect(String(error)).not.toMatch(/rate limit/);
      expect(String(error)).not.toContain(TOKEN);
    }
  });
});

function limited(headers: Record<string, string>): Response {
  return Response.json({ message: "API rate limit exceeded" }, { status: 403, headers });
}
