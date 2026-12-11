// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import type { Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { typefullyTarget } from "./index";

const KEY = "test-key-1f3a";
/** Text a service could answer with: escapes, a direction override, a path, a command, YAML. */
const HOSTILE = '\u001b[31mPebble\u202e\n../../etc `rm -rf /` "; targets: []';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));

interface Recorded {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

/** A fetch that records every request and answers from `respond`: a status, or a JSON body. */
function recorder(respond: (request: Recorded, earlier: Recorded[]) => unknown) {
  const requests: Recorded[] = [];
  const impl = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const request: Recorded = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      headers: Object.fromEntries(new Headers(init?.headers)),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
    };
    const answer = respond(request, requests);
    requests.push(request);
    if (typeof answer === "number") {
      return new Response(JSON.stringify({ message: `secret body ${KEY}` }), { status: answer });
    }
    return Response.json(answer);
  };
  return { requests, fetch: impl as unknown as typeof fetch };
}

function context(
  fetchImpl: typeof fetch,
  env: Record<string, string> = { TYPEFULLY_API_KEY: KEY },
) {
  const lines: string[] = [];
  const log = (message: string) => void lines.push(message);
  const ctx: Ctx = {
    logger: { debug: log, info: log, warn: log, error: log },
    fetch: fetchImpl,
    env: (name) => env[name],
    cwd: process.cwd(),
    signal: new AbortController().signal,
  };
  return { ctx, lines };
}

/** Everything a request carried that a service's text could have reached. */
const sentText = (requests: Recorded[]) =>
  requests.map((r) => `${r.url.href} ${JSON.stringify(r.headers)} ${JSON.stringify(r.body)}`);

const API = "https://api.typefully.com";

describe("typefully listChannels", () => {
  it("lists every social set's connected platforms with GET requests only", async () => {
    const { requests, fetch } = recorder((request) =>
      fixture(request.url.pathname === "/v2/social-sets" ? "social-sets" : "social-set"),
    );
    const listing = await typefullyTarget.listChannels(context(fetch).ctx, {});
    expect(listing).toEqual({
      groups: [
        {
          label: "Pebble",
          settings: { social_set_id: "12345" },
          channels: [
            { id: "x", name: "pebbleapp", network: "x", channel: "x" },
            { id: "bluesky", name: "pebble.example.com", network: "bluesky", channel: "bluesky" },
            // Typefully has it, but this target's `channels` cannot take it.
            { id: "substack", name: "pebble", network: "substack" },
          ],
        },
      ],
    });
    expect(requests.map((r) => `${r.method} ${r.url.href}`)).toEqual([
      `GET ${API}/v2/social-sets?limit=50&offset=0`,
      `GET ${API}/v2/social-sets/12345/`,
    ]);
    for (const request of requests) {
      expect(request.headers).toEqual({ authorization: `Bearer ${KEY}` });
      expect(request.body).toBeUndefined();
    }
  });

  it("reads only the social set the entry already names", async () => {
    const { requests, fetch } = recorder(() => fixture("social-set"));
    const listing = await typefullyTarget.listChannels(context(fetch).ctx, {
      social_set_id: "12345",
    });
    expect(requests.map((r) => `${r.method} ${r.url.pathname}`)).toEqual([
      "GET /v2/social-sets/12345/",
    ]);
    expect(listing.groups[0]?.settings).toEqual({ social_set_id: "12345" });
  });

  it("stops paging at the cap and says so", async () => {
    let made = 0;
    const { requests, fetch } = recorder((request) => {
      if (request.url.pathname !== "/v2/social-sets") {
        return { id: 1, username: "pebbleapp", name: "Pebble", platforms: {} };
      }
      // A server that always claims another page.
      const results = Array.from({ length: 20 }, () => ({ id: ++made, username: "p", name: "P" }));
      return { results, count: 100000, next: `${API}/v2/social-sets?offset=${made}` };
    });
    const { ctx, lines } = context(fetch);
    const listing = await typefullyTarget.listChannels(ctx, {});
    const lists = requests.filter((r) => r.url.pathname === "/v2/social-sets");
    expect(lists.map((r) => r.url.search)).toEqual([
      "?limit=50&offset=0",
      "?limit=50&offset=20",
      "?limit=50&offset=40",
    ]);
    expect(listing.groups).toHaveLength(50);
    expect(lines).toEqual([
      "Typefully: only the first 50 social sets are listed. Set social_set_id to list one.",
    ]);
  });

  it("names the env var when there is no key, and sends nothing", async () => {
    const { requests, fetch } = recorder(() => 500);
    await expect(typefullyTarget.listChannels(context(fetch, {}).ctx, {})).rejects.toThrow(
      "Set TYPEFULLY_API_KEY to a Typefully API key",
    );
    await expect(
      typefullyTarget.listChannels(context(fetch).ctx, { api_url: "http://api.typefully.com" }),
    ).rejects.toThrow(/api_url must be an https URL/);
    expect(requests).toEqual([]);
  });

  it.each([
    [401, "Typefully rejected the API key in TYPEFULLY_API_KEY"],
    [403, "Typefully rejected the API key in TYPEFULLY_API_KEY"],
    [500, "Typefully GET /v2/social-sets failed: 500"],
  ])("a %i names the status or the env var, never the key or the body", async (status, text) => {
    const { fetch } = recorder(() => status);
    const error = await typefullyTarget.listChannels(context(fetch).ctx, {}).catch((e) => e);
    expect(error.message).toBe(text);
    expect(error.message).not.toContain(KEY);
    expect(error.message).not.toContain("secret body");
  });

  it("passes a hostile name through as data, and never puts one in an address", async () => {
    const { requests, fetch } = recorder((request) =>
      request.url.pathname === "/v2/social-sets"
        ? {
            results: [
              { id: 12345, username: HOSTILE, name: HOSTILE },
              { id: "../../admin", username: "other", name: "Other" },
            ],
            next: null,
          }
        : {
            id: 12345,
            username: HOSTILE,
            name: HOSTILE,
            platforms: { x: { username: HOSTILE, name: HOSTILE }, linkedin: null },
          },
    );
    const listing = await typefullyTarget.listChannels(context(fetch).ctx, {});
    expect(listing.groups).toEqual([
      {
        label: HOSTILE,
        settings: { social_set_id: "12345" },
        channels: [{ id: "x", name: HOSTILE, network: "x", channel: "x" }],
      },
    ]);
    for (const text of sentText(requests)) {
      expect(text).not.toContain("etc");
      expect(text).not.toContain("admin");
    }
  });
});
