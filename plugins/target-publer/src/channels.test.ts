// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import type { Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { publerTarget } from "./index";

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

function context(fetchImpl: typeof fetch, env: Record<string, string> = { PUBLER_API_KEY: KEY }) {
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

const API = "https://app.publer.com/api/v1";

describe("publer listChannels", () => {
  it("lists every workspace's accounts with GET requests only", async () => {
    const { requests, fetch } = recorder((request) =>
      fixture(request.url.pathname.endsWith("/workspaces") ? "workspaces" : "accounts"),
    );
    const listing = await publerTarget.listChannels(context(fetch).ctx, {});
    expect(listing).toEqual({
      groups: [
        {
          label: "Pebble",
          settings: { workspace_id: "66f0pebblews" },
          channels: [
            { id: "66f0pebblex", name: "Pebble", network: "twitter", channel: "x" },
            { id: "66f0pebbleli", name: "Pebble", network: "linkedin", channel: "linkedin" },
            { id: "66f0pebblepin", name: "Pebble boards", network: "pinterest" },
          ],
        },
      ],
    });
    expect(requests.map((r) => `${r.method} ${r.url.href}`)).toEqual([
      `GET ${API}/workspaces`,
      `GET ${API}/accounts`,
    ]);
    expect(requests.map((r) => r.headers)).toEqual([
      { authorization: `Bearer-API ${KEY}` },
      { authorization: `Bearer-API ${KEY}`, "publer-workspace-id": "66f0pebblews" },
    ]);
    expect(requests.every((r) => r.body === undefined)).toBe(true);
  });

  it("reads the wrapped shape the quickstart shows", async () => {
    const { fetch } = recorder((request) =>
      request.url.pathname.endsWith("/workspaces")
        ? { workspaces: fixture("workspaces") }
        : { accounts: fixture("accounts") },
    );
    const listing = await publerTarget.listChannels(context(fetch).ctx, {});
    expect(listing.groups[0]?.channels.map((channel) => channel.id)).toEqual([
      "66f0pebblex",
      "66f0pebbleli",
      "66f0pebblepin",
    ]);
  });

  it("reads only the workspace the entry already names", async () => {
    const { requests, fetch } = recorder(() => fixture("accounts"));
    const listing = await publerTarget.listChannels(context(fetch).ctx, {
      workspace_id: "66f0pebblews",
      api_url: "https://publer.pebble.example.com/api/v1/",
    });
    expect(requests.map((r) => `${r.method} ${r.url.href}`)).toEqual([
      "GET https://publer.pebble.example.com/api/v1/accounts",
    ]);
    expect(listing.groups).toHaveLength(1);
    expect(listing.groups[0]?.settings).toEqual({ workspace_id: "66f0pebblews" });
  });

  it("names the env var when there is no key, and sends nothing", async () => {
    const { requests, fetch } = recorder(() => 500);
    await expect(
      publerTarget.listChannels(context(fetch, {}).ctx, { api_key_env: "PEBBLE_PUBLER" }),
    ).rejects.toThrow("Set PEBBLE_PUBLER to a Publer API key");
    expect(requests).toEqual([]);
  });

  it("refuses an address the key must not go to, before any request", async () => {
    const { requests, fetch } = recorder(() => 500);
    for (const api_url of ["http://app.publer.com/api/v1", "https://user:pw@pebble.example.com"]) {
      await expect(publerTarget.listChannels(context(fetch).ctx, { api_url })).rejects.toThrow(
        /api_url must be an https URL/,
      );
    }
    expect(requests).toEqual([]);
  });

  it.each([
    [401, "Publer rejected the API key in PUBLER_API_KEY"],
    [403, "Publer rejected the API key in PUBLER_API_KEY"],
    [500, "Publer GET /workspaces failed: 500"],
  ])("a %i names the status or the env var, never the key or the body", async (status, text) => {
    const { fetch } = recorder(() => status);
    const error = await publerTarget.listChannels(context(fetch).ctx, {}).catch((e) => e);
    expect(error.message).toBe(text);
    expect(error.message).not.toContain(KEY);
    expect(error.message).not.toContain("secret body");
  });

  it("passes a hostile name through as data, and drops an id that is not plain", async () => {
    const { requests, fetch } = recorder((request) =>
      request.url.pathname.endsWith("/workspaces")
        ? [
            { id: "66f0pebblews", name: HOSTILE },
            { id: "../admin", name: "Other" },
          ]
        : [
            { id: "66f0pebblex", name: HOSTILE, provider: HOSTILE },
            { id: "a b\r\nX-Evil: 1", name: "Odd", provider: "twitter" },
          ],
    );
    const { ctx, lines } = context(fetch);
    const listing = await publerTarget.listChannels(ctx, {});
    expect(listing.groups).toEqual([
      {
        label: HOSTILE,
        settings: { workspace_id: "66f0pebblews" },
        channels: [{ id: "66f0pebblex", name: HOSTILE, network: HOSTILE }],
      },
    ]);
    expect(lines).toEqual([
      "Publer: 1 workspace(s) left out: their id is not a plain id",
      "Publer: 1 account(s) left out: their id is not a plain id",
    ]);
    for (const text of sentText(requests)) {
      expect(text).not.toContain("etc");
      expect(text).not.toContain("admin");
      expect(text).not.toContain("Evil");
    }
  });
});
