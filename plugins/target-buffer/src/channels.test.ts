// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import type { Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { createBufferTarget, LIST_CHANNELS, LIST_ORGANIZATIONS } from "./index";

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

function context(fetchImpl: typeof fetch, env: Record<string, string> = { BUFFER_API_KEY: KEY }) {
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

const bufferTarget = createBufferTarget({ sleep: async () => {} });
const query = (request: Recorded) => (request.body as { query: string }).query;

describe("buffer listChannels", () => {
  it("lists each organization's channels with the two read queries only", async () => {
    const { requests, fetch } = recorder((request) =>
      fixture(query(request) === LIST_ORGANIZATIONS ? "organizations" : "channels"),
    );
    const listing = await bufferTarget.listChannels(context(fetch).ctx, {});
    expect(listing).toEqual({
      groups: [
        {
          label: "Pebble",
          settings: {},
          channels: [
            { id: "6650f1a2pebblex", name: "Pebble", network: "twitter", channel: "x" },
            { id: "6650f1a2pebbleli", name: "Pebble", network: "linkedin", channel: "linkedin" },
            { id: "6650f1a2pebbleyt", name: "pebble", network: "youtube" },
          ],
        },
      ],
    });
    expect(requests.map((r) => `${r.method} ${r.url.href}`)).toEqual([
      "POST https://api.buffer.com/",
      "POST https://api.buffer.com/",
    ]);
    expect(requests.map((r) => r.body)).toEqual([
      { query: LIST_ORGANIZATIONS },
      { query: LIST_CHANNELS, variables: { input: { organizationId: "6650f1a2pebbleorg" } } },
    ]);
    for (const request of requests) {
      expect(request.headers).toEqual({
        authorization: `Bearer ${KEY}`,
        "content-type": "application/json",
      });
    }
    for (const text of [LIST_ORGANIZATIONS, LIST_CHANNELS]) {
      expect(text).toMatch(/^query /);
      expect(text).not.toMatch(/mutation/);
    }
  });

  it("notes a channel Buffer will not post to, so it is not mapped", async () => {
    const { fetch } = recorder((request) =>
      query(request) === LIST_ORGANIZATIONS
        ? fixture("organizations")
        : {
            data: {
              channels: [
                { id: "c1", name: "pebble", service: "twitter", isLocked: true },
                { id: "c2", name: "pebble", service: "linkedin", isDisconnected: true },
                {
                  id: "c3",
                  name: "pebble",
                  service: "bluesky",
                  isLocked: false,
                  isDisconnected: false,
                },
              ],
            },
          },
    );
    const listing = await bufferTarget.listChannels(context(fetch).ctx, {});
    expect(listing.groups[0]?.channels).toEqual([
      { id: "c1", name: "pebble", network: "twitter", channel: "x", note: "locked in Buffer" },
      {
        id: "c2",
        name: "pebble",
        network: "linkedin",
        channel: "linkedin",
        note: "needs reconnecting in Buffer",
      },
      { id: "c3", name: "pebble", network: "bluesky", channel: "bluesky" },
    ]);
    expect(LIST_CHANNELS).toContain("isLocked isDisconnected");
  });

  it("names the env var when there is no key, and sends nothing", async () => {
    const { requests, fetch } = recorder(() => 500);
    await expect(
      bufferTarget.listChannels(context(fetch, {}).ctx, { api_key_env: "PEBBLE_BUFFER" }),
    ).rejects.toThrow("Set PEBBLE_BUFFER to a Buffer API key");
    expect(requests).toEqual([]);
  });

  it.each([
    [401, "Buffer rejected the API key in BUFFER_API_KEY"],
    [403, "Buffer rejected the API key in BUFFER_API_KEY"],
    [500, "Buffer answered 500 when listing organizations"],
  ])("a %i names the status or the env var, never the key or the body", async (status, text) => {
    const { fetch } = recorder(() => status);
    const error = await bufferTarget.listChannels(context(fetch).ctx, {}).catch((e) => e);
    expect(error.message).toBe(text);
    expect(error.message).not.toContain(KEY);
    expect(error.message).not.toContain("secret body");
  });

  it("reads a GraphQL error by its code, never its message", async () => {
    const answer = (code: string) => ({
      errors: [{ message: `secret body ${KEY}`, extensions: { code } }],
    });
    const failed = async (code: string) => {
      const { fetch } = recorder(() => answer(code));
      const error = await bufferTarget.listChannels(context(fetch).ctx, {}).catch((e) => e);
      return String(error.message);
    };
    expect(await failed("UNAUTHORIZED")).toBe("Buffer rejected the API key in BUFFER_API_KEY");
    expect(await failed("RATE_LIMITED")).toBe("Buffer could not list organizations (RATE_LIMITED)");
    expect(await failed(HOSTILE)).toBe("Buffer could not list organizations");
  });

  it("passes a hostile name through as data, and an organization id only as a variable", async () => {
    const { requests, fetch } = recorder((request) =>
      query(request) === LIST_ORGANIZATIONS
        ? { data: { account: { organizations: [{ id: HOSTILE, name: HOSTILE }] } } }
        : { data: { channels: [{ id: "6650f1a2pebblex", name: HOSTILE, service: HOSTILE }] } },
    );
    const listing = await bufferTarget.listChannels(context(fetch).ctx, {});
    expect(listing.groups).toEqual([
      {
        label: HOSTILE,
        settings: {},
        channels: [{ id: "6650f1a2pebblex", name: HOSTILE, network: HOSTILE }],
      },
    ]);
    expect(requests.map((r) => r.url.href)).toEqual([
      "https://api.buffer.com/",
      "https://api.buffer.com/",
    ]);
    expect(requests.map(query)).toEqual([LIST_ORGANIZATIONS, LIST_CHANNELS]);
    expect(requests[1]?.body).toEqual({
      query: LIST_CHANNELS,
      variables: { input: { organizationId: HOSTILE } },
    });
  });
});
