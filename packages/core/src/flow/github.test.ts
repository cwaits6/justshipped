// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { PREVIEW_MARKER } from "./comment";
import { upsertComment } from "./github";

const TOKEN = "test-token-value";
const API = "https://api.github.com/repos/example/pebble";
const body = `${PREVIEW_MARKER}\n## Release preview: Pebble 1.2.0\n`;

interface Call {
  method: string;
  url: string;
  body: unknown;
  authorization: string | null;
}

type Reply = { status?: number; json?: unknown; link?: string };

/** A fetch that answers from `routes` (`METHOD url`) and records every call. */
function fakeFetch(routes: Record<string, Reply>) {
  const calls: Call[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const url = String(input);
    calls.push({
      method,
      url,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      authorization: new Headers(init?.headers).get("authorization"),
    });
    const reply = routes[`${method} ${url}`];
    if (reply === undefined) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(reply.json ?? {}), {
      status: reply.status ?? 200,
      headers: reply.link === undefined ? {} : { link: reply.link },
    });
  }) as typeof fetch;
  return { fetch: fetchFn, calls };
}

const base = { repo: "example/pebble", issue: 41, body, token: TOKEN };
const LIST = `GET ${API}/issues/41/comments?per_page=100`;

describe("upsertComment", () => {
  it("creates the comment when there is none", async () => {
    const { fetch, calls } = fakeFetch({
      [LIST]: { json: [{ id: 1, body: "Looks good!", user: { login: "pebble-maintainer" } }] },
      [`POST ${API}/issues/41/comments`]: {
        status: 201,
        json: { id: 7, html_url: "https://github.com/example/pebble/pull/41#issuecomment-7" },
      },
    });
    expect(await upsertComment({ ...base, fetch })).toEqual({
      id: 7,
      url: "https://github.com/example/pebble/pull/41#issuecomment-7",
      created: true,
    });
    expect(calls.map((call) => call.method)).toEqual(["GET", "POST"]);
    expect(calls[1]?.body).toEqual({ body });
    expect(calls.every((call) => call.authorization === `Bearer ${TOKEN}`)).toBe(true);
  });

  it("updates the existing comment instead of adding a second one", async () => {
    const { fetch, calls } = fakeFetch({
      [LIST]: {
        json: [
          { id: 1, body: "Looks good!" },
          { id: 5, body: `${PREVIEW_MARKER}\nold preview` },
        ],
      },
      [`PATCH ${API}/issues/comments/5`]: { json: { id: 5 } },
    });
    expect(await upsertComment({ ...base, fetch })).toMatchObject({ id: 5, created: false });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      LIST,
      `PATCH ${API}/issues/comments/5`,
    ]);
    expect(calls[1]?.body).toEqual({ body });
  });

  it("finds the comment on a later page", async () => {
    const page2 = `${API}/issues/41/comments?per_page=100&page=2`;
    const { fetch, calls } = fakeFetch({
      [LIST]: { json: [{ id: 1, body: "Looks good!" }], link: `<${page2}>; rel="next"` },
      [`GET ${page2}`]: { json: [{ id: 9, body: `${PREVIEW_MARKER}\nold preview` }] },
      [`PATCH ${API}/issues/comments/9`]: { json: { id: 9 } },
    });
    expect(await upsertComment({ ...base, fetch })).toMatchObject({ id: 9, created: false });
    expect(calls.map((call) => call.method)).toEqual(["GET", "GET", "PATCH"]);
  });

  it("does not post when the search for the comment could not finish", async () => {
    const calls: string[] = [];
    const endless = (async (_input: string | URL | Request, init?: RequestInit) => {
      calls.push(init?.method ?? "GET");
      const next = `${API}/issues/41/comments?per_page=100&page=${calls.length + 1}`;
      return new Response("[]", { headers: { link: `<${next}>; rel="next"` } });
    }) as typeof fetch;
    await expect(upsertComment({ ...base, fetch: endless })).rejects.toThrow("none was posted");
    expect(calls).toHaveLength(50);
    expect(calls).not.toContain("POST");
  });

  it("does not follow a next link to another origin", async () => {
    const { fetch, calls } = fakeFetch({
      [LIST]: { json: [], link: '<https://pebble.example.com/steal>; rel="next"' },
      [`POST ${API}/issues/41/comments`]: { status: 201, json: { id: 7 } },
    });
    await upsertComment({ ...base, fetch });
    expect(calls.map((call) => new URL(call.url).origin)).toEqual([
      "https://api.github.com",
      "https://api.github.com",
    ]);
  });

  it("leaves another author's marker comment alone when an author is given", async () => {
    const { fetch, calls } = fakeFetch({
      [LIST]: {
        json: [{ id: 3, body: `${PREVIEW_MARKER}\nnot ours`, user: { login: "someone" } }],
      },
      [`POST ${API}/issues/41/comments`]: { status: 201, json: { id: 7 } },
    });
    const result = await upsertComment({ ...base, fetch, author: "github-actions[bot]" });
    expect(result).toMatchObject({ id: 7, created: true });
    expect(calls.map((call) => call.method)).toEqual(["GET", "POST"]);
  });

  it("reports a failure without the token", async () => {
    const { fetch } = fakeFetch({ [LIST]: { status: 403, json: { message: TOKEN } } });
    const error = await upsertComment({ ...base, fetch }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "GitHub GET /repos/example/pebble/issues/41/comments failed with 403",
    );
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(TOKEN);
  });

  it("refuses a bad repo, issue or body before any request", async () => {
    const { fetch, calls } = fakeFetch({});
    await expect(upsertComment({ ...base, fetch, repo: "example/pebble/../x" })).rejects.toThrow();
    await expect(upsertComment({ ...base, fetch, issue: 0 })).rejects.toThrow();
    await expect(upsertComment({ ...base, fetch, body: "no marker" })).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});
