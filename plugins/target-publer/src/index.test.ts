// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPublerTarget } from "./index";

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

function context(fetchImpl: typeof fetch, env: Record<string, string> = { PUBLER_API_KEY: KEY }) {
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

const FORBIDDEN_KEYS = ["scheduled_at", "auto", "recurring", "recycling", "range", "share"];
const FORBIDDEN_PATHS = /\/schedule\/publish|\/state$|\/reschedule$/;
const ROOT = "/api/v1";
const target = createPublerTarget({ sleep: async () => {} });

const settings = (existing: Record<string, string> = {}) =>
  target.settings.parse({
    workspace_id: "ws-1",
    channels: { x: "acc-x", linkedin: "acc-li" },
    existing,
  });

interface Bulk {
  bulk: { state: string; posts: { networks: Record<string, { text: string }> }[] };
}

function server(
  options: {
    states?: Record<string, string | number>;
    job?: (payload: unknown) => unknown;
    jobPayload?: unknown;
    listed?: boolean;
  } = {},
) {
  return recorder((request, earlier) => {
    const route = `${request.method} ${request.path}`;
    const seen = earlier.filter((r) => `${r.method} ${r.path}` === route).length;
    if (route === `POST ${ROOT}/media`) return { id: "med-1" };
    if (route === `POST ${ROOT}/posts/schedule`) return { data: { job_id: `job-${seen + 1}` } };
    if (request.method === "GET" && request.path.startsWith(`${ROOT}/job_status/job-`)) {
      if (seen === 0) return { status: "working" };
      const payload = options.jobPayload ?? { failures: {} };
      return options.job ? options.job(payload) : { status: "complete", payload };
    }
    if (route === `GET ${ROOT}/posts`) {
      expect(request.url.searchParams.get("state")).toBe("draft");
      const account = request.url.searchParams.get("account_ids[]");
      const created = earlier.findLast((r) => r.path === `${ROOT}/posts/schedule`)?.body as Bulk;
      const text = Object.values(created.bulk.posts[0]?.networks ?? {})[0]?.text;
      const posts = [
        { id: "other", text: "An older draft" },
        { id: `draft-${account}`, text },
      ];
      return { posts: options.listed === false ? [] : posts };
    }
    if (request.method === "GET" && request.path.startsWith(`${ROOT}/posts/`)) {
      const id = request.path.slice(`${ROOT}/posts/`.length);
      const state = options.states?.[id] ?? "draft";
      return typeof state === "number" ? state : { id, state };
    }
    if (request.method === "PUT" && request.path.startsWith(`${ROOT}/posts/`)) return {};
    throw new Error(`Unexpected request: ${route}`);
  });
}

function expectDraftsOnly(requests: Recorded[]) {
  for (const request of requests) {
    expect(request.url.origin).toBe("https://app.publer.com");
    expect(request.path).not.toMatch(FORBIDDEN_PATHS);
    expect(request.headers.authorization).toBe(`Bearer-API ${KEY}`);
    expect(request.headers["publer-workspace-id"]).toBe("ws-1");
    const keys = keysOf(request.body);
    for (const key of keys) expect(FORBIDDEN_KEYS).not.toContain(key);
    // Every request that creates a post says draft; nothing else may carry a state at all.
    if (request.path === `${ROOT}/posts/schedule`) {
      expect((request.body as Bulk).bulk.state).toBe("draft");
      expect(keys.filter((key) => key === "state")).toHaveLength(1);
    } else {
      expect(keys).not.toContain("state");
    }
  }
}

describe("publer target", () => {
  it("sends only draft requests on first run, each with state draft", async () => {
    const api = server();
    const { ctx, lines } = context(api.fetch);
    const result = await target.publish(ctx, { dir }, settings());

    expect(calls(api.requests)).toEqual([
      `POST ${ROOT}/media`,
      `POST ${ROOT}/posts/schedule`,
      `GET ${ROOT}/job_status/job-1`,
      `GET ${ROOT}/job_status/job-1`,
      `GET ${ROOT}/posts`,
      `POST ${ROOT}/posts/schedule`,
      `GET ${ROOT}/job_status/job-2`,
      `GET ${ROOT}/job_status/job-2`,
      `GET ${ROOT}/posts`,
    ]);
    expectDraftsOnly(api.requests);
    expect(api.requests[0]?.body).toEqual({ form: ["file"] });
    expect(api.requests[1]?.body).toEqual({
      bulk: {
        state: "draft",
        posts: [
          {
            networks: {
              twitter: { type: "photo", text: TEXT.x, media: [{ id: "med-1", type: "image" }] },
            },
            accounts: [{ id: "acc-x" }],
          },
        ],
      },
    });
    expect(api.requests[5]?.body).toEqual({
      bulk: {
        state: "draft",
        posts: [
          {
            networks: { linkedin: { type: "status", text: TEXT.linkedin, media: [] } },
            accounts: [{ id: "acc-li" }],
          },
        ],
      },
    });
    expect(result).toEqual({ links: [], ids: { x: "draft-acc-x", linkedin: "draft-acc-li" } });
    expect(lines.join("\n")).toContain("bluesky");
    expect(lines.join("\n")).not.toContain(KEY);
  });

  it("sends only draft requests on re-run, updating instead of creating", async () => {
    const first = await target.publish(context(server().fetch).ctx, { dir }, settings());

    const api = server();
    const result = await target.publish(context(api.fetch).ctx, { dir }, settings(first.ids));

    expect(calls(api.requests)).toEqual([
      `GET ${ROOT}/posts/draft-acc-x`,
      `PUT ${ROOT}/posts/draft-acc-x`,
      `GET ${ROOT}/posts/draft-acc-li`,
      `PUT ${ROOT}/posts/draft-acc-li`,
    ]);
    expectDraftsOnly(api.requests);
    expect(api.requests[1]?.body).toEqual({ post: { text: TEXT.x } });
    expect(result.ids).toEqual(first.ids);
  });

  it("creates a new draft, still with state draft, when the old one is gone", async () => {
    const api = server({ states: { gone: 422 } });
    const result = await target.publish(
      context(api.fetch).ctx,
      { dir },
      settings({ linkedin: "gone" }),
    );

    expect(calls(api.requests).slice(-5)).toEqual([
      `GET ${ROOT}/posts/gone`,
      `POST ${ROOT}/posts/schedule`,
      `GET ${ROOT}/job_status/job-2`,
      `GET ${ROOT}/job_status/job-2`,
      `GET ${ROOT}/posts`,
    ]);
    expectDraftsOnly(api.requests);
    expect(result.ids).toEqual({ x: "draft-acc-x", linkedin: "draft-acc-li" });
  });

  it("never edits a post a person has scheduled or published", async () => {
    const api = server({ states: { "p-x": "scheduled_approved", "p-li": "published" } });
    const { ctx, lines } = context(api.fetch);
    const result = await target.publish(ctx, { dir }, settings({ x: "p-x", linkedin: "p-li" }));

    expect(calls(api.requests)).toEqual([`GET ${ROOT}/posts/p-x`, `GET ${ROOT}/posts/p-li`]);
    expectDraftsOnly(api.requests);
    expect(result.ids).toEqual({ x: "p-x", linkedin: "p-li" });
    expect(lines.join("\n")).toContain("post p-x for x is scheduled_approved, left as it is");
  });

  it("reads a failure from a job nested under data.result", async () => {
    const api = server({
      jobPayload: { failures: { "acc-x": "rejected" } },
      job: (result) => ({ data: { status: "complete", result } }),
    });
    await expect(target.publish(context(api.fetch).ctx, { dir }, settings())).rejects.toThrow(
      "Publer could not create the draft",
    );
  });

  it("rejects an api_url or ids that could leak the key or change the path", () => {
    const parse = (over: Record<string, unknown>) =>
      target.settings.safeParse({ workspace_id: "ws-1", ...over }).success;
    expect(parse({})).toBe(true);
    expect(parse({ api_url: "http://app.publer.com/api/v1" })).toBe(false);
    expect(parse({ api_url: "https://u:p@app.publer.com/api/v1" })).toBe(false);
    expect(parse({ workspace_id: "ws\r\nX-Evil: 1" })).toBe(false);
    expect(parse({ existing: { x: ".." } })).toBe(false);
    expect(parse({ channels: { x: "../a" } })).toBe(false);
  });

  it("uses the post id from the job result when there is one", async () => {
    const api = server({ jobPayload: { failures: {}, posts: [{ id: 501 }] } });
    const result = await target.publish(context(api.fetch).ctx, { dir }, settings());
    expect(calls(api.requests)).not.toContain(`GET ${ROOT}/posts`);
    expectDraftsOnly(api.requests);
    expect(result.ids).toEqual({ x: "501", linkedin: "501" });
  });

  it("warns and returns no id when the new draft cannot be found", async () => {
    const api = server({ listed: false });
    const { ctx, lines } = context(api.fetch);
    const result = await target.publish(ctx, { dir }, settings());
    expect(result.ids).toEqual({});
    expect(lines.join("\n")).toContain("its id could not be found");
  });

  it("stops when the job reports a failure", async () => {
    const api = server({ jobPayload: { failures: { "acc-x": "rejected" } } });
    await expect(target.publish(context(api.fetch).ctx, { dir }, settings())).rejects.toThrow(
      "Publer could not create the draft",
    );
    expectDraftsOnly(api.requests);
  });

  it("names the env var, not the key, when the key is missing or a request fails", async () => {
    const api = server();
    await expect(target.publish(context(api.fetch, {}).ctx, { dir }, settings())).rejects.toThrow(
      "PUBLER_API_KEY",
    );
    expect(api.requests).toEqual([]);

    const failing = recorder(() => 500);
    const error = await target
      .publish(context(failing.fetch).ctx, { dir }, settings())
      .catch((e: Error) => e);
    expect(String(error)).toContain("Publer POST /media failed: 500");
    expect(String(error)).not.toContain(KEY);
  });

  it("plans without calling the service", async () => {
    const api = server();
    const plan = await target.plan(context(api.fetch).ctx, { dir }, settings({ x: "p-1" }));
    expect(plan.actions).toEqual(["Update draft p-1 for x", "Create draft for linkedin"]);
    expect(api.requests).toEqual([]);
  });
});
