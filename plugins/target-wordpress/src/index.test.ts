// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundle } from "@justshipped/core";
import type { Ctx, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { API_PATH, neutralizeShortcodes, plainTitle, wordpressTarget as target } from "./index";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));

const SITE = "https://pebble.example.com";
const POST_ID = "42";
const POST =
  "# Pebble 1.2.0: streak reminders\n\nNever lose a streak by accident.\n\n<script>alert(1)</script>\n";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const settings = (extra: Record<string, unknown> = {}) =>
  target.settings.parse({ url: SITE, ...extra });

/** A throwaway user and password made for each run: no real account is ever needed. */
const USER = "pebble-editor";
const PASSWORD = [...crypto.getRandomValues(new Uint8Array(6))]
  .map((byte) => `fake${byte.toString(16).padStart(2, "0")}`)
  .join(" ");
const BASIC = `Basic ${btoa(`${USER}:${PASSWORD}`)}`;

interface Sent {
  method: string;
  url: URL;
  headers: Headers;
  redirect: RequestInit["redirect"];
  body: unknown;
  form?: FormData;
}

/** An answer with an error status. Posts have a `status` field too, so this is marked apart. */
class Failure {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {}
}
const failure = (status: number, body: unknown) => new Failure(status, body);
/** Answers that a route gives in turn, one per request. */
class Sequence {
  constructor(readonly answers: unknown[]) {}
}
const inTurn = (...answers: unknown[]) => new Sequence(answers);

/** A fetch that records each request and answers from a route table keyed `METHOD /path`. */
function recorder(routes: Record<string, unknown>) {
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
    let answer = routes[key];
    if (answer instanceof Sequence) answer = answer.answers.shift();
    if (answer instanceof Failure) return Response.json(answer.body, { status: answer.status });
    return Response.json(answer);
  }) as typeof globalThis.fetch;
  return { requests, fetch };
}

let dir: string;

function context(fetch: typeof globalThis.fetch, env: Record<string, string | undefined> = {}) {
  const lines: string[] = [];
  const log = (message: string) => void lines.push(message);
  const vars: Record<string, string | undefined> = {
    WORDPRESS_USER: USER,
    WORDPRESS_APP_PASSWORD: PASSWORD,
    ...env,
  };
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

const CREATE = `POST ${API_PATH}/posts`;
const READ = `GET ${API_PATH}/posts/${POST_ID}`;
const UPDATE = `POST ${API_PATH}/posts/${POST_ID}`;
const UPLOAD = `POST ${API_PATH}/media`;
const calls = (requests: Sent[]) => requests.map((r) => `${r.method} ${r.url.pathname}`);
const EDITOR = `${SITE}/wp-admin/post.php?post=${POST_ID}&action=edit`;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-wordpress-"));
  await bundle();
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("wordpress target", () => {
  it("creates a draft post from post.md, with HTML and the title from its heading", async () => {
    const { requests, fetch } = recorder({ [CREATE]: fixture("post-created") });
    const { ctx } = context(fetch);
    const result = await target.publish(ctx, { dir }, settings({ tags: [5, 7], categories: [3] }));
    expect(calls(requests)).toEqual([CREATE]);
    const [sent] = requests as [Sent];
    expect(sent.url.origin).toBe(SITE);
    expect(sent.url.search).toBe("");
    expect(sent.redirect).toBe("error");
    expect(sent.headers.get("authorization")).toBe(BASIC);
    expect(sent.headers.get("content-type")).toBe("application/json");
    expect(sent.body).toEqual({
      title: "Pebble 1.2.0: streak reminders",
      content: "<p>Never lose a streak by accident.</p>",
      status: "draft",
      tags: [5, 7],
      categories: [3],
    });
    expect(result).toEqual({
      ids: { post: POST_ID },
      links: [{ label: "WordPress draft", url: EDITOR }],
    });
  });

  it("updates its own draft on a re-run, after reading it in the edit context", async () => {
    const { requests, fetch } = recorder({
      [READ]: fixture("post-draft"),
      [UPDATE]: fixture("post-updated"),
    });
    const { ctx, lines } = context(fetch);
    const result = await target.publish(ctx, { dir }, settings({ existing: { post: POST_ID } }));
    expect(calls(requests)).toEqual([READ, UPDATE]);
    expect((requests[0] as Sent).url.search).toBe("?context=edit");
    const update = requests[1] as Sent;
    expect(update.url.search).toBe("");
    expect(update.body).toEqual({
      title: "Pebble 1.2.0: streak reminders",
      content: "<p>Never lose a streak by accident.</p>",
      status: "draft",
    });
    for (const sent of requests) expect(sent.headers.get("authorization")).toBe(BASIC);
    expect(result.ids).toEqual({ post: POST_ID });
    expect(lines).toContain(`wordpress: updated draft post ${POST_ID}`);
  });

  it("sends shortcode-shaped text as character references, on create and update", async () => {
    await bundle(
      "# Pebble 1.2.0\n\nSee [gallery ids=5,6,7 link=file] and [audio src=x.mp3 loop=on].\n\nCode: `[caption]x[/caption]`\n",
      false,
    );
    const { requests, fetch } = recorder({
      [CREATE]: fixture("post-created"),
      [READ]: fixture("post-draft"),
      [UPDATE]: fixture("post-updated"),
    });
    const { ctx } = context(fetch);
    await target.publish(ctx, { dir }, settings());
    await target.publish(ctx, { dir }, settings({ existing: { post: POST_ID } }));
    const writes = requests.filter((sent) => sent.method === "POST");
    expect(writes).toHaveLength(2);
    for (const sent of writes) {
      const content = (sent.body as { content: string }).content;
      expect(content).not.toMatch(/[[\]]/);
      expect(content).toContain("&#91;gallery ids=5,6,7 link=file&#93;");
      expect(content).toContain("&#91;audio src=x.mp3 loop=on&#93;");
      expect(content).toContain("&#91;caption&#93;x&#91;/caption&#93;");
    }
  });

  it("takes a post id written as a number", async () => {
    const { requests, fetch } = recorder({
      [READ]: fixture("post-draft"),
      [UPDATE]: fixture("post-updated"),
    });
    await target.publish(context(fetch).ctx, { dir }, settings({ existing: { post: 42 } }));
    expect(calls(requests)).toEqual([READ, UPDATE]);
  });

  it.each([
    ["post-published", "publish"],
    ["post-future", "future"],
    ["post-pending", "pending"],
    ["post-private", "private"],
  ])("leaves a post that is no longer a draft (%s) as it is, and warns", async (name, status) => {
    const { requests, fetch } = recorder({ [READ]: fixture(name) });
    const { ctx, lines } = context(fetch);
    const result = await target.publish(
      ctx,
      { dir },
      settings({ existing: { post: POST_ID }, upload_image: true }),
    );
    expect(calls(requests)).toEqual([READ]);
    expect(lines.join("\n")).toContain(`post ${POST_ID} is ${status}, no longer a draft`);
    expect(result).toEqual({
      ids: { post: POST_ID },
      links: [{ label: "WordPress draft", url: EDITOR }],
    });
  });

  it.each([
    ["is gone", failure(404, fixture("error-not-found"))],
    ["is gone", failure(410, { code: "rest_post_invalid_id" })],
    ["is in the trash", fixture("post-trash")],
  ])("makes a new draft when the earlier one %s", async (said, answer) => {
    const { requests, fetch } = recorder({ [READ]: answer, [CREATE]: fixture("post-created") });
    const { ctx, lines } = context(fetch);
    await target.publish(ctx, { dir }, settings({ existing: { post: POST_ID } }));
    expect(calls(requests)).toEqual([READ, CREATE]);
    expect(lines.join("\n")).toContain(`draft post ${POST_ID} ${said}`);
    expect((requests[1] as Sent).body).toMatchObject({ status: "draft" });
  });

  it("uploads the share image and sets it as the featured image when asked", async () => {
    const { requests, fetch } = recorder({
      [UPLOAD]: fixture("media-created"),
      [CREATE]: fixture("post-created"),
    });
    await target.publish(context(fetch).ctx, { dir }, settings({ upload_image: true }));
    expect(calls(requests)).toEqual([UPLOAD, CREATE]);
    const upload = requests[0] as Sent;
    expect(upload.headers.get("authorization")).toBe(BASIC);
    expect(upload.redirect).toBe("error");
    expect([...(upload.form?.keys() ?? [])]).toEqual(["file"]);
    const file = upload.form?.get("file") as File;
    expect(file.name).toBe("streak-card-blog.png");
    expect(file.type).toBe("image/png");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PNG);
    expect((requests[1] as Sent).body).toMatchObject({ status: "draft", featured_media: 77 });
  });

  it("reads the draft again after the image upload, right before it writes", async () => {
    const { requests, fetch } = recorder({
      [READ]: fixture("post-draft"),
      [UPLOAD]: fixture("media-created"),
      [UPDATE]: fixture("post-updated"),
    });
    await target.publish(
      context(fetch).ctx,
      { dir },
      settings({ existing: { post: POST_ID }, upload_image: true }),
    );
    expect(calls(requests)).toEqual([READ, UPLOAD, READ, UPDATE]);
    expect((requests[3] as Sent).body).toMatchObject({ status: "draft", featured_media: 77 });
  });

  it("writes nothing when the post is published while the image uploads, and warns", async () => {
    const { requests, fetch } = recorder({
      [READ]: inTurn(fixture("post-draft"), fixture("post-published")),
      [UPLOAD]: fixture("media-created"),
    });
    const { ctx, lines } = context(fetch);
    const result = await target.publish(
      ctx,
      { dir },
      settings({ existing: { post: POST_ID }, upload_image: true }),
    );
    expect(calls(requests)).toEqual([READ, UPLOAD, READ]);
    expect(lines.join("\n")).toContain(`post ${POST_ID} is publish, no longer a draft`);
    expect(lines.join("\n")).toContain(
      `Image 77 was uploaded but not used, and is public by its URL; delete it at ${SITE}/wp-admin/upload.php?item=77`,
    );
    expect(result).toEqual({
      ids: { post: POST_ID },
      links: [{ label: "WordPress draft", url: EDITOR }],
    });
  });

  it("writes nothing when the draft changes while the image uploads", async () => {
    const edited = { ...(fixture("post-draft") as object), modified_gmt: "2026-12-05T10:05:00" };
    const { requests, fetch } = recorder({
      [READ]: inTurn(fixture("post-draft"), edited),
      [UPLOAD]: fixture("media-created"),
    });
    await expect(
      target.publish(
        context(fetch).ctx,
        { dir },
        settings({ existing: { post: POST_ID }, upload_image: true }),
      ),
    ).rejects.toThrow(
      `run again. Image 77 was uploaded but not used, and is public by its URL; delete it at ${SITE}/wp-admin/upload.php?item=77`,
    );
    expect(calls(requests)).toEqual([READ, UPLOAD, READ]);
  });

  it("makes a new draft when the post is deleted while the image uploads", async () => {
    const { requests, fetch } = recorder({
      [READ]: inTurn(fixture("post-draft"), failure(404, fixture("error-not-found"))),
      [UPLOAD]: fixture("media-created"),
      [CREATE]: fixture("post-created"),
    });
    const { ctx, lines } = context(fetch);
    await target.publish(
      ctx,
      { dir },
      settings({ existing: { post: POST_ID }, upload_image: true }),
    );
    expect(calls(requests)).toEqual([READ, UPLOAD, READ, CREATE]);
    expect(lines.join("\n")).toContain("deleted while the image uploaded");
  });

  it("uploads no image unless asked, and warns when there is none to upload", async () => {
    const { requests, fetch } = recorder({ [CREATE]: fixture("post-created") });
    await target.publish(context(fetch).ctx, { dir }, settings());
    expect(calls(requests)).toEqual([CREATE]);
    expect((requests[0] as Sent).body).not.toHaveProperty("featured_media");

    await bundle(POST, false);
    const again = recorder({ [CREATE]: fixture("post-created") });
    const { ctx, lines } = context(again.fetch);
    await target.publish(ctx, { dir }, settings({ upload_image: true }));
    expect(calls(again.requests)).toEqual([CREATE]);
    expect(lines.join("\n")).toContain("no share image");
  });

  it("never sends a date, or any field that publishes, schedules or hides a post", async () => {
    const { requests, fetch } = recorder({
      [READ]: fixture("post-draft"),
      [UPDATE]: fixture("post-updated"),
      [UPLOAD]: fixture("media-created"),
    });
    await target.publish(
      context(fetch).ctx,
      { dir },
      settings({ existing: { post: POST_ID }, upload_image: true, tags: [5], categories: [3] }),
    );
    const update = requests.find((sent) => calls([sent])[0] === UPDATE) as Sent;
    expect(Object.keys(update.body as object).sort()).toEqual(
      ["categories", "content", "featured_media", "status", "tags", "title"].sort(),
    );
  });

  it("fails when WordPress answers with a post that is not a draft", async () => {
    const { fetch } = recorder({ [CREATE]: fixture("post-pending") });
    await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
      /saved post 42 as pending, not as a draft/,
    );
  });

  it.each([
    [401, "error-unauthorized", ": check the username and Application Password"],
    [403, "error-forbidden", ": the user may not do this"],
  ])(
    "names the method, path and status on a %i, never the credentials or body",
    async (status, name, hint) => {
      const { fetch } = recorder({ [CREATE]: failure(status, fixture(name)) });
      const error = await target.publish(context(fetch).ctx, { dir }, settings()).catch((e) => e);
      expect(error).toBeInstanceOf(Error);
      const message = (error as Error).message;
      expect(message.startsWith(`WordPress POST ${API_PATH}/posts answered ${status}${hint}`)).toBe(
        true,
      );
      const body = fixture(name) as { message: string };
      for (const secret of [USER, PASSWORD, BASIC, BASIC.slice(6), body.message]) {
        expect(message).not.toContain(secret);
      }
    },
  );

  it("fails on another error reading the earlier post, and writes nothing", async () => {
    const { requests, fetch } = recorder({
      [READ]: failure(401, fixture("error-unauthorized")),
    });
    await expect(
      target.publish(context(fetch).ctx, { dir }, settings({ existing: { post: POST_ID } })),
    ).rejects.toThrow(`WordPress GET ${API_PATH}/posts/${POST_ID} answered 401`);
    expect(calls(requests)).toEqual([READ]);
  });

  it("says a request could not be sent without saying why", async () => {
    const fetch = (async () => {
      throw new Error(`redirect to https://elsewhere.example.com?password=${PASSWORD}`);
    }) as unknown as typeof globalThis.fetch;
    const error = (await target
      .publish(context(fetch).ctx, { dir }, settings())
      .catch((e) => e)) as Error;
    expect(error.message).toBe(`WordPress POST ${API_PATH}/posts could not be sent`);
  });

  it("fails on a body that is not the expected shape, without echoing it", async () => {
    const { fetch } = recorder({ [CREATE]: { id: "x", status: "draft", note: PASSWORD } });
    const error = (await target
      .publish(context(fetch).ctx, { dir }, settings())
      .catch((e) => e)) as Error;
    expect(error.message).toBe("WordPress sent the saved post in a shape not expected");
  });

  it("needs the user and the password, and never echoes them", async () => {
    const { requests, fetch } = recorder({});
    await expect(
      target.publish(context(fetch, { WORDPRESS_USER: undefined }).ctx, { dir }, settings()),
    ).rejects.toThrow("WordPress: set the WORDPRESS_USER environment variable");
    await expect(
      target.publish(
        context(fetch, { WORDPRESS_APP_PASSWORD: undefined }).ctx,
        { dir },
        settings(),
      ),
    ).rejects.toThrow("WordPress: set the WORDPRESS_APP_PASSWORD environment variable");
    const odd = "pebble:editor";
    const error = (await target
      .publish(context(fetch, { WORDPRESS_USER: odd }).ctx, { dir }, settings())
      .catch((e) => e)) as Error;
    expect(error.message).toBe("WordPress: WORDPRESS_USER could not be used: it holds a colon");
    expect(error.message).not.toContain(odd);
    expect(requests).toEqual([]);
  });

  it("reads the credentials from the variables the settings name", async () => {
    const { requests, fetch } = recorder({ [CREATE]: fixture("post-created") });
    const { ctx } = context(fetch, {
      WORDPRESS_USER: undefined,
      WORDPRESS_APP_PASSWORD: undefined,
      PEBBLE_WP_USER: "ünïcode",
      PEBBLE_WP_PASSWORD: PASSWORD,
    });
    await target.publish(
      ctx,
      { dir },
      settings({ user_env: "PEBBLE_WP_USER", app_password_env: "PEBBLE_WP_PASSWORD" }),
    );
    const sent = (requests[0] as Sent).headers.get("authorization") ?? "";
    const decoded = new TextDecoder().decode(
      Uint8Array.from(atob(sent.slice(6)), (char) => char.charCodeAt(0)),
    );
    expect(decoded).toBe(`ünïcode:${PASSWORD}`);
  });

  it("refuses a bundle with no blog post", async () => {
    await bundle(null, false);
    const { fetch } = recorder({});
    await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
      /no blog post/,
    );
  });

  it("falls back to the app and version, and leaves angle brackets out of a title", async () => {
    await bundle("Never lose a streak.\n", false);
    const { requests, fetch } = recorder({ [CREATE]: fixture("post-created") });
    await target.publish(context(fetch).ctx, { dir }, settings());
    expect((requests[0] as Sent).body).toMatchObject({ title: "Pebble 1.2.0" });

    await bundle("# Pebble `<img src=x onerror=alert(1)>` fix\n\nBody.\n", false);
    const again = recorder({ [CREATE]: fixture("post-created") });
    await target.publish(context(again.fetch).ctx, { dir }, settings());
    const { title } = (again.requests[0] as Sent).body as { title: string };
    expect(title).not.toMatch(/[<>]/);
    expect(title).toBe("Pebble img src=x onerror=alert(1) fix");
    expect(plainTitle("  A\n<b>B</b>  ")).toBe("A bB/b");
  });

  it("writes square brackets in the title as character references", async () => {
    await bundle("# Pebble 1.2.0 [gallery ids=1] streaks [/gallery]\n\nBody.\n", false);
    const { requests, fetch } = recorder({ [CREATE]: fixture("post-created") });
    await target.publish(context(fetch).ctx, { dir }, settings());
    const { title } = (requests[0] as Sent).body as { title: string };
    expect(title).toBe("Pebble 1.2.0 &#91;gallery ids=1&#93; streaks &#91;/gallery&#93;");
    expect(title).not.toMatch(/[[\]<>]/);
  });

  it("works under a subfolder, and plans without sending anything", async () => {
    const { requests, fetch } = recorder({
      [`POST /blog${API_PATH}/posts`]: fixture("post-created"),
    });
    const sub = settings({ url: `${SITE}/blog/`, upload_image: true });
    const plan = await target.plan(context(fetch).ctx, { dir }, sub);
    expect(plan.actions).toEqual([
      'create a draft post "Pebble 1.2.0: streak reminders"',
      "upload streak-card-blog.png to the media library as the featured image",
    ]);
    const update = await target.plan(
      context(fetch, { WORDPRESS_APP_PASSWORD: undefined }).ctx,
      { dir },
      settings({ existing: { post: POST_ID } }),
    );
    expect(update.actions).toEqual([
      `update draft post ${POST_ID} ("Pebble 1.2.0: streak reminders"), unless it is no longer a draft`,
      "set the WORDPRESS_APP_PASSWORD environment variable before publishing",
    ]);
    expect(requests).toEqual([]);
    const result = await target.publish(
      context(fetch).ctx,
      { dir },
      settings({ url: `${SITE}/blog` }),
    );
    expect(calls(requests)).toEqual([`POST /blog${API_PATH}/posts`]);
    expect(result.links[0]?.url).toBe(`${SITE}/blog/wp-admin/post.php?post=42&action=edit`);
  });

  it("takes only an https site address, or http on this machine", () => {
    for (const url of [SITE, `${SITE}/blog`, "http://localhost:8080", "http://127.0.0.1:8080/"]) {
      expect(target.settings.safeParse({ url }).success).toBe(true);
    }
    for (const url of [
      "http://pebble.example.com",
      "ftp://pebble.example.com",
      "https://user:pass@pebble.example.com",
      `${SITE}?rest_route=/wp/v2/posts`,
      `${SITE}#x`,
      `${SITE}/wp-json`,
      `${SITE}/wp-json/wp/v2`,
      `${SITE}/wp-admin/`,
      "pebble.example.com",
    ]) {
      expect(target.settings.safeParse({ url }).success).toBe(false);
    }
    for (const post of ["../../settings", "0", "42?status=publish", "-1", 1.5]) {
      expect(target.settings.safeParse({ url: SITE, existing: { post } }).success).toBe(false);
    }
    for (const ids of [["5"], [0], [-1], [1.5]]) {
      expect(target.settings.safeParse({ url: SITE, tags: ids }).success).toBe(false);
      expect(target.settings.safeParse({ url: SITE, categories: ids }).success).toBe(false);
    }
    expect(target.settings.safeParse({ url: SITE, user_env: "lower case" }).success).toBe(false);
    expect(target.settings.safeParse({ url: SITE, app_password_env: "x y" }).success).toBe(false);
  });
});

describe("neutralizeShortcodes", () => {
  it("writes every square bracket as a character reference", () => {
    expect(
      neutralizeShortcodes(
        '<p>[embed]https://pebble.example.com[/embed] <a href="/x?a[]=1">[1]</a></p>',
      ),
    ).toBe(
      '<p>&#91;embed&#93;https://pebble.example.com&#91;/embed&#93; <a href="/x?a&#91;&#93;=1">&#91;1&#93;</a></p>',
    );
    expect(neutralizeShortcodes("<p>No brackets.</p>")).toBe("<p>No brackets.</p>");
  });
});
