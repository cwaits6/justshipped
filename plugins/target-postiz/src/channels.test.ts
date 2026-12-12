// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import type { Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { createPostizTarget } from "./index";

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

function context(fetchImpl: typeof fetch, env: Record<string, string> = { POSTIZ_API_KEY: KEY }) {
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

const postizTarget = createPostizTarget({ sleep: async () => {} });

describe("postiz listChannels", () => {
  it("lists the integrations with one GET", async () => {
    const { requests, fetch } = recorder(() => fixture("integrations"));
    const listing = await postizTarget.listChannels(context(fetch).ctx, {});
    expect(listing).toEqual({
      groups: [
        {
          settings: {},
          channels: [
            { id: "cm4pebblex0001", name: "Pebble", network: "x", channel: "x" },
            { id: "cm4pebblebs0002", name: "Pebble", network: "bluesky", channel: "bluesky" },
            {
              id: "cm4pebbleli0003",
              name: "Pebble",
              network: "linkedin",
              channel: "linkedin",
              note: "disabled in Postiz",
            },
          ],
        },
      ],
    });
    expect(requests.map((r) => `${r.method} ${r.url.href}`)).toEqual([
      "GET https://api.postiz.com/public/v1/integrations",
    ]);
    // Postiz takes the bare key.
    expect(requests[0]?.headers).toEqual({ authorization: KEY });
    expect(requests[0]?.body).toBeUndefined();
  });

  it("asks a self-hosted instance at its own address", async () => {
    const { requests, fetch } = recorder(() => fixture("integrations"));
    await postizTarget.listChannels(context(fetch).ctx, {
      host: "https://postiz.pebble.example.com/",
    });
    expect(requests.map((r) => r.url.href)).toEqual([
      "https://postiz.pebble.example.com/api/public/v1/integrations",
    ]);
  });

  it("names the env var when there is no key, and sends nothing", async () => {
    const { requests, fetch } = recorder(() => 500);
    await expect(
      postizTarget.listChannels(context(fetch, {}).ctx, { api_key_env: "PEBBLE_POSTIZ" }),
    ).rejects.toThrow("Set PEBBLE_POSTIZ to a Postiz API key");
    await expect(
      postizTarget.listChannels(context(fetch).ctx, { host: "http://postiz.pebble.example.com" }),
    ).rejects.toThrow(/host must be an https address/);
    expect(requests).toEqual([]);
  });

  it.each([
    [401, "Postiz rejected the API key in POSTIZ_API_KEY"],
    [500, "Postiz answered 500 to GET /integrations"],
  ])("a %i names the status or the env var, never the key or the body", async (status, text) => {
    const { fetch } = recorder(() => status);
    const error = await postizTarget.listChannels(context(fetch).ctx, {}).catch((e) => e);
    expect(error.message).toBe(text);
    expect(error.message).not.toContain(KEY);
    expect(error.message).not.toContain("secret body");
  });

  it("passes a hostile name through as data", async () => {
    const { requests, fetch } = recorder(() => [
      { id: "cm4pebblex0001", name: HOSTILE, identifier: HOSTILE, profile: HOSTILE },
    ]);
    const listing = await postizTarget.listChannels(context(fetch).ctx, {});
    expect(listing.groups[0]?.channels).toEqual([
      { id: "cm4pebblex0001", name: HOSTILE, network: HOSTILE },
    ]);
    expect(requests).toHaveLength(1);
    for (const text of sentText(requests)) expect(text).not.toContain("etc");
  });
});
