// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import type { Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { mixpostTarget } from "./index";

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

function context(fetchImpl: typeof fetch, env: Record<string, string> = { MIXPOST_API_KEY: KEY }) {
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

const HOST = "https://mixpost.pebble.example.com/mixpost";

describe("mixpost listChannels", () => {
  it("lists every workspace's accounts with GET requests only", async () => {
    const { requests, fetch } = recorder((request) =>
      fixture(request.url.pathname.endsWith("/workspaces") ? "workspaces" : "accounts"),
    );
    const listing = await mixpostTarget.listChannels(context(fetch).ctx, { host: `${HOST}/` });
    expect(listing).toEqual({
      groups: [
        {
          label: "Pebble",
          settings: { workspace: "0d9c8f4e-pebble" },
          channels: [
            { id: "1", name: "Pebble", network: "twitter", channel: "x" },
            { id: "4", name: "Pebble", network: "mastodon", channel: "mastodon" },
            {
              id: "7",
              name: "Pebble page",
              network: "facebook_page",
              channel: "facebook",
              note: "needs reconnecting in Mixpost",
            },
          ],
        },
      ],
    });
    expect(requests.map((r) => `${r.method} ${r.url.href}`)).toEqual([
      `GET ${HOST}/api/workspaces`,
      `GET ${HOST}/api/0d9c8f4e-pebble/accounts`,
    ]);
    for (const request of requests) {
      expect(request.headers).toEqual({
        authorization: `Bearer ${KEY}`,
        accept: "application/json",
      });
      expect(request.body).toBeUndefined();
    }
  });

  it("reads only the workspace the entry already names", async () => {
    const { requests, fetch } = recorder(() => fixture("accounts"));
    const listing = await mixpostTarget.listChannels(context(fetch).ctx, {
      host: HOST,
      workspace: "0d9c8f4e-pebble",
    });
    expect(requests.map((r) => `${r.method} ${r.url.pathname}`)).toEqual([
      "GET /mixpost/api/0d9c8f4e-pebble/accounts",
    ]);
    expect(listing.groups[0]?.settings).toEqual({ workspace: "0d9c8f4e-pebble" });
    expect(listing.groups[0]?.label).toBeUndefined();
  });

  it("says host cannot be looked up, and sends nothing without it", async () => {
    const { requests, fetch } = recorder(() => 500);
    await expect(mixpostTarget.listChannels(context(fetch).ctx, {})).rejects.toThrow(
      /set host to the address your Mixpost is served under/,
    );
    await expect(
      mixpostTarget.listChannels(context(fetch).ctx, { host: "http://mixpost.pebble.example.com" }),
    ).rejects.toThrow(/host must be an https URL/);
    expect(requests).toEqual([]);
  });

  it("names the env var when there is no token, and sends nothing", async () => {
    const { requests, fetch } = recorder(() => 500);
    await expect(
      mixpostTarget.listChannels(context(fetch, {}).ctx, { host: HOST }),
    ).rejects.toThrow("Set MIXPOST_API_KEY to a Mixpost access token");
    expect(requests).toEqual([]);
  });

  it("explains an instance that does not list workspaces", async () => {
    const { requests, fetch } = recorder(() => 404);
    await expect(mixpostTarget.listChannels(context(fetch).ctx, { host: HOST })).rejects.toThrow(
      /does not list workspaces \(GET \/workspaces answered 404\)\. Set workspace to/,
    );
    expect(requests).toHaveLength(1);
  });

  it.each([
    [401, "Mixpost rejected the access token in MIXPOST_API_KEY"],
    [403, "Mixpost rejected the access token in MIXPOST_API_KEY"],
    [500, "Mixpost GET /workspaces failed: 500"],
  ])("a %i names the status or the env var, never the token or the body", async (status, text) => {
    const { fetch } = recorder(() => status);
    const error = await mixpostTarget
      .listChannels(context(fetch).ctx, { host: HOST })
      .catch((e) => e);
    expect(error.message).toBe(text);
    expect(error.message).not.toContain(KEY);
    expect(error.message).not.toContain("secret body");
  });

  it("passes a hostile name through as data, and never puts one in an address", async () => {
    const { requests, fetch } = recorder((request) =>
      request.url.pathname.endsWith("/workspaces")
        ? {
            data: [
              { uuid: "0d9c8f4e-pebble", name: HOSTILE },
              { uuid: "../../admin", name: "Other" },
            ],
          }
        : { data: [{ id: 1, name: HOSTILE, username: HOSTILE, provider: HOSTILE }] },
    );
    const { ctx, lines } = context(fetch);
    const listing = await mixpostTarget.listChannels(ctx, { host: HOST });
    expect(listing.groups).toEqual([
      {
        label: HOSTILE,
        settings: { workspace: "0d9c8f4e-pebble" },
        channels: [{ id: "1", name: HOSTILE, network: HOSTILE }],
      },
    ]);
    expect(lines).toEqual(["Mixpost: 1 workspace(s) left out: their uuid is not a plain id"]);
    for (const text of sentText(requests)) {
      expect(text).not.toContain("etc");
      expect(text).not.toContain("admin");
    }
  });

  it("refuses an account id that is not a number", async () => {
    const { fetch } = recorder((request) =>
      request.url.pathname.endsWith("/workspaces")
        ? fixture("workspaces")
        : { data: [{ id: "1; drop", name: "Pebble", provider: "twitter" }] },
    );
    await expect(mixpostTarget.listChannels(context(fetch).ctx, { host: HOST })).rejects.toThrow(
      "Mixpost GET /0d9c8f4e-pebble/accounts answered an unexpected body",
    );
  });
});
