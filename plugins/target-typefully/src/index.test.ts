// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Ctx, PartlyPublishedError, partlyPublished } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTypefullyTarget } from "./index";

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

const FORBIDDEN_KEYS = ["publish_at", "plan_at", "share", "schedule", "scheduled_date", "status"];
const SET = "/v2/social-sets/set-1";
const UPLOAD_URL = "https://uploads.pebble.example.com/m1?signature=abc";
const target = createTypefullyTarget({ sleep: async () => {} });

const settings = (existing: Record<string, string> = {}) =>
  target.settings.parse({
    social_set_id: "set-1",
    channels: { x: "x", linkedin: "linkedin" },
    existing,
  });

function server(
  override: (route: string) => number | undefined = () => undefined,
  statuses: Record<string, string> = {},
) {
  return recorder((request, earlier) => {
    const route = `${request.method} ${request.path}`;
    const seen = earlier.filter((r) => `${r.method} ${r.path}` === route).length;
    const status = override(route);
    if (status !== undefined) return status;
    if (request.url.href === UPLOAD_URL && request.method === "PUT") return {};
    if (request.url.origin !== "https://api.typefully.com") {
      throw new Error(`Unexpected host: ${request.url.origin}`);
    }
    if (route === `POST ${SET}/media/upload`) return { media_id: "m1", upload_url: UPLOAD_URL };
    if (route === `GET ${SET}/media/m1`) return { status: seen === 0 ? "processing" : "ready" };
    if (route === `POST ${SET}/drafts`) {
      const id = 101 + seen;
      return { id, private_url: `https://typefully.com/?d=${id}` };
    }
    if (request.method === "GET" && request.path.startsWith(`${SET}/drafts/`)) {
      const id = request.path.slice(`${SET}/drafts/`.length);
      const status = statuses[id] ?? "draft";
      return { id: Number(id), status, private_url: `https://typefully.com/?d=${id}` };
    }
    if (request.method === "PATCH" && request.path.startsWith(`${SET}/drafts/`)) {
      const id = request.path.slice(`${SET}/drafts/`.length);
      return { id: Number(id), private_url: `https://typefully.com/?d=${id}` };
    }
    throw new Error(`Unexpected request: ${route}`);
  });
}

function expectDraftsOnly(requests: Recorded[]) {
  for (const request of requests) {
    expect(request.url.href).not.toContain("queue");
    expect(request.url.href).not.toContain("publish");
    for (const key of keysOf(request.body)) expect(FORBIDDEN_KEYS).not.toContain(key);
    // The key goes to the API and never to the presigned upload URL.
    if (request.url.href === UPLOAD_URL) expect(request.headers).toEqual({});
    else expect(request.headers.authorization).toBe(`Bearer ${KEY}`);
  }
}

describe("typefully target", () => {
  it("sends only draft requests on first run and never publish_at", async () => {
    const api = server();
    const { ctx, lines } = context(api.fetch);
    const result = await target.publish(ctx, { dir }, settings());

    expect(calls(api.requests)).toEqual([
      `POST ${SET}/media/upload`,
      "PUT /m1",
      `GET ${SET}/media/m1`,
      `GET ${SET}/media/m1`,
      `POST ${SET}/drafts`,
      `POST ${SET}/drafts`,
    ]);
    expectDraftsOnly(api.requests);
    expect(api.requests[0]?.body).toEqual({ file_name: "card.png" });
    expect(api.requests[1]?.body).toBe("bytes");
    expect(api.requests[4]?.body).toEqual({
      platforms: { x: { enabled: true, posts: [{ text: TEXT.x, media_ids: ["m1"] }] } },
      draft_title: "Pebble 1.4.0",
    });
    expect(api.requests[5]?.body).toEqual({
      platforms: { linkedin: { enabled: true, posts: [{ text: TEXT.linkedin, media_ids: [] }] } },
      draft_title: "Pebble 1.4.0",
    });
    expect(result.ids).toEqual({ x: "101", linkedin: "102" });
    expect(result.links).toEqual([
      { label: "Typefully draft for x", url: "https://typefully.com/?d=101" },
      { label: "Typefully draft for linkedin", url: "https://typefully.com/?d=102" },
    ]);
    expect(lines.join("\n")).toContain("bluesky");
    expect(lines.join("\n")).not.toContain(KEY);
  });

  it("sends only draft requests on re-run, updating instead of creating", async () => {
    const first = await target.publish(context(server().fetch).ctx, { dir }, settings());

    const api = server();
    const result = await target.publish(context(api.fetch).ctx, { dir }, settings(first.ids));

    expect(calls(api.requests)).toEqual([
      `GET ${SET}/drafts/101`,
      `POST ${SET}/media/upload`,
      "PUT /m1",
      `GET ${SET}/media/m1`,
      `GET ${SET}/media/m1`,
      `PATCH ${SET}/drafts/101`,
      `GET ${SET}/drafts/102`,
      `PATCH ${SET}/drafts/102`,
    ]);
    expectDraftsOnly(api.requests);
    expect(Object.keys(api.requests[5]?.body as object)).toEqual(["platforms", "draft_title"]);
    expect(result.ids).toEqual(first.ids);
  });

  it("creates a new draft when the old one is gone", async () => {
    const api = server((route) => (route === `GET ${SET}/drafts/9` ? 404 : undefined));
    const result = await target.publish(
      context(api.fetch).ctx,
      { dir },
      settings({ linkedin: "9" }),
    );

    expect(calls(api.requests).slice(-3)).toEqual([
      `POST ${SET}/drafts`,
      `GET ${SET}/drafts/9`,
      `POST ${SET}/drafts`,
    ]);
    expectDraftsOnly(api.requests);
    expect(result.ids).toEqual({ x: "101", linkedin: "102" });
  });

  it("never edits a draft a person has scheduled or published", async () => {
    const api = server(undefined, { "101": "scheduled", "102": "published" });
    const { ctx, lines } = context(api.fetch);
    const result = await target.publish(ctx, { dir }, settings({ x: "101", linkedin: "102" }));

    expect(calls(api.requests)).toEqual([`GET ${SET}/drafts/101`, `GET ${SET}/drafts/102`]);
    expectDraftsOnly(api.requests);
    expect(result.ids).toEqual({ x: "101", linkedin: "102" });
    expect(result.links).toEqual([
      { label: "Typefully draft for x", url: "https://typefully.com/?d=101" },
      { label: "Typefully draft for linkedin", url: "https://typefully.com/?d=102" },
    ]);
    expect(lines.join("\n")).toContain("draft 101 for x is scheduled, left as it is");
  });

  it("rejects an api_url or ids that could leak the key or change the path", () => {
    const parse = (over: Record<string, unknown>) =>
      target.settings.safeParse({ social_set_id: "set-1", ...over }).success;
    expect(parse({})).toBe(true);
    expect(parse({ api_url: "http://api.typefully.com" })).toBe(false);
    expect(parse({ api_url: "https://user:pw@api.typefully.com" })).toBe(false);
    expect(parse({ api_url: "https://api.typefully.com?x=1" })).toBe(false);
    expect(parse({ social_set_id: ".." })).toBe(false);
    expect(parse({ social_set_id: "a/b" })).toBe(false);
    expect(parse({ existing: { x: ".." } })).toBe(false);
  });

  it("refuses an upload URL that is not https", async () => {
    const api = recorder((request) => {
      if (request.path.endsWith("/media/upload")) {
        return { media_id: "m1", upload_url: "http://uploads.pebble.example.com/m1" };
      }
      throw new Error(`Unexpected request: ${request.method} ${request.path}`);
    });
    await expect(target.publish(context(api.fetch).ctx, { dir }, settings())).rejects.toThrow();
    expect(calls(api.requests)).toEqual([`POST ${SET}/media/upload`]);
  });

  it("says a paid plan is needed on 402", async () => {
    const api = server((route) => (route === `POST ${SET}/drafts` ? 402 : undefined));
    const error = await target
      .publish(context(api.fetch).ctx, { dir }, settings())
      .catch((e: Error) => e);
    expect(String(error)).toContain("Typefully needs a paid plan");
    expect(String(error)).not.toContain(KEY);
  });

  it("stops when an image fails to process", async () => {
    const api = recorder((request) => {
      if (request.path.endsWith("/media/upload")) return { media_id: "m1", upload_url: UPLOAD_URL };
      if (request.method === "PUT") return {};
      return { status: "failed" };
    });
    await expect(target.publish(context(api.fetch).ctx, { dir }, settings())).rejects.toThrow(
      "could not process card.png",
    );
    expect(calls(api.requests)).not.toContain(`POST ${SET}/drafts`);
  });

  it("names the env var when the key is missing", async () => {
    const api = server();
    await expect(target.publish(context(api.fetch, {}).ctx, { dir }, settings())).rejects.toThrow(
      "TYPEFULLY_API_KEY",
    );
    expect(api.requests).toEqual([]);
  });

  it("plans without calling the service", async () => {
    const api = server();
    const plan = await target.plan(context(api.fetch).ctx, { dir }, settings({ x: "101" }));
    expect(plan.actions).toEqual(["Update draft 101 for x", "Create draft for linkedin"]);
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
  method === "POST" && url.pathname === `${SET}/drafts`;

describe("typefully target, failing part-way", () => {
  it("reports the drafts made before the failure, so a re-run creates only what is missing", async () => {
    const api = server();
    const { ctx } = context(refusing(api.fetch, isCreate, 2));
    const error = await target.publish(ctx, { dir }, settings()).catch((thrown) => thrown);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("Typefully POST /drafts failed: 500");
    expect(partlyPublished(error)).toEqual({
      links: [{ label: "Typefully draft for x", url: "https://typefully.com/?d=101" }],
      ids: { x: "101" },
    });

    const again = server();
    const result = await target.publish(context(again.fetch).ctx, { dir }, settings({ x: "101" }));
    const drafts = calls(again.requests).filter((call) => call.includes("/drafts"));
    expect(drafts).toEqual([
      `GET ${SET}/drafts/101`,
      `PATCH ${SET}/drafts/101`,
      `POST ${SET}/drafts`,
    ]);
    expectDraftsOnly(again.requests);
    expect(Object.keys(result.ids)).toEqual(["x", "linkedin"]);
    expect(result.ids.x).toBe("101");
  });

  it("fails plainly when nothing was made yet", async () => {
    const { ctx } = context(refusing(server().fetch, isCreate, 1));
    const error = await target.publish(ctx, { dir }, settings()).catch((thrown) => thrown);
    expect((error as Error).message).toBe("Typefully POST /drafts failed: 500");
    expect(partlyPublished(error)).toBeUndefined();
  });
});

describe("typefully review link", () => {
  const created = JSON.parse(
    readFileSync(new URL("./__fixtures__/draft-created.json", import.meta.url), "utf8"),
  ) as Record<string, unknown>;
  const answering = (draft: Record<string, unknown>) =>
    recorder((request) => {
      const route = `${request.method} ${request.path}`;
      if (route === `POST ${SET}/drafts`) return draft;
      throw new Error(`Unexpected request: ${route}`);
    });
  const one = () =>
    target.settings.parse({ social_set_id: "set-1", channels: { linkedin: "linkedin" } });

  it("lists the draft's share_url beside its own link", async () => {
    const api = answering(created);
    const result = await target.publish(context(api.fetch).ctx, { dir }, one());
    expect(result.ids).toEqual({ linkedin: "301" });
    expect(result.links).toEqual([
      { label: "Typefully draft for linkedin", url: "https://typefully.com/?d=301" },
      {
        label: "Typefully public review link for linkedin",
        url: "https://typefully.com/t/pebble-1-4-0-x",
      },
    ]);
    expectDraftsOnly(api.requests);
  });

  for (const share_url of [null, "", "javascript:alert(1)", "http://typefully.com/t/a", "nope"]) {
    it(`leaves out a share_url of ${JSON.stringify(share_url)}`, async () => {
      const api = answering({ ...created, share_url });
      const result = await target.publish(context(api.fetch).ctx, { dir }, one());
      expect(result.links).toEqual([
        { label: "Typefully draft for linkedin", url: "https://typefully.com/?d=301" },
      ]);
    });
  }
});

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));
const THREAD = [
  TEXT.x,
  "Streak freezes: Keep a streak through a sick day.",
  "Everything in Pebble 1.4.0: https://pebble.example.com",
];

describe("typefully alt text, threads and share links", () => {
  beforeEach(async () => {
    await writeFile(join(dir, "social/x.thread.md"), `${THREAD.join("\n\n---\n\n")}\n`);
    await writeFile(join(dir, "social/linkedin.thread.md"), "One.\n\n---\n\nTwo.\n");
    await writeFile(
      join(dir, "images/card.json"),
      JSON.stringify({
        template: "feature-card",
        fields: { title: "Streak freezes" },
        alt: "Pebble 1.4.0: Streak freezes.\u0007 Keep a streak through a sick day.",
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

  it("sends the image's alt text, cleaned, and the thread as one draft", async () => {
    const api = server();
    const result = await target.publish(context(api.fetch).ctx, { dir }, settings());
    expect(api.requests[0]?.body).toEqual(fixture("media-upload-request"));
    const { share: _share, ...thread } = fixture("draft-thread-request") as Record<string, unknown>;
    expect(api.requests[4]?.body).toEqual(thread);
    expect(calls(api.requests).filter((call) => call === `POST ${SET}/drafts`)).toHaveLength(2);
    // LinkedIn is not documented as taking a thread: its single post goes, and it says so.
    expect(api.requests[5]?.body).toEqual({
      platforms: { linkedin: { enabled: true, posts: [{ text: TEXT.linkedin, media_ids: [] }] } },
      draft_title: "Pebble 1.4.0",
    });
    expect(result.notes).toEqual([
      "Typefully takes no thread for linkedin: the single post for linkedin was sent.",
    ]);
    expectDraftsOnly(api.requests);
  });

  it("leads the thread with the single post as it is, when only the single post was edited", async () => {
    await writeFile(join(dir, "social/x.md"), "Pebble 1.4.0: edited by hand.\n");
    const api = server();
    await target.publish(context(api.fetch).ctx, { dir }, settings());
    const body = api.requests[4]?.body as { platforms: { x: { posts: { text: string }[] } } };
    expect(body.platforms.x.posts.map((post) => post.text)).toEqual([
      "Pebble 1.4.0: edited by hand.",
      THREAD[1],
      THREAD[2],
    ]);
    expectDraftsOnly(api.requests);
  });

  it("says a single post was sent only once its draft was made", async () => {
    let drafts = 0;
    const api = server((route) =>
      route === `POST ${SET}/drafts` && drafts++ === 1 ? 500 : undefined,
    );
    const error = await target
      .publish(context(api.fetch).ctx, { dir }, settings())
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PartlyPublishedError);
    expect((error as PartlyPublishedError).made.notes).toBeUndefined();
  });

  it("cuts a long alt text to Typefully's limit, and sends none when the sidecar has none", async () => {
    await writeFile(
      join(dir, "images/card.json"),
      JSON.stringify({ template: "t", fields: {}, alt: "word ".repeat(400) }),
    );
    let api = server();
    await target.publish(context(api.fetch).ctx, { dir }, settings());
    const alt = (api.requests[0]?.body as { alt_text?: string } | undefined)?.alt_text ?? "";
    expect([...new Intl.Segmenter().segment(alt)].length).toBeLessThanOrEqual(1000);
    await writeFile(
      join(dir, "images/card.json"),
      JSON.stringify({ template: "t", fields: {}, alt: "" }),
    );
    api = server();
    await target.publish(context(api.fetch).ctx, { dir }, settings());
    expect(api.requests[0]?.body).toEqual({ file_name: "card.png" });
  });

  it.each([
    [false, undefined],
    [true, true],
  ])("asks for a public share link only when share_link is %s", async (on, share) => {
    const api = server();
    await target.publish(
      context(api.fetch).ctx,
      { dir },
      target.settings.parse({ social_set_id: "set-1", channels: { x: "x" }, share_link: on }),
    );
    const draft = api.requests.find(
      (request) => request.method === "POST" && request.path === `${SET}/drafts`,
    );
    expect((draft?.body as { share?: boolean } | undefined)?.share).toBe(share);
    if (on) expect(draft?.body).toEqual(fixture("draft-thread-request"));
    // Nothing that publishes or schedules, whatever the setting.
    for (const key of keysOf(draft?.body))
      expect(["publish_at", "plan_at", "schedule"]).not.toContain(key);
  });
});
