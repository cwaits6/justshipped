// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Ctx, partlyPublished } from "@justshipped/sdk";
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

async function writeBundle(
  social: { channel: string; path: string; images: string[]; thread?: string }[],
) {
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
  bulk: { state: string; posts: { accounts: { id: string }[] }[] };
}

const TEXT_OF: Record<string, string> = { "acc-x": TEXT.x, "acc-li": TEXT.linkedin };

function server(
  options: {
    states?: Record<string, string | number>;
    job?: (payload: unknown) => unknown;
    jobPayload?: unknown;
    /** false: a created draft never shows up in the list; 2: each creation shows up twice. */
    listed?: boolean | 2;
    /** Drafts per page of the post list; all on one page when absent. */
    perPage?: number;
    /** An older draft with the same text is already there, listed first. */
    twin?: boolean;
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
      const account = request.url.searchParams.get("account_ids[]") ?? "";
      const text = TEXT_OF[account];
      const posts: { id: string; text: string | undefined; account_id: string }[] = [
        { id: "other", text: "An older draft", account_id: account },
      ];
      if (options.twin) posts.unshift({ id: `older-${account}`, text, account_id: account });
      const made = earlier.filter(
        (r) =>
          r.path === `${ROOT}/posts/schedule` &&
          (r.body as Bulk).bulk.posts[0]?.accounts[0]?.id === account,
      ).length;
      const copies = options.listed === false ? 0 : options.listed === 2 ? 2 : 1;
      for (let n = 0; n < made * copies; n++) {
        posts.push({
          id: n === 0 ? `draft-${account}` : `draft-${account}-${n}`,
          text,
          account_id: account,
        });
      }
      const size = options.perPage ?? posts.length;
      const page = Number(request.url.searchParams.get("page") ?? 0);
      return {
        posts: posts.slice(page * size, (page + 1) * size),
        page,
        total_pages: Math.max(1, Math.ceil(posts.length / size)),
      };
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
      `GET ${ROOT}/posts`,
      `POST ${ROOT}/posts/schedule`,
      `GET ${ROOT}/job_status/job-1`,
      `GET ${ROOT}/job_status/job-1`,
      `GET ${ROOT}/posts`,
      `GET ${ROOT}/posts`,
      `POST ${ROOT}/posts/schedule`,
      `GET ${ROOT}/job_status/job-2`,
      `GET ${ROOT}/job_status/job-2`,
      `GET ${ROOT}/posts`,
    ]);
    expectDraftsOnly(api.requests);
    expect(api.requests[0]?.body).toEqual({ form: ["file"] });
    expect(api.requests[2]?.body).toEqual({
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
    expect(api.requests[7]?.body).toEqual({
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
    expect(result).toEqual({
      links: [
        { label: "Publer draft (x)", url: "https://app.publer.com" },
        { label: "Publer draft (linkedin)", url: "https://app.publer.com" },
      ],
      ids: { x: "draft-acc-x", linkedin: "draft-acc-li" },
    });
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

    expect(calls(api.requests).slice(-6)).toEqual([
      `GET ${ROOT}/posts/gone`,
      `GET ${ROOT}/posts`,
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

  it("reads the documented data.result.payload job shape, for failures and success", async () => {
    const documented = (payload: unknown) => ({
      success: true,
      data: { status: "complete", result: { status: "complete", payload, plan: {} } },
    });
    const rejected = server({ jobPayload: { failures: { "acc-x": "rejected" } }, job: documented });
    await expect(target.publish(context(rejected.fetch).ctx, { dir }, settings())).rejects.toThrow(
      "Publer could not create the draft",
    );
    // The rejection is reported, not passed over for a draft lookup.
    expect(calls(rejected.requests).at(-1)).toBe(`GET ${ROOT}/job_status/job-1`);

    const failed = server({
      job: () => ({ data: { status: "complete", result: { status: "failed", payload: {} } } }),
    });
    await expect(target.publish(context(failed.fetch).ctx, { dir }, settings())).rejects.toThrow(
      "Publer could not create the draft",
    );

    const fine = server({ jobPayload: { failures: {}, posts: [{ id: 77 }] }, job: documented });
    const result = await target.publish(context(fine.fetch).ctx, { dir }, settings());
    expect(result.ids).toEqual({ x: "77", linkedin: "77" });
    expectDraftsOnly(fine.requests);
  });

  it("finds the new draft on a later page of the post list", async () => {
    const api = server({ perPage: 1 });
    const result = await target.publish(context(api.fetch).ctx, { dir }, settings());
    expect(result.ids).toEqual({ x: "draft-acc-x", linkedin: "draft-acc-li" });
    const pages = api.requests
      .filter((r) => r.path === `${ROOT}/posts`)
      .map((r) => r.url.searchParams.get("page"));
    // Per channel: one page before the draft exists, two after.
    expect(pages).toEqual(["0", "0", "1", "0", "0", "1"]);
    expectDraftsOnly(api.requests);
  });

  it("never takes an older draft with the same text for the new one", async () => {
    const api = server({ twin: true, perPage: 2 });
    const result = await target.publish(context(api.fetch).ctx, { dir }, settings());
    expect(result.ids).toEqual({ x: "draft-acc-x", linkedin: "draft-acc-li" });
    expectDraftsOnly(api.requests);
  });

  it("keeps no id when two new drafts share the text", async () => {
    const api = server({ listed: 2 });
    const { ctx, lines } = context(api.fetch);
    const result = await target.publish(ctx, { dir }, settings());
    expect(result.ids).toEqual({});
    expect(lines.join("\n")).toContain("its id could not be found");
    expectDraftsOnly(api.requests);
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
    // Only the list read before each draft is created; none is needed after.
    expect(calls(api.requests).filter((c) => c === `GET ${ROOT}/posts`)).toHaveLength(2);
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

  it("refuses a file or folder in the bundle that links outside it", async () => {
    const outside = await mkdtemp(join(tmpdir(), "justshipped-outside-"));
    try {
      await writeFile(join(outside, "private.md"), "private\n");
      await writeFile(join(outside, "private.png"), new Uint8Array([1]));
      await writeFile(join(outside, "release.json"), "{}");
      await symlink(join(outside, "private.md"), join(dir, "social/linked.md"));
      await symlink(outside, join(dir, "linked"));
      for (const social of [
        { channel: "x", path: "social/linked.md", images: [] },
        { channel: "x", path: "social/x.md", images: ["linked/private.png"] },
        { channel: "x", path: "linked/private.md", images: [] },
      ]) {
        await writeBundle([social]);
        const api = server();
        await expect(target.publish(context(api.fetch).ctx, { dir }, settings())).rejects.toThrow(
          "is a symlink, or under one",
        );
        expect(api.requests).toEqual([]);
      }
      await rm(join(dir, "release.json"));
      await symlink(join(outside, "release.json"), join(dir, "release.json"));
      await expect(
        target.publish(context(server().fetch).ctx, { dir }, settings()),
      ).rejects.toThrow("is a symlink, or under one");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

/** A fetch that answers 500 from the `nth` request `match` picks on, and passes the rest on. */
function refusing(
  inner: typeof fetch,
  match: (method: string, url: URL) => boolean,
  nth: number,
): typeof fetch {
  let seen = 0;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    if (match(init?.method ?? "GET", new URL(String(input))) && ++seen >= nth) {
      return new Response("{}", { status: 500 });
    }
    return inner(input, init);
  }) as typeof fetch;
}

const isCreate = (method: string, url: URL) =>
  method === "POST" && url.pathname === `${ROOT}/posts/schedule`;

describe("publer target, failing part-way", () => {
  it("reports the drafts made before the failure, so a re-run creates only what is missing", async () => {
    const { ctx } = context(refusing(server().fetch, isCreate, 2));
    const error = await target.publish(ctx, { dir }, settings()).catch((thrown) => thrown);

    expect(error).toBeInstanceOf(Error);
    expect(partlyPublished(error)).toEqual({
      links: [{ label: "Publer draft (x)", url: "https://app.publer.com" }],
      ids: { x: "draft-acc-x" },
    });
    expect((error as Error).cause).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(((error as Error).cause as Error).message);

    const again = server();
    const result = await target.publish(
      context(again.fetch).ctx,
      { dir },
      settings({ x: "draft-acc-x" }),
    );
    const writes = calls(again.requests).filter((call) => !call.startsWith("GET "));
    expect(writes).toEqual([`PUT ${ROOT}/posts/draft-acc-x`, `POST ${ROOT}/posts/schedule`]);
    expectDraftsOnly(again.requests);
    expect(result.ids).toEqual({ x: "draft-acc-x", linkedin: "draft-acc-li" });
  });

  it("fails plainly when nothing was made yet", async () => {
    const { ctx } = context(refusing(server().fetch, isCreate, 1));
    const error = await target.publish(ctx, { dir }, settings()).catch((thrown) => thrown);
    expect(error).toBeInstanceOf(Error);
    expect(partlyPublished(error)).toBeUndefined();
  });
});

describe("publer threads, alt text and app link", () => {
  it("sends the single post and no alt text, and says a thread was not taken", async () => {
    await writeFile(join(dir, "social/x.thread.md"), "One.\n\n---\n\nTwo.\n");
    await writeFile(
      join(dir, "images/card.json"),
      JSON.stringify({
        template: "feature-card",
        fields: {},
        alt: "Pebble 1.4.0: Streak freezes.",
      }),
    );
    await writeBundle([
      {
        channel: "x",
        path: "social/x.md",
        images: ["images/card.png"],
        thread: "social/x.thread.md",
      },
      { channel: "linkedin", path: "social/linkedin.md", images: [] },
    ]);
    const api = server();
    const result = await target.publish(context(api.fetch).ctx, { dir }, settings());
    expectDraftsOnly(api.requests);
    for (const request of api.requests) {
      expect(JSON.stringify(request.body ?? "")).not.toContain("Streak freezes.");
      expect(JSON.stringify(request.body ?? "")).not.toContain("Two.");
    }
    expect(result.notes).toEqual(["Publer takes no thread: the single post for x was sent."]);
  });

  it("says a thread was not taken when the draft was made but its id was not found", async () => {
    await writeFile(join(dir, "social/x.thread.md"), "One.\n\n---\n\nTwo.\n");
    await writeBundle([
      { channel: "x", path: "social/x.md", images: [], thread: "social/x.thread.md" },
    ]);
    const api = server({ listed: false });
    const result = await target.publish(context(api.fetch).ctx, { dir }, settings());
    expect(result.ids).toEqual({});
    expect(result.notes).toEqual(["Publer takes no thread: the single post for x was sent."]);
  });

  it.each([
    [undefined, "https://app.publer.com"],
    ["https://app.publer.com/workspaces/ws-1", "https://app.publer.com/workspaces/ws-1"],
  ])("records the app link %s for each draft", async (app_url, url) => {
    const api = server();
    const result = await target.publish(
      context(api.fetch).ctx,
      { dir },
      target.settings.parse({ ...settings(), app_url }),
    );
    expect(result.links).toEqual([
      { label: "Publer draft (x)", url },
      { label: "Publer draft (linkedin)", url },
    ]);
  });
});
