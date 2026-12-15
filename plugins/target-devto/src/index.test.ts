// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundle } from "@justshipped/core";
import type { Ctx, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ACCEPT, createDevtoTarget, PER_PAGE } from "./index";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));

const ORIGIN = "https://dev.to";
const ARTICLE_ID = "2150001";
const POST =
  "---\ntitle: Pebble\npublished: true\n---\n# Pebble 1.2.0: streak reminders\n\nNever lose a streak by accident.\n";
const BODY = "Never lose a streak by accident.\n";
const DRAFT_URL = `${ORIGIN}/pebble/pebble-120-streak-reminders-4k2p-temp-slug-8812345/edit`;
const target = createDevtoTarget();
const settings = (extra: Record<string, unknown> = {}) => target.settings.parse(extra);

/** A throwaway key made for each run: no real key is ever needed. */
const KEY = `test-${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;

interface Sent {
  method: string;
  url: URL;
  headers: Headers;
  redirect: RequestInit["redirect"];
  body: unknown;
}

type Answer = unknown | { status: number; body: unknown };

/** A fetch that records each request and answers from a route table keyed `METHOD /path`. */
function recorder(routes: Record<string, Answer>) {
  const requests: Sent[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const raw = init?.body;
    requests.push({
      method: init?.method ?? "GET",
      url,
      headers: new Headers(init?.headers),
      redirect: init?.redirect,
      body: typeof raw === "string" ? JSON.parse(raw) : undefined,
    });
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    if (!Object.hasOwn(routes, key)) throw new Error(`unexpected request ${key}`);
    const answer = routes[key];
    if (typeof answer === "object" && answer !== null && "status" in answer) {
      const { status, body } = answer as { status: number; body: unknown };
      return Response.json(body, { status });
    }
    return Response.json(answer);
  }) as typeof globalThis.fetch;
  return { requests, fetch };
}

let dir: string;

function context(fetch: typeof globalThis.fetch, env: Record<string, string | undefined> = {}) {
  const lines: string[] = [];
  const log = (message: string) => void lines.push(message);
  const vars: Record<string, string | undefined> = { DEVTO_API_KEY: KEY, ...env };
  const ctx: Ctx = {
    cwd: dir,
    fetch,
    env: (name) => vars[name],
    signal: new AbortController().signal,
    logger: { debug: log, info: log, warn: log, error: log },
  };
  return { ctx, lines };
}

async function bundle(post: string | null = POST, images?: string[]): Promise<void> {
  const release: ReleaseBundle = {
    schemaVersion: 1,
    app: "Pebble",
    version: "1.2.0",
    prerelease: false,
    languages: ["en"],
    range: { from: "v1.1.0", to: "v1.2.0" },
    generatedAt: "2026-12-01T12:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [],
    genericLine: null,
    securityLine: null,
    outputs: {
      changelog: { path: "changelog.md" },
      ...(post === null
        ? {}
        : { post: { path: "post.md", ...(images === undefined ? {} : { images }) } }),
      social: [],
      images: [],
    },
    fileHashes: {},
    overrides: [],
  };
  const files: Record<string, string> = { "changelog.md": "## New\n\n- Streak reminders\n" };
  if (post !== null) files["post.md"] = post;
  await writeBundle(dir, release, files);
}

const CREATE = "POST /api/articles";
const LIST = "GET /api/articles/me/all";
const UPDATE = `PUT /api/articles/${ARTICLE_ID}`;
const calls = (requests: Sent[]) => requests.map((r) => `${r.method} ${r.url.pathname}`);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-devto-"));
  await bundle();
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function checkHeaders(sent: Sent): void {
  expect(sent.url.origin).toBe(ORIGIN);
  expect(sent.redirect).toBe("error");
  expect(sent.headers.get("api-key")).toBe(KEY);
  expect(sent.headers.get("accept")).toBe(ACCEPT);
}

describe("devto target", () => {
  it("creates an unpublished article from post.md, with no front matter and the title from its heading", async () => {
    const { requests, fetch } = recorder({ [CREATE]: fixture("article-created") });
    const { ctx } = context(fetch);
    const result = await target.publish(
      ctx,
      { dir },
      settings({
        tags: ["release", "changelog"],
        canonical_url: "https://pebble.example.com/blog/1-2-0",
        main_image: "https://pebble.example.com/images/streak-card.png",
      }),
    );
    expect(calls(requests)).toEqual([CREATE]);
    const [sent] = requests as [Sent];
    checkHeaders(sent);
    expect(sent.url.search).toBe("");
    expect(sent.headers.get("content-type")).toBe("application/json");
    expect(sent.body).toEqual({
      article: {
        title: "Pebble 1.2.0: streak reminders",
        body_markdown: BODY,
        published: false,
        tags: "release, changelog",
        canonical_url: "https://pebble.example.com/blog/1-2-0",
        main_image: "https://pebble.example.com/images/streak-card.png",
      },
    });
    expect(result).toEqual({
      ids: { article: ARTICLE_ID },
      links: [{ label: "dev.to draft", url: DRAFT_URL }],
    });
  });

  it("sends no tags, canonical address or cover image unless set", async () => {
    const { requests, fetch } = recorder({ [CREATE]: fixture("article-created") });
    await target.publish(context(fetch).ctx, { dir }, settings());
    expect((requests[0] as Sent).body).toEqual({
      article: { title: "Pebble 1.2.0: streak reminders", body_markdown: BODY, published: false },
    });
  });

  it("updates its own draft on a re-run, after finding it unpublished", async () => {
    const { requests, fetch } = recorder({
      [LIST]: fixture("me-all-draft"),
      [UPDATE]: fixture("article-updated"),
    });
    const { ctx, lines } = context(fetch);
    const result = await target.publish(
      ctx,
      { dir },
      settings({ existing: { article: ARTICLE_ID } }),
    );
    expect(calls(requests)).toEqual([LIST, UPDATE]);
    const [list, put] = requests as [Sent, Sent];
    expect(list.url.search).toBe(`?page=1&per_page=${PER_PAGE}`);
    for (const sent of requests) checkHeaders(sent);
    expect(put.body).toEqual({
      article: { title: "Pebble 1.2.0: streak reminders", body_markdown: BODY, published: false },
    });
    expect(result.ids).toEqual({ article: ARTICLE_ID });
    expect(lines.join("\n")).toContain(`updated draft article ${ARTICLE_ID}`);
  });

  it.each(["me-all-published", "me-all-scheduled"])(
    "leaves an article that is published (%s) as it is, and warns",
    async (name) => {
      const list =
        name === "me-all-scheduled"
          ? (fixture("me-all-draft") as Record<string, unknown>[]).map((entry, index) =>
              index === 0 ? { ...entry, published_at: "2026-12-09T09:00:00Z" } : entry,
            )
          : fixture(name);
      const { requests, fetch } = recorder({ [LIST]: list });
      const { ctx, lines } = context(fetch);
      const result = await target.publish(
        ctx,
        { dir },
        settings({ existing: { article: ARTICLE_ID } }),
      );
      expect(calls(requests)).toEqual([LIST]);
      expect(lines.join("\n")).toContain(`article ${ARTICLE_ID} is published, so it was left`);
      expect(result.ids).toEqual({ article: ARTICLE_ID });
    },
  );

  it("makes a new draft when the earlier one is gone", async () => {
    const { requests, fetch } = recorder({
      [LIST]: fixture("me-all-gone"),
      [CREATE]: fixture("article-created"),
    });
    const { ctx, lines } = context(fetch);
    await target.publish(ctx, { dir }, settings({ existing: { article: ARTICLE_ID } }));
    expect(calls(requests)).toEqual([LIST, CREATE]);
    expect(lines.join("\n")).toContain("is gone");
  });

  it("reads further pages of the account's articles while each page is full", async () => {
    const filler = Array.from({ length: PER_PAGE }, (_, index) => ({
      id: 1_000_000 + index,
      published: true,
      published_at: "2026-01-01T00:00:00Z",
    }));
    const pages = [filler, fixture("me-all-draft")];
    const requests: URL[] = [];
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      requests.push(url);
      if (init?.method === "PUT") return Response.json(fixture("article-updated"));
      return Response.json(pages[Number(url.searchParams.get("page")) - 1]);
    }) as typeof globalThis.fetch;
    await target.publish(
      context(fetch).ctx,
      { dir },
      settings({ existing: { article: ARTICLE_ID } }),
    );
    expect(requests.map((url) => `${url.pathname}${url.search}`)).toEqual([
      `/api/articles/me/all?page=1&per_page=${PER_PAGE}`,
      `/api/articles/me/all?page=2&per_page=${PER_PAGE}`,
      `/api/articles/${ARTICLE_ID}`,
    ]);
  });

  it("fails when dev.to answers with an article that is published", async () => {
    const published = { ...(fixture("article-created") as object), published: true };
    const { fetch } = recorder({ [CREATE]: published });
    await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
      /as published, not as a draft/,
    );
  });

  it("names the method, path and status on an error, never the key or body", async () => {
    const { fetch } = recorder({ [CREATE]: { status: 401, body: fixture("error-unauthorized") } });
    const error = (await target
      .publish(context(fetch).ctx, { dir }, settings())
      .catch((e) => e)) as Error;
    expect(error.message).toBe("dev.to POST /api/articles answered 401: check the API key");
    expect(error.message).not.toContain(KEY);
    expect(error.message).not.toContain("unauthorized");
  });

  it("says a request could not be sent without saying why", async () => {
    const fetch = (async () => {
      throw new Error(`redirect to https://elsewhere.example.com?key=${KEY}`);
    }) as unknown as typeof globalThis.fetch;
    const error = (await target
      .publish(context(fetch).ctx, { dir }, settings())
      .catch((e) => e)) as Error;
    expect(error.message).toBe("dev.to POST /api/articles could not be sent");
  });

  it("needs the key, and sends nothing without it", async () => {
    const { requests, fetch } = recorder({});
    await expect(
      target.publish(context(fetch, { DEVTO_API_KEY: undefined }).ctx, { dir }, settings()),
    ).rejects.toThrow("dev.to: set the DEVTO_API_KEY environment variable");
    expect(requests).toEqual([]);
  });

  it("refuses a bundle with no blog post, or an empty one", async () => {
    await bundle(null);
    const { fetch } = recorder({});
    await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
      /no blog post/,
    );
    await bundle("---\npublished: true\n---\n# Pebble 1.2.0\n");
    await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
      /is empty/,
    );
  });

  it("falls back to the app and version for a post with no heading", async () => {
    await bundle("Never lose a streak.\n");
    const { requests, fetch } = recorder({ [CREATE]: fixture("article-created") });
    await target.publish(context(fetch).ctx, { dir }, settings());
    expect((requests[0] as Sent).body).toMatchObject({
      article: { title: "Pebble 1.2.0", body_markdown: "Never lose a streak.\n" },
    });
  });

  it("links to the dashboard when dev.to gives no address of its own", async () => {
    const elsewhere = {
      ...(fixture("article-created") as object),
      url: "https://elsewhere.example.com/x",
    };
    const { fetch } = recorder({ [CREATE]: elsewhere });
    const result = await target.publish(context(fetch).ctx, { dir }, settings());
    expect(result.links).toEqual([{ label: "dev.to draft", url: `${ORIGIN}/dashboard` }]);
  });

  it("plans without sending anything", async () => {
    const { requests, fetch } = recorder({});
    const plan = await target.plan(context(fetch).ctx, { dir }, settings());
    expect(plan.actions).toEqual([
      'create an unpublished dev.to article "Pebble 1.2.0: streak reminders"',
    ]);
    const update = await target.plan(
      context(fetch, { DEVTO_API_KEY: undefined }).ctx,
      { dir },
      settings({ existing: { article: ARTICLE_ID } }),
    );
    expect(update.actions).toEqual([
      `update unpublished dev.to article ${ARTICLE_ID} ("Pebble 1.2.0: streak reminders"), unless it is published`,
      "set the DEVTO_API_KEY environment variable before publishing",
    ]);
    expect(requests).toEqual([]);
  });

  it("checks its settings", () => {
    expect(target.settings.safeParse({}).success).toBe(true);
    for (const bad of [
      { tags: ["a", "b", "c", "d", "e"] },
      { tags: ["release notes"] },
      { tags: ["c++"] },
      { canonical_url: "http://pebble.example.com/blog" },
      { canonical_url: "https://user:pass@pebble.example.com/blog" },
      { main_image: "javascript:alert(1)" },
      { existing: { article: "../../users/me" } },
      { existing: { article: "0" } },
      { api_key_env: "lower case" },
    ]) {
      expect(target.settings.safeParse(bad).success).toBe(false);
    }
  });
});

describe("the cover image's public address", () => {
  const SHARE = "images/post-share.png";
  const fromRelease = {
    from: "release" as const,
    urls: {
      [SHARE]: "https://github.com/example/pebble/releases/download/v1.2.0/images-post-share.png",
    },
  };
  const fromSite = {
    from: "site" as const,
    pending: true,
    urls: { [SHARE]: "https://pebble.example.com/releases/1.2.0/images/post-share.png" },
  };
  const send = async (handle: object, extra: Record<string, unknown> = {}) => {
    await bundle(POST, [SHARE]);
    const { requests, fetch } = recorder({ [CREATE]: fixture("article-created") });
    const { ctx, lines } = context(fetch);
    await target.publish(ctx, { dir, ...handle }, settings(extra));
    const body = requests[0]?.body as { article: Record<string, unknown> } | undefined;
    return { cover: body?.article.main_image, lines, requests };
  };

  it("none: no cover image and nothing said, as before", async () => {
    const { cover, lines } = await send({});
    expect(cover).toBeUndefined();
    expect(lines.some((line) => line.includes("cover image"))).toBe(false);
  });

  it("release and site: the blog post's share image is the cover", async () => {
    for (const images of [fromRelease, fromSite]) {
      const { cover, requests } = await send({ images });
      expect(cover).toBe(images.urls[SHARE]);
      expect(calls(requests)).toEqual([CREATE]);
    }
  });

  it("an explicit main_image wins", async () => {
    const { cover } = await send(
      { images: fromRelease },
      { main_image: "https://cdn.pebble.example.com/cover.png" },
    );
    expect(cover).toBe("https://cdn.pebble.example.com/cover.png");
  });

  it("no address: no cover image, and the reason is said", async () => {
    const why = "The Release is still a draft, and a draft's assets have no public address.";
    const { cover, lines } = await send({ images: { from: "release", urls: {}, missing: why } });
    expect(cover).toBeUndefined();
    expect(lines).toContain(`devto: the draft gets no cover image. ${why}`);
  });

  it("a plan says when the cover waits for the site", async () => {
    await bundle(POST, [SHARE]);
    const { ctx } = context(recorder({}).fetch);
    const plan = await target.plan(ctx, { dir, images: fromSite }, settings());
    expect(plan.actions).toContain(
      "the cover image is linked from the changelog site and loads once the site is built and deployed with this release",
    );
  });
});
