// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mixpostTarget } from "./index";

const KEY = "test-key-1f3a";
const TEXT = {
  x: "Pebble 1.4.0 is out: streak freezes.",
  linkedin: "Pebble 1.4.0 adds streak freezes.",
};

interface Recorded {
  method: string;
  url: URL;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A fetch that records every request and answers from `respond`, which throws on anything unexpected. */
function recorder(respond: (request: Recorded, earlier: Recorded[]) => unknown) {
  const requests: Recorded[] = [];
  const impl = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const raw = init?.body;
    let body: unknown;
    if (typeof raw === "string") body = JSON.parse(raw);
    else if (raw instanceof FormData) body = { form: [...raw.keys()] };
    else if (raw != null) body = "bytes";
    const request: Recorded = {
      method: init?.method ?? "GET",
      url,
      path: url.pathname,
      headers: Object.fromEntries(new Headers(init?.headers)),
      body,
    };
    const answer = respond(request, requests);
    requests.push(request);
    if (typeof answer === "number") return new Response("{}", { status: answer });
    return Response.json(answer);
  };
  return { requests, fetch: impl as unknown as typeof fetch };
}

function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)]);
}

const calls = (requests: Recorded[]) => requests.map((r) => `${r.method} ${r.path}`);

function context(fetchImpl: typeof fetch, env: Record<string, string> = { MIXPOST_API_KEY: KEY }) {
  const lines: string[] = [];
  const log = (message: string) => void lines.push(message);
  const ctx: Ctx = {
    logger: { debug: log, info: log, warn: log, error: log },
    fetch: fetchImpl,
    env: (name) => env[name],
    cwd: dir,
    signal: new AbortController().signal,
  };
  return { ctx, lines };
}

let dir: string;

async function writeBundle(social: { channel: string; path: string; images: string[] }[]) {
  const release = {
    schemaVersion: 1,
    app: "Pebble",
    version: "1.4.0",
    range: { from: "v1.3.0", to: "v1.4.0" },
    generatedAt: "2026-11-30T12:00:00Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [],
    genericLine: null,
    outputs: { changelog: { path: "changelog.md" }, social },
  };
  await writeFile(join(dir, "release.json"), JSON.stringify(release));
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-target-"));
  await mkdir(join(dir, "social"));
  await mkdir(join(dir, "images"));
  await writeFile(join(dir, "social/x.md"), `${TEXT.x}\n`);
  await writeFile(join(dir, "social/linkedin.md"), `${TEXT.linkedin}\n`);
  await writeFile(join(dir, "social/bluesky.md"), "Not mapped to an account.\n");
  await writeFile(join(dir, "images/card.png"), new Uint8Array([137, 80, 78, 71]));
  await writeBundle([
    { channel: "x", path: "social/x.md", images: ["images/card.png"] },
    { channel: "linkedin", path: "social/linkedin.md", images: [] },
    { channel: "bluesky", path: "social/bluesky.md", images: [] },
  ]);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const FORBIDDEN_KEYS = ["schedule", "schedule_now", "queue", "date", "time", "timezone", "status"];
const FORBIDDEN_PATHS = /\/posts\/(schedule|add-to-queue|approve)\//;
const ROOT = "/mixpost/api/ws-1";

const settings = (existing: Record<string, string> = {}) =>
  mixpostTarget.settings.parse({
    host: "https://mixpost.pebble.example.com/mixpost/",
    workspace: "ws-1",
    channels: { x: "11", linkedin: "22" },
    existing,
  });

function server(updateStatus: Record<string, number> = {}) {
  return recorder((request, earlier) => {
    const route = `${request.method} ${request.path}`;
    if (route === `POST ${ROOT}/media`) return { id: "7" };
    if (route === `POST ${ROOT}/posts`) {
      const created = earlier.filter((r) => `${r.method} ${r.path}` === route).length;
      return { uuid: `post-${created + 1}` };
    }
    if (request.method === "PUT" && request.path.startsWith(`${ROOT}/posts/`)) {
      return updateStatus[request.path.slice(`${ROOT}/posts/`.length)] ?? {};
    }
    throw new Error(`Unexpected request: ${route}`);
  });
}

function expectDraftsOnly(requests: Recorded[]) {
  for (const request of requests) {
    expect(request.url.origin).toBe("https://mixpost.pebble.example.com");
    expect(request.path).not.toMatch(FORBIDDEN_PATHS);
    expect(request.headers.authorization).toBe(`Bearer ${KEY}`);
    for (const key of keysOf(request.body)) expect(FORBIDDEN_KEYS).not.toContain(key);
  }
}

describe("mixpost target", () => {
  it("sends only draft requests on first run", async () => {
    const api = server();
    const { ctx, lines } = context(api.fetch);
    const result = await mixpostTarget.publish(ctx, { dir }, settings());

    expect(calls(api.requests)).toEqual([
      `POST ${ROOT}/media`,
      `POST ${ROOT}/posts`,
      `POST ${ROOT}/posts`,
    ]);
    expectDraftsOnly(api.requests);
    expect(api.requests[0]?.body).toEqual({ form: ["file"] });
    expect(api.requests[1]?.body).toEqual({
      accounts: [11],
      versions: [{ account_id: 0, is_original: true, content: [{ body: TEXT.x, media: [7] }] }],
    });
    expect(api.requests[2]?.body).toEqual({
      accounts: [22],
      versions: [
        { account_id: 0, is_original: true, content: [{ body: TEXT.linkedin, media: [] }] },
      ],
    });
    expect(result).toEqual({ links: [], ids: { x: "post-1", linkedin: "post-2" } });
    expect(lines.join("\n")).toContain("bluesky");
    expect(lines.join("\n")).not.toContain(KEY);
  });

  it("sends only draft requests on re-run, updating instead of creating", async () => {
    const first = server();
    const firstResult = await mixpostTarget.publish(context(first.fetch).ctx, { dir }, settings());

    const api = server();
    const result = await mixpostTarget.publish(
      context(api.fetch).ctx,
      { dir },
      settings(firstResult.ids),
    );

    expect(calls(api.requests)).toEqual([
      `POST ${ROOT}/media`,
      `PUT ${ROOT}/posts/post-1`,
      `PUT ${ROOT}/posts/post-2`,
    ]);
    expectDraftsOnly(api.requests);
    expect(api.requests[1]?.body).toEqual(first.requests[1]?.body);
    expect(result.ids).toEqual(firstResult.ids);
  });

  it("creates a new draft when the old one is gone, and keeps one that is no longer a draft", async () => {
    const api = server({ "gone-1": 404, "sent-2": 422 });
    const { ctx, lines } = context(api.fetch);
    const result = await mixpostTarget.publish(
      ctx,
      { dir },
      settings({ x: "gone-1", linkedin: "sent-2" }),
    );

    expect(calls(api.requests)).toEqual([
      `POST ${ROOT}/media`,
      `PUT ${ROOT}/posts/gone-1`,
      `POST ${ROOT}/posts`,
      `PUT ${ROOT}/posts/sent-2`,
    ]);
    expectDraftsOnly(api.requests);
    expect(result.ids).toEqual({ x: "post-1", linkedin: "sent-2" });
    expect(lines.join("\n")).toContain("no longer a draft");
  });

  it("names the env var, not the key, when the key is missing or a request fails", async () => {
    const api = server();
    await expect(
      mixpostTarget.publish(context(api.fetch, {}).ctx, { dir }, settings()),
    ).rejects.toThrow("MIXPOST_API_KEY");
    expect(api.requests).toEqual([]);

    const failing = recorder(() => 500);
    const error = await mixpostTarget
      .publish(context(failing.fetch).ctx, { dir }, settings())
      .catch((e: Error) => e);
    expect(String(error)).toContain("Mixpost POST /media failed: 500");
    expect(String(error)).not.toContain(KEY);
  });

  it("rejects a host or ids that could leak the key or change the path", () => {
    const parse = (over: Record<string, unknown>) =>
      mixpostTarget.settings.safeParse({
        host: "https://mixpost.pebble.example.com/mixpost",
        workspace: "ws-1",
        ...over,
      }).success;
    expect(parse({})).toBe(true);
    expect(parse({ host: "http://mixpost.pebble.example.com/mixpost" })).toBe(false);
    expect(parse({ host: "https://u:p@mixpost.pebble.example.com/mixpost" })).toBe(false);
    expect(parse({ host: "https://mixpost.pebble.example.com/mixpost?a=1" })).toBe(false);
    expect(parse({ workspace: ".." })).toBe(false);
    expect(parse({ workspace: "ws/../other" })).toBe(false);
    expect(parse({ existing: { x: "." } })).toBe(false);
  });

  it("plans without calling the service", async () => {
    const api = server();
    const plan = await mixpostTarget.plan(
      context(api.fetch).ctx,
      { dir },
      settings({ x: "post-1" }),
    );
    expect(plan.actions).toEqual(["Update draft post-1 for x", "Create draft for linkedin"]);
    expect(api.requests).toEqual([]);
  });

  it("refuses a path that leaves the bundle", async () => {
    await writeBundle([{ channel: "x", path: "../outside.md", images: [] }]);
    const api = server();
    await expect(
      mixpostTarget.publish(context(api.fetch).ctx, { dir }, settings()),
    ).rejects.toThrow("outside the bundle");
    expect(api.requests).toEqual([]);
  });
});
