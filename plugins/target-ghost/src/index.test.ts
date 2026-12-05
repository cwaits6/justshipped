// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundle } from "@justshipped/core";
import type { Ctx, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ACCEPT_VERSION, createGhostTarget } from "./index";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));

const SITE = "https://pebble.example.com";
const POST_ID = "6745f0c2a1b2c3d4e5f60718";
const POST =
  "# Pebble 1.2.0: streak reminders\n\nNever lose a streak by accident.\n\n<script>alert(1)</script>\n";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const NOW = 1_800_000_000;
const target = createGhostTarget({ now: () => NOW });
const settings = (extra: Record<string, unknown> = {}) =>
  target.settings.parse({ url: SITE, ...extra });

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
/** A throwaway key made for each run: no real key is ever needed. */
const KEY_ID = hex(crypto.getRandomValues(new Uint8Array(12)));
const SECRET = crypto.getRandomValues(new Uint8Array(32));
const KEY = `${KEY_ID}:${hex(SECRET)}`;

interface Sent {
  method: string;
  url: URL;
  headers: Headers;
  redirect: RequestInit["redirect"];
  body: unknown;
  form?: FormData;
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
      ...(raw instanceof FormData ? { form: raw } : {}),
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
  const vars: Record<string, string | undefined> = { GHOST_ADMIN_API_KEY: KEY, ...env };
  const ctx: Ctx = {
    cwd: dir,
    fetch,
    env: (name) => vars[name],
    signal: new AbortController().signal,
    logger: { debug: log, info: log, warn: log, error: log },
  };
  return { ctx, lines };
}

async function bundle(post: string | null = POST, image = true): Promise<void> {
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
        : {
            post: {
              path: "post.md",
              ...(image ? { images: ["images/streak-card-blog.png"] } : {}),
            },
          }),
      social: [],
      images: image ? [{ path: "images/streak-card-blog.png", kind: "template" }] : [],
    },
    fileHashes: {},
    overrides: [],
  };
  const files: Record<string, string | Uint8Array<ArrayBuffer>> = {
    "changelog.md": "## New\n\n- Streak reminders\n",
  };
  if (post !== null) files["post.md"] = post;
  if (image) files["images/streak-card-blog.png"] = PNG;
  await writeBundle(dir, release, files);
}

const ADMIN = "/ghost/api/admin";
const CREATE = `POST ${ADMIN}/posts/`;
const READ = `GET ${ADMIN}/posts/${POST_ID}/`;
const UPDATE = `PUT ${ADMIN}/posts/${POST_ID}/`;
const UPLOAD = `POST ${ADMIN}/images/upload/`;
const calls = (requests: Sent[]) => requests.map((r) => `${r.method} ${r.url.pathname}`);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-ghost-"));
  await bundle();
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Checks the token a request carried: HS256 with the key's secret, for `/admin/`. */
async function checkToken(sent: Sent): Promise<void> {
  const auth = sent.headers.get("authorization") ?? "";
  expect(auth.startsWith("Ghost ")).toBe(true);
  const [header, payload, signature] = auth.slice(6).split(".") as [string, string, string];
  const decode = (part: string) => atob(part.replace(/-/g, "+").replace(/_/g, "/"));
  expect(JSON.parse(decode(header))).toEqual({ alg: "HS256", typ: "JWT", kid: KEY_ID });
  expect(JSON.parse(decode(payload))).toEqual({ iat: NOW, exp: NOW + 300, aud: "/admin/" });
  const key = await crypto.subtle.importKey(
    "raw",
    SECRET,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const bytes = Uint8Array.from(decode(signature), (c) => c.charCodeAt(0));
  expect(
    await crypto.subtle.verify(
      "HMAC",
      key,
      bytes,
      new TextEncoder().encode(`${header}.${payload}`),
    ),
  ).toBe(true);
}

describe("ghost target", () => {
  it("creates a draft post from post.md, with HTML and the title from its heading", async () => {
    const { requests, fetch } = recorder({ [CREATE]: fixture("post-created") });
    const { ctx } = context(fetch);
    const result = await target.publish(ctx, { dir }, settings({ tags: ["Release notes"] }));
    expect(calls(requests)).toEqual([CREATE]);
    const [sent] = requests as [Sent];
    expect(sent.url.origin).toBe(SITE);
    expect(sent.url.search).toBe("?source=html");
    expect(sent.redirect).toBe("error");
    expect(sent.headers.get("accept-version")).toBe(ACCEPT_VERSION);
    await checkToken(sent);
    expect(sent.body).toEqual({
      posts: [
        {
          title: "Pebble 1.2.0: streak reminders",
          html: "<p>Never lose a streak by accident.</p>",
          status: "draft",
          tags: ["Release notes"],
        },
      ],
    });
    expect(result).toEqual({
      ids: { post: POST_ID },
      links: [{ label: "Ghost draft", url: `${SITE}/ghost/#/editor/post/${POST_ID}` }],
    });
  });

  it("updates its own draft on a re-run, with the updated_at it read", async () => {
    const { requests, fetch } = recorder({
      [READ]: fixture("post-draft"),
      [UPDATE]: fixture("post-updated"),
    });
    const { ctx } = context(fetch);
    const result = await target.publish(ctx, { dir }, settings({ existing: { post: POST_ID } }));
    expect(calls(requests)).toEqual([READ, UPDATE]);
    const put = requests[1] as Sent;
    expect(put.url.search).toBe("?source=html");
    expect(put.body).toEqual({
      posts: [
        {
          title: "Pebble 1.2.0: streak reminders",
          html: "<p>Never lose a streak by accident.</p>",
          status: "draft",
          updated_at: "2026-12-05T11:30:00.000Z",
        },
      ],
    });
    for (const sent of requests) await checkToken(sent);
    expect(result.ids).toEqual({ post: POST_ID });
  });

  it.each(["post-published", "post-scheduled"])(
    "leaves a post that is no longer a draft (%s) as it is, and warns",
    async (name) => {
      const { requests, fetch } = recorder({ [READ]: fixture(name) });
      const { ctx, lines } = context(fetch);
      const result = await target.publish(
        ctx,
        { dir },
        settings({ existing: { post: POST_ID }, upload_image: true }),
      );
      expect(calls(requests)).toEqual([READ]);
      expect(lines.join("\n")).toMatch(
        new RegExp(`post ${POST_ID} is (published|scheduled), no longer a draft`),
      );
      expect(result.ids).toEqual({ post: POST_ID });
    },
  );

  it("makes a new draft when the earlier one is gone", async () => {
    const { requests, fetch } = recorder({
      [READ]: { status: 404, body: { errors: [{ message: "Post not found." }] } },
      [CREATE]: fixture("post-created"),
    });
    const { ctx, lines } = context(fetch);
    await target.publish(ctx, { dir }, settings({ existing: { post: POST_ID } }));
    expect(calls(requests)).toEqual([READ, CREATE]);
    expect(lines.join("\n")).toContain("is gone");
  });

  it("uploads the share image and sets it as the feature image when asked", async () => {
    const { requests, fetch } = recorder({
      [UPLOAD]: fixture("image-uploaded"),
      [CREATE]: fixture("post-created"),
    });
    const { ctx } = context(fetch);
    await target.publish(ctx, { dir }, settings({ upload_image: true }));
    expect(calls(requests)).toEqual([UPLOAD, CREATE]);
    const upload = requests[0] as Sent;
    await checkToken(upload);
    const file = upload.form?.get("file") as File;
    expect(file.name).toBe("streak-card-blog.png");
    expect(file.type).toBe("image/png");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PNG);
    expect(upload.form?.get("purpose")).toBe("image");
    expect(upload.form?.get("ref")).toBe("streak-card-blog.png");
    expect((requests[1] as Sent).body).toMatchObject({
      posts: [
        {
          status: "draft",
          feature_image: "https://pebble.example.com/content/images/2026/12/streak-card-blog.png",
        },
      ],
    });
  });

  it("uploads no image unless asked, and warns when there is none to upload", async () => {
    const { requests, fetch } = recorder({ [CREATE]: fixture("post-created") });
    await target.publish(context(fetch).ctx, { dir }, settings());
    expect(calls(requests)).toEqual([CREATE]);

    await bundle(POST, false);
    const again = recorder({ [CREATE]: fixture("post-created") });
    const { ctx, lines } = context(again.fetch);
    await target.publish(ctx, { dir }, settings({ upload_image: true }));
    expect(calls(again.requests)).toEqual([CREATE]);
    expect(lines.join("\n")).toContain("no share image");
  });

  it("fails when Ghost answers with a post that is not a draft", async () => {
    const { fetch } = recorder({ [CREATE]: fixture("post-published") });
    await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
      /as published, not as a draft/,
    );
  });

  it("names the method, path and status on an error, never the key, token or body", async () => {
    const { requests, fetch } = recorder({
      [CREATE]: { status: 401, body: fixture("error-unauthorized") },
    });
    const error = await target.publish(context(fetch).ctx, { dir }, settings()).catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toBe(`Ghost POST ${ADMIN}/posts/ answered 401: check the Admin API key`);
    const token = (requests[0] as Sent).headers.get("authorization")?.slice(6) ?? "";
    for (const secret of [KEY, KEY_ID, hex(SECRET), token, "Authorization failed"]) {
      expect(message).not.toContain(secret);
    }
  });

  it("explains a collision when the draft changed since it was read", async () => {
    const { fetch } = recorder({
      [READ]: fixture("post-draft"),
      [UPDATE]: { status: 409, body: fixture("error-collision") },
    });
    await expect(
      target.publish(context(fetch).ctx, { dir }, settings({ existing: { post: POST_ID } })),
    ).rejects.toThrow(`Ghost PUT ${ADMIN}/posts/${POST_ID}/ answered 409: the post changed`);
  });

  it("says a request could not be sent without saying why", async () => {
    const fetch = (async () => {
      throw new Error(`redirect to https://elsewhere.example.com?key=${KEY}`);
    }) as unknown as typeof globalThis.fetch;
    const error = (await target
      .publish(context(fetch).ctx, { dir }, settings())
      .catch((e) => e)) as Error;
    expect(error.message).toBe(`Ghost POST ${ADMIN}/posts/ could not be sent`);
  });

  it("needs the key, and refuses a malformed one without echoing it", async () => {
    const { requests, fetch } = recorder({});
    await expect(
      target.publish(context(fetch, { GHOST_ADMIN_API_KEY: undefined }).ctx, { dir }, settings()),
    ).rejects.toThrow("Ghost: set the GHOST_ADMIN_API_KEY environment variable");
    const bad = `${KEY_ID}-${hex(SECRET)}`;
    const error = (await target
      .publish(context(fetch, { GHOST_ADMIN_API_KEY: bad }).ctx, { dir }, settings())
      .catch((e) => e)) as Error;
    expect(error.message).toMatch(/^Ghost: GHOST_ADMIN_API_KEY could not be read/);
    expect(error.message).not.toContain(hex(SECRET));
    expect(requests).toEqual([]);
  });

  it("refuses a bundle with no blog post", async () => {
    await bundle(null, false);
    const { fetch } = recorder({});
    await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
      /no blog post/,
    );
  });

  it("falls back to the app and version for a post with no heading", async () => {
    await bundle("Never lose a streak.\n", false);
    const { requests, fetch } = recorder({ [CREATE]: fixture("post-created") });
    await target.publish(context(fetch).ctx, { dir }, settings());
    expect((requests[0] as Sent).body).toMatchObject({ posts: [{ title: "Pebble 1.2.0" }] });
  });

  it("works under a subfolder, and plans without sending anything", async () => {
    const { requests, fetch } = recorder({
      [`POST /blog${ADMIN}/posts/`]: fixture("post-created"),
    });
    const sub = settings({ url: `${SITE}/blog/`, upload_image: true });
    const plan = await target.plan(context(fetch).ctx, { dir }, sub);
    expect(plan.actions).toEqual([
      'create a draft post "Pebble 1.2.0: streak reminders"',
      "upload streak-card-blog.png as the feature image",
    ]);
    const update = await target.plan(
      context(fetch, { GHOST_ADMIN_API_KEY: undefined }).ctx,
      { dir },
      settings({ existing: { post: POST_ID } }),
    );
    expect(update.actions).toEqual([
      `update draft post ${POST_ID} ("Pebble 1.2.0: streak reminders"), unless it is no longer a draft`,
      "set the GHOST_ADMIN_API_KEY environment variable before publishing",
    ]);
    expect(requests).toEqual([]);
    const result = await target.publish(
      context(fetch).ctx,
      { dir },
      settings({ url: `${SITE}/blog` }),
    );
    expect(calls(requests)).toEqual([`POST /blog${ADMIN}/posts/`]);
    expect(result.links[0]?.url).toBe(`${SITE}/blog/ghost/#/editor/post/${POST_ID}`);
  });

  it("takes only an https site address, or http on this machine", () => {
    for (const url of [SITE, `${SITE}/blog`, "http://localhost:2368", "http://127.0.0.1:2368/"]) {
      expect(target.settings.safeParse({ url }).success).toBe(true);
    }
    for (const url of [
      "http://pebble.example.com",
      "ftp://pebble.example.com",
      "https://user:pass@pebble.example.com",
      `${SITE}?x=1`,
      `${SITE}#x`,
      `${SITE}/ghost`,
      `${SITE}/ghost/`,
      "pebble.example.com",
    ]) {
      expect(target.settings.safeParse({ url }).success).toBe(false);
    }
    expect(
      target.settings.safeParse({ url: SITE, existing: { post: "../../settings" } }).success,
    ).toBe(false);
    expect(target.settings.safeParse({ url: SITE, admin_key_env: "lower case" }).success).toBe(
      false,
    );
  });
});
