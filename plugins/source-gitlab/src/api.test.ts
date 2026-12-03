// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fetchCommitMergeRequests, type GitLabClient } from "./api";

const SHA = "a".repeat(40);
const TOKEN = "pebble-test-token-value";
const BASE = `https://gitlab.com/api/v4/projects/example%2Fpebble/repository/commits/${SHA}/merge_requests`;
const FIRST = `${BASE}?per_page=100&page=1`;
const SECOND = `${BASE}?per_page=100&page=2`;

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));
}

function client(
  token?: string,
  apiUrl = "https://gitlab.com/api/v4",
  tokenEnv = "GITLAB_TOKEN",
): GitLabClient {
  return { apiUrl, project: "example/pebble", token, tokenEnv };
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

describe("fetchCommitMergeRequests", () => {
  it("reads the next page the response names", async () => {
    const { ctx, requests } = replay({
      [FIRST]: () =>
        Response.json(fixture("paginated-page-1"), {
          headers: { "x-page": "1", "x-next-page": "2", "x-total-pages": "2" },
        }),
      [SECOND]: () =>
        Response.json(fixture("paginated-page-2"), {
          headers: { "x-page": "2", "x-next-page": "", "x-total-pages": "2" },
        }),
    });
    const found = await fetchCommitMergeRequests(ctx, client(), SHA);
    expect(found.map((mr) => mr.iid)).toEqual([21, 22]);
    expect(requests.map((request) => request.url)).toEqual([FIRST, SECOND]);
  });

  it("reads on after a full page when the response names no next page", async () => {
    const [one] = fixture("paginated-page-1") as { iid: number }[];
    const full = Array.from({ length: 100 }, (_, index) => ({ ...one, iid: index + 100 }));
    const { ctx, requests } = replay({
      [FIRST]: () => Response.json(full),
      [SECOND]: () => Response.json(fixture("paginated-page-2")),
    });
    const found = await fetchCommitMergeRequests(ctx, client(), SHA);
    expect(found).toHaveLength(101);
    expect(requests).toHaveLength(2);
  });

  it("stops when a server never stops naming a next page", async () => {
    const requests: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      requests.push(url.toString());
      const page = Number(url.searchParams.get("page"));
      return Response.json(fixture("paginated-page-1"), {
        headers: { "x-next-page": String(page + 1) },
      });
    }) as typeof globalThis.fetch;
    const ctx = { fetch, signal: new AbortController().signal };
    const found = await fetchCommitMergeRequests(ctx, client(), SHA);
    expect(requests).toHaveLength(50);
    expect(found).toHaveLength(50);
    expect(requests.every((url) => url.startsWith(`${BASE}?`))).toBe(true);
  });

  it("sends no token header without a token", async () => {
    const { ctx, requests } = replay({ [FIRST]: () => Response.json([]) });
    await fetchCommitMergeRequests(ctx, client(), SHA);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers.has("private-token")).toBe(false);
    expect(requests[0]?.headers.has("job-token")).toBe(false);
    expect(requests[0]?.headers.has("authorization")).toBe(false);
  });

  it("sends a token in PRIVATE-TOKEN, and a CI job token in JOB-TOKEN", async () => {
    const personal = replay({ [FIRST]: () => Response.json([]) });
    await fetchCommitMergeRequests(personal.ctx, client(TOKEN), SHA);
    expect(personal.requests[0]?.headers.get("private-token")).toBe(TOKEN);
    expect(personal.requests[0]?.headers.has("job-token")).toBe(false);

    const job = replay({ [FIRST]: () => Response.json([]) });
    await fetchCommitMergeRequests(job.ctx, client(TOKEN, undefined, "CI_JOB_TOKEN"), SHA);
    expect(job.requests[0]?.headers.get("job-token")).toBe(TOKEN);
    expect(job.requests[0]?.headers.has("private-token")).toBe(false);
  });

  it("uses the configured API root and a numeric project id", async () => {
    const root = "https://gitlab.pebble.example.com/api/v4";
    const url = `${root}/projects/77/repository/commits/${SHA}/merge_requests?per_page=100&page=1`;
    const { ctx, requests } = replay({ [url]: () => Response.json([]) });
    await fetchCommitMergeRequests(ctx, { ...client(TOKEN, root), project: "77" }, SHA);
    expect(requests).toHaveLength(1);
  });

  it("treats a commit GitLab does not have as having no merge requests", async () => {
    const { ctx } = replay({
      [FIRST]: () => Response.json({ message: "404 Commit Not Found" }, { status: 404 }),
    });
    expect(await fetchCommitMergeRequests(ctx, client(), SHA)).toEqual([]);
  });

  it("reports a project it cannot find, naming the settings to check", async () => {
    const { ctx } = replay({
      [FIRST]: () => Response.json({ message: "404 Project Not Found" }, { status: 404 }),
    });
    const error = await fetchCommitMergeRequests(ctx, client(TOKEN), SHA).catch((e: Error) => e);
    expect(String(error)).toMatch(/HTTP 404 for \/api\/v4\/projects\/example%2Fpebble\//);
    expect(String(error)).toMatch(/project and host settings.*GITLAB_TOKEN/);
    expect(String(error)).not.toContain(TOKEN);
  });

  it("says a 429 response is a rate limit", async () => {
    const respond = () => new Response("", { status: 429 });
    const anonymous = replay({ [FIRST]: respond });
    await expect(fetchCommitMergeRequests(anonymous.ctx, client(), SHA)).rejects.toThrow(
      /rate limit reached.*unauthenticated.*GITLAB_TOKEN/,
    );
    const authed = replay({ [FIRST]: respond });
    const error = await fetchCommitMergeRequests(authed.ctx, client(TOKEN), SHA).catch(
      (e: Error) => e,
    );
    expect(String(error)).toMatch(/rate limit reached/);
    expect(String(error)).not.toContain(TOKEN);
  });

  it("reports other failures by status and path, without the token", async () => {
    for (const status of [401, 403, 500]) {
      const { ctx } = replay({
        [FIRST]: () => new Response("{}", { status, headers: { "x-echo": TOKEN } }),
      });
      const error = await fetchCommitMergeRequests(ctx, client(TOKEN), SHA).catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).toContain(`HTTP ${status} for /api/v4/projects/example%2Fpebble/`);
      expect(String(error)).not.toMatch(/rate limit/);
      expect(String(error)).not.toContain(TOKEN);
    }
  });
});
