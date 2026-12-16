// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Ctx, partlyPublished } from "@justshipped/sdk";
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
  /** A form's text fields, by name. */
  fields?: Record<string, string>;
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
      ...(raw instanceof FormData
        ? {
            fields: Object.fromEntries(
              [...raw.entries()].filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
              ),
            ),
          }
        : {}),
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

function server(updateStatus: Record<string, unknown> = {}, read: Record<string, unknown> = {}) {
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
    if (request.method === "GET" && request.path.startsWith(`${ROOT}/posts/`)) {
      return read[request.path.slice(`${ROOT}/posts/`.length)] ?? 404;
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
    const api = server({ "gone-1": 404, "sent-2": 422 }, { "sent-2": { status: "published" } });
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
      `GET ${ROOT}/posts/sent-2`,
    ]);
    expectDraftsOnly(api.requests);
    expect(result.ids).toEqual({ x: "post-1", linkedin: "sent-2" });
    expect(lines.join("\n")).toContain("post sent-2 for linkedin is published, no longer a draft");
  });

  it("reads a wrapped status, and keeps a post that failed to publish", async () => {
    const api = server({ "fail-1": 422 }, { "fail-1": { data: { status: "FAILED" } } });
    const { ctx, lines } = context(api.fetch);
    const result = await mixpostTarget.publish(ctx, { dir }, settings({ x: "fail-1" }));
    expect(result.ids).toEqual({ x: "fail-1", linkedin: "post-1" });
    expect(lines.join("\n")).toContain("is failed, no longer a draft");
    expectDraftsOnly(api.requests);
  });

  it("fails, rather than reporting success, when a draft update fails validation", async () => {
    const invalid = {
      message: "The body is invalid.",
      errors: { "versions.0.content.0.body": [] },
    };
    for (const read of [{ status: "draft" }, { status: "scheduled" }, 404]) {
      const api = server({ "draft-1": invalid }, { "draft-1": read });
      // The recorder answers 200 to an object, so a 422 with a body is built here.
      const fetch422: typeof fetch = async (input, init) => {
        const res = await api.fetch(input, init);
        const isUpdate = init?.method === "PUT";
        return isUpdate ? new Response(await res.text(), { status: 422 }) : res;
      };
      const error = await mixpostTarget
        .publish(context(fetch422).ctx, { dir }, settings({ x: "draft-1" }))
        .catch((e: Error) => e);
      expect(String(error)).toContain(
        "Mixpost PUT /posts/draft-1 failed: 422 (invalid: versions.0.content.0.body)",
      );
      expect(String(error)).not.toContain("The body is invalid");
      expect(calls(api.requests).slice(-2)).toEqual([
        `PUT ${ROOT}/posts/draft-1`,
        `GET ${ROOT}/posts/draft-1`,
      ]);
      expectDraftsOnly(api.requests);
    }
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

  it("refuses a file or folder in the bundle that links outside it", async () => {
    const outside = await mkdtemp(join(tmpdir(), "justshipped-outside-"));
    try {
      await writeFile(join(outside, "private.md"), "private\n");
      await writeFile(join(outside, "private.png"), new Uint8Array([1]));
      await symlink(join(outside, "private.md"), join(dir, "social/linked.md"));
      await symlink(outside, join(dir, "linked"));
      for (const social of [
        { channel: "x", path: "social/linked.md", images: [] },
        { channel: "x", path: "social/x.md", images: ["linked/private.png"] },
        { channel: "x", path: "linked/private.md", images: [] },
      ]) {
        await writeBundle([social]);
        const api = server();
        await expect(
          mixpostTarget.publish(context(api.fetch).ctx, { dir }, settings()),
        ).rejects.toThrow("is a symlink, or under one");
        expect(api.requests).toEqual([]);
      }
      await rm(join(dir, "release.json"));
      await writeFile(join(outside, "release.json"), "{}");
      await symlink(join(outside, "release.json"), join(dir, "release.json"));
      await expect(
        mixpostTarget.publish(context(server().fetch).ctx, { dir }, settings()),
      ).rejects.toThrow("is a symlink, or under one");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("refuses a link inside the bundle even when it stays inside", async () => {
    await symlink(join(dir, "social/x.md"), join(dir, "social/alias.md"));
    await writeBundle([{ channel: "x", path: "social/alias.md", images: [] }]);
    const api = server();
    await expect(
      mixpostTarget.publish(context(api.fetch).ctx, { dir }, settings()),
    ).rejects.toThrow("is a symlink, or under one");
    expect(api.requests).toEqual([]);
  });

  it("still reads a bundle through a symlinked folder", async () => {
    await writeBundle([{ channel: "x", path: "social/x.md", images: [] }]);
    const parent = await mkdtemp(join(tmpdir(), "justshipped-link-"));
    try {
      await symlink(dir, join(parent, "bundle"));
      const api = server();
      const result = await mixpostTarget.publish(
        context(api.fetch).ctx,
        { dir: join(parent, "bundle") },
        settings(),
      );
      expect(result.ids).toEqual({ x: "post-1" });
      expect(api.requests[0]?.body).toMatchObject({
        versions: [{ content: [{ body: TEXT.x }] }],
      });
    } finally {
      await rm(parent, { recursive: true, force: true });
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
  method === "POST" && url.pathname === `${ROOT}/posts`;

describe("mixpost target, failing part-way", () => {
  it("reports the drafts made before the failure, so a re-run creates only what is missing", async () => {
    const { ctx } = context(refusing(server().fetch, isCreate, 2));
    const error = await mixpostTarget.publish(ctx, { dir }, settings()).catch((thrown) => thrown);

    expect((error as Error).message).toBe(`Mixpost POST /posts failed: 500`);
    expect(partlyPublished(error)).toEqual({ links: [], ids: { x: "post-1" } });

    const again = server();
    const result = await mixpostTarget.publish(
      context(again.fetch).ctx,
      { dir },
      settings({ x: "post-1" }),
    );
    expect(calls(again.requests).filter((call) => call.includes("/posts"))).toEqual([
      `PUT ${ROOT}/posts/post-1`,
      `POST ${ROOT}/posts`,
    ]);
    expectDraftsOnly(again.requests);
    expect(result.ids.x).toBe("post-1");
    expect(Object.keys(result.ids)).toEqual(["x", "linkedin"]);
  });

  it("fails plainly when nothing was made yet", async () => {
    const { ctx } = context(refusing(server().fetch, isCreate, 1));
    const error = await mixpostTarget.publish(ctx, { dir }, settings()).catch((thrown) => thrown);
    expect((error as Error).message).toBe(`Mixpost POST /posts failed: 500`);
    expect(partlyPublished(error)).toBeUndefined();
  });
});

describe("mixpost alt text, threads and app link", () => {
  const fixture = (name: string): unknown =>
    JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));
  const THREAD = [
    TEXT.x,
    "Streak freezes: Keep a streak through a sick day.",
    "Everything in Pebble 1.4.0: https://pebble.example.com",
  ];
  beforeEach(async () => {
    await writeFile(join(dir, "social/x.thread.md"), `${THREAD.join("\n\n---\n\n")}\n`);
    await writeFile(join(dir, "social/linkedin.thread.md"), "One.\n\n---\n\nTwo.\n");
    await writeFile(
      join(dir, "images/card.json"),
      JSON.stringify({
        template: "feature-card",
        fields: {},
        alt: `Pebble 1.4.0: ${"streak ".repeat(60)}`,
      }),
    );
    await writeBundle([
      {
        channel: "x",
        path: "social/x.md",
        images: ["images/card.png"],
        thread: "social/x.thread.md",
      },
      {
        channel: "linkedin",
        path: "social/linkedin.md",
        images: [],
        thread: "social/linkedin.thread.md",
      },
    ]);
  });

  it("uploads the alt text cut to Mixpost's limit and drafts the thread as content blocks", async () => {
    const api = server();
    const result = await mixpostTarget.publish(context(api.fetch).ctx, { dir }, settings());
    expectDraftsOnly(api.requests);
    expect(api.requests[0]?.body).toEqual({ form: ["file", "alt_text"] });
    const alt = api.requests[0]?.fields?.alt_text ?? "";
    expect(alt.startsWith("Pebble 1.4.0: streak")).toBe(true);
    expect([...new Intl.Segmenter().segment(alt)].length).toBeLessThanOrEqual(255);
    expect(api.requests[1]?.body).toEqual(fixture("post-thread-request"));
    expect(api.requests[2]?.body).toEqual({
      accounts: [22],
      versions: [
        { account_id: 0, is_original: true, content: [{ body: TEXT.linkedin, media: [] }] },
      ],
    });
    expect(result.notes).toEqual([
      "Mixpost takes no thread for linkedin: the single post was sent.",
    ]);
  });

  it("leads the thread with the single post as it is, when only the single post was edited", async () => {
    await writeFile(join(dir, "social/x.md"), "Pebble 1.4.0: edited by hand.\n");
    const api = server();
    await mixpostTarget.publish(context(api.fetch).ctx, { dir }, settings());
    expectDraftsOnly(api.requests);
    const body = api.requests[1]?.body as {
      versions: { content: { body: string }[] }[];
    };
    expect(body.versions[0]?.content.map((block) => block.body)).toEqual([
      "Pebble 1.4.0: edited by hand.",
      THREAD[1],
      THREAD[2],
    ]);
  });

  it.each([
    [undefined, []],
    [
      "https://mixpost.pebble.example.com/mixpost",
      [
        { label: "Mixpost draft (x)", url: "https://mixpost.pebble.example.com/mixpost" },
        { label: "Mixpost draft (linkedin)", url: "https://mixpost.pebble.example.com/mixpost" },
      ],
    ],
  ])("records the app link %s for each draft", async (app_url, links) => {
    const api = server();
    const result = await mixpostTarget.publish(
      context(api.fetch).ctx,
      { dir },
      mixpostTarget.settings.parse({ ...settings(), app_url }),
    );
    expect(result.links).toEqual(links);
  });
});
