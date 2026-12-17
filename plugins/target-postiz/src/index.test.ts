// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Ctx, partlyPublished } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import postizTarget, { createPostizTarget } from "./index";

const KEY = "postiz-secret-key-value";
const CLOUD = "https://api.postiz.com/public/v1";

interface Recorded {
  url: string;
  method: string;
  authorization: string | null;
  /** Parsed JSON for a JSON body, the form for an upload, otherwise undefined. */
  body: unknown;
}

interface DraftBody {
  type: string;
  date: string;
  shortLink: boolean;
  tags: unknown[];
  posts: {
    integration: { id: string };
    group?: string;
    value: { content: string; id?: string; image: { id: string; path: string }[] }[];
    settings: Record<string, unknown>;
  }[];
}

type Responder = (request: Recorded, index: number) => Response;

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

/** A recorded `GET /posts` answer, in the shape Postiz documents for listing posts. */
const postsList: unknown = JSON.parse(
  readFileSync(new URL("./__fixtures__/posts-list.json", import.meta.url), "utf8"),
);

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));

const integrations = [
  { id: "int-x", name: "Pebble", identifier: "x", disabled: false },
  { id: "int-li", name: "Pebble", identifier: "linkedin-page", disabled: false },
];

/** Answers like Postiz. A draft keeps the id it was sent with, or gets `post-<integration>`. */
const succeed: Responder = (request) => {
  const path = new URL(request.url).pathname;
  if (path.endsWith("/integrations")) return json(integrations);
  if (request.method === "GET" && path.endsWith("/posts")) return json(postsList);
  if (path.endsWith("/upload")) {
    return json({ id: "media-1", path: "https://uploads.pebble.example.com/hero.png" });
  }
  const body = request.body as DraftBody;
  return json(
    body.posts.map((post) => ({
      postId: post.value[0]?.id ?? `post-${post.integration.id}`,
      integration: post.integration.id,
    })),
  );
};

function harness(
  responder: Responder = succeed,
  env: Record<string, string> = { POSTIZ_API_KEY: KEY },
) {
  const requests: Recorded[] = [];
  const logs: string[] = [];
  const sleeps: number[] = [];
  const log = (message: string) => void logs.push(message);
  const ctx: Ctx = {
    logger: { debug: log, info: log, warn: log, error: log },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const body = init?.body;
      const request: Recorded = {
        url: String(input),
        method: init?.method ?? "GET",
        authorization: new Headers(init?.headers).get("authorization"),
        body: typeof body === "string" ? JSON.parse(body) : (body ?? undefined),
      };
      requests.push(request);
      return responder(request, requests.length - 1);
    }) as typeof fetch,
    env: (name) => env[name],
    cwd: "/",
    signal: new AbortController().signal,
  };
  const target = createPostizTarget({
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: () => new Date("2026-12-01T09:00:00.000Z"),
  });
  return { ctx, requests, logs, sleeps, target };
}

function route(request: Recorded): string {
  return `${request.method} ${new URL(request.url).pathname.replace(/^.*\/public\/v1/, "")}`;
}

function drafts(requests: Recorded[]): DraftBody[] {
  return requests.filter((r) => route(r) === "POST /posts").map((r) => r.body as DraftBody);
}

/** Fails on any request that is not a lookup, a status read, an upload, or a draft save. */
function assertDraftOnly(requests: Recorded[], base = CLOUD): void {
  for (const request of requests) {
    expect(request.url.startsWith(`${base}/`)).toBe(true);
    expect(["GET /integrations", "GET /posts", "POST /upload", "POST /posts"]).toContain(
      route(request),
    );
    expect(request.authorization).toBe(KEY);
  }
  const bodies = drafts(requests);
  expect(bodies.length).toBeGreaterThan(0);
  for (const body of bodies) {
    expect(body.type).toBe("draft");
    expect(Object.keys(body).sort()).toEqual(["date", "posts", "shortLink", "tags", "type"]);
  }
}

let dir: string;

async function writeBundle(
  social: { channel: string; path: string; images: string[]; thread?: string }[],
  files: Record<string, string>,
): Promise<void> {
  const release = {
    schemaVersion: 1,
    app: "Pebble",
    version: "1.2.0",
    range: { from: "v1.1.0", to: "v1.2.0" },
    generatedAt: "2026-11-30T12:00:00Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [],
    genericLine: null,
    outputs: { changelog: { path: "changelog.md" }, social },
  };
  const all = { ...files, "release.json": JSON.stringify(release) };
  for (const [path, content] of Object.entries(all)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
}

async function writePebble(): Promise<void> {
  await writeBundle(
    [
      { channel: "x", path: "social/x.md", images: ["images/hero.png"] },
      { channel: "linkedin", path: "social/linkedin.md", images: ["images/hero.png"] },
      { channel: "bluesky", path: "social/bluesky.md", images: [] },
    ],
    {
      "social/x.md": "Pebble 1.2.0: reminders that keep your streak alive.\n",
      "social/linkedin.md": "Pebble 1.2.0 is out, with reminders.\n",
      "social/bluesky.md": "Pebble 1.2.0 is out.\n",
      "images/hero.png": "png-bytes",
    },
  );
}

const channels = { x: "int-x", linkedin: "int-li" };

interface Row {
  id: string;
  integration: string;
  group: string;
  parent: string | null;
  content: string;
  deleted: boolean;
}

/**
 * A small model of how Postiz saves and lists posts, after gitroomhq/postiz-app at
 * 1a298a3f (see `__fixtures__/README.md`). `POST /posts` (`createOrUpdatePost` with no
 * `keepGroup`): each `posts[]` item gets a fresh group, each `value[]` item is upserted by its
 * id (a new id when it has none) and chained to the one before, then every post still in the
 * group sent is soft-deleted. `GET /posts` (`getPosts`): opening posts not deleted, with their
 * group. The answers take the shapes of the fixtures.
 */
function fakePostiz(known: unknown[]) {
  const rows: Row[] = [];
  let made = 0;
  const live = (integration: string) =>
    rows.filter((row) => !row.deleted && row.integration === integration);
  const roots = (integration: string) =>
    live(integration)
      .filter((row) => row.parent === null)
      .map((row) => row.id);
  /** Each live thread of an integration, opening post first, in the order the roots were made. */
  const threads = (integration: string) =>
    roots(integration).map((root) => {
      const texts: string[] = [];
      let at: string | undefined = root;
      while (at !== undefined) {
        const row = rows.find((candidate) => candidate.id === at) as Row;
        texts.push(row.content);
        const id: string = row.id;
        at = live(integration).find((candidate) => candidate.parent === id)?.id;
      }
      return texts;
    });
  const respond: Responder = (request) => {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/integrations")) return json(known);
    if (path.endsWith("/upload")) {
      return json({ id: "media-1", path: "https://uploads.pebble.example.com/hero.png" });
    }
    if (request.method === "GET") {
      return json({
        posts: rows
          .filter((row) => !row.deleted && row.parent === null)
          .map((row) => ({
            id: row.id,
            content: row.content,
            publishDate: "2026-12-01T09:00:00.000Z",
            releaseURL: null,
            state: "DRAFT",
            group: row.group,
            integration: { id: row.integration },
          })),
      });
    }
    const body = request.body as DraftBody;
    return json(
      body.posts.map((post) => {
        const group = `group-${++made}`;
        let parent: string | null = null;
        let first: string | undefined;
        for (const value of post.value) {
          const id = value.id ?? `post-${++made}`;
          const row = rows.find((candidate) => candidate.id === id);
          const saved = {
            id,
            integration: post.integration.id,
            group,
            parent,
            content: value.content,
            deleted: false,
          };
          if (row === undefined) rows.push(saved);
          else Object.assign(row, saved);
          first ??= id;
          parent = id;
        }
        if (post.group !== undefined) {
          for (const row of rows) {
            if (row.group === post.group && !row.deleted) {
              row.deleted = true;
              row.parent = null;
            }
          }
        }
        return { postId: first, integration: post.integration.id };
      }),
    );
  };
  return { rows, respond, roots, threads };
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-postiz-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("postiz target", () => {
  it("declares a drafts-only target that uploads images", () => {
    expect(postizTarget.id).toBe("postiz");
    expect(postizTarget.kind).toBe("target");
    expect(postizTarget.capabilities).toEqual({
      drafts: true,
      approval: false,
      media: "upload",
      channels: [],
    });
  });

  it("sends only draft requests on a first run, one draft per mapped channel", async () => {
    await writePebble();
    const { ctx, requests, logs, target } = harness();
    const result = await target.publish(ctx, { dir }, target.settings.parse({ channels }));

    assertDraftOnly(requests);
    // The image two channels share is uploaded once, and every draft rides in one request.
    expect(requests.map(route)).toEqual(["GET /integrations", "POST /upload", "POST /posts"]);
    const upload = requests[1]?.body as FormData;
    const file = upload.get("file") as File;
    expect(file.name).toBe("hero.png");
    expect(file.type).toBe("image/png");
    expect(await file.text()).toBe("png-bytes");

    const image = [{ id: "media-1", path: "https://uploads.pebble.example.com/hero.png" }];
    expect(drafts(requests)).toEqual([
      {
        type: "draft",
        date: "2026-12-01T09:00:00.000Z",
        shortLink: false,
        tags: [],
        posts: [
          {
            integration: { id: "int-x" },
            value: [{ content: "Pebble 1.2.0: reminders that keep your streak alive.", image }],
            settings: { __type: "x", who_can_reply_post: "everyone" },
          },
          {
            integration: { id: "int-li" },
            value: [{ content: "Pebble 1.2.0 is out, with reminders.", image }],
            settings: { __type: "linkedin-page" },
          },
        ],
      },
    ]);
    expect(result).toEqual({ links: [], ids: { x: "post-int-x", linkedin: "post-int-li" } });
    expect(logs.join("\n")).toContain("Skipping bluesky");
    expect(logs.join("\n")).not.toContain(KEY);
  });

  it("reads the posts' states, then sends only a draft update, on a re-run", async () => {
    await writePebble();
    const { ctx, requests, target } = harness();
    const existing = { x: "post-draft-x", linkedin: "post-draft-li" };
    const settings = target.settings.parse({ channels, existing });
    const result = await target.publish(ctx, { dir }, settings);

    assertDraftOnly(requests);
    expect(requests.map(route)).toEqual([
      "GET /integrations",
      "GET /posts",
      "POST /upload",
      "POST /posts",
    ]);
    const list = new URL(requests[1]?.url as string);
    expect([...list.searchParams]).toEqual([
      ["startDate", "2025-12-01T09:00:00.000Z"],
      ["endDate", "2027-12-01T09:00:00.000Z"],
    ]);
    const bodies = drafts(requests);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.posts.map((post) => post.value.map((value) => value.id))).toEqual([
      ["post-draft-x"],
      ["post-draft-li"],
    ]);
    expect(result.ids).toEqual(existing);
  });

  it("leaves a queued or published post alone, warns, and keeps its id", async () => {
    await writePebble();
    const { ctx, requests, logs, target } = harness();
    const existing = { x: "post-queued-x", linkedin: "post-draft-li" };
    const result = await target.publish(
      ctx,
      { dir },
      target.settings.parse({ channels, existing }),
    );

    assertDraftOnly(requests);
    const bodies = drafts(requests);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]?.posts.map((post) => post.integration.id)).toEqual(["int-li"]);
    expect(bodies[0]?.posts[0]?.value[0]?.id).toBe("post-draft-li");
    expect(result.ids).toEqual(existing);
    expect(logs.join("\n")).toContain("Postiz post post-queued-x for x is QUEUE, not a draft");
  });

  it("sends nothing when every recorded post is no longer a draft", async () => {
    await writePebble();
    const { ctx, requests, logs, target } = harness();
    const existing = { x: "post-queued-x", linkedin: "post-published-li" };
    const result = await target.publish(
      ctx,
      { dir },
      target.settings.parse({ channels, existing }),
    );

    expect(requests.map(route)).toEqual(["GET /integrations", "GET /posts"]);
    expect(result).toEqual({ links: [], ids: existing });
    expect(logs.join("\n")).toContain("post-published-li for linkedin is PUBLISHED, not a draft");
  });

  it("creates a new draft, without the old id, for a post the list does not hold", async () => {
    await writePebble();
    const { ctx, requests, logs, target } = harness();
    const existing = { x: "post-gone-x", linkedin: "post-draft-li" };
    const result = await target.publish(
      ctx,
      { dir },
      target.settings.parse({ channels, existing }),
    );

    assertDraftOnly(requests);
    expect(drafts(requests)[0]?.posts.map((post) => post.value[0]?.id)).toEqual([
      undefined,
      "post-draft-li",
    ]);
    expect(result.ids).toEqual({ x: "post-int-x", linkedin: "post-draft-li" });
    expect(logs.join("\n")).toContain("post-gone-x for x was not found");
  });

  it("uses the self-hosted path and merges provider settings", async () => {
    await writePebble();
    const { ctx, requests, target } = harness();
    const settings = target.settings.parse({
      host: "https://postiz.pebble.example.com/",
      channels: { x: "int-x" },
      provider_settings: { x: { who_can_reply_post: "following" } },
    });
    await target.publish(ctx, { dir }, settings);

    assertDraftOnly(requests, "https://postiz.pebble.example.com/api/public/v1");
    expect(drafts(requests)[0]?.posts[0]?.settings).toEqual({
      __type: "x",
      who_can_reply_post: "following",
    });
  });

  it("waits as long as Retry-After says on a 429, then sends again", async () => {
    await writePebble();
    let limited = false;
    const { ctx, requests, sleeps, target } = harness((request, index) => {
      if (route(request) === "POST /posts" && !limited) {
        limited = true;
        return new Response("{}", { status: 429, headers: { "Retry-After": "7" } });
      }
      return succeed(request, index);
    });
    const result = await target.publish(ctx, { dir }, target.settings.parse({ channels }));

    expect(sleeps).toEqual([7000]);
    expect(drafts(requests)).toHaveLength(2);
    assertDraftOnly(requests);
    expect(result.ids).toEqual({ x: "post-int-x", linkedin: "post-int-li" });
  });

  it("gives up with a clear error when the rate limit never lifts", async () => {
    await writePebble();
    const { ctx, sleeps, target } = harness((request, index) =>
      route(request) === "POST /posts"
        ? new Response("{}", { status: 429 })
        : succeed(request, index),
    );
    await expect(target.publish(ctx, { dir }, target.settings.parse({ channels }))).rejects.toThrow(
      /still rate limiting/,
    );
    expect(sleeps).toEqual([1000]);
  });

  it("names the env var, never the key, when the key is missing or rejected", async () => {
    await writePebble();
    const missing = harness(succeed, {});
    const settings = missing.target.settings.parse({ channels });
    await expect(missing.target.publish(missing.ctx, { dir }, settings)).rejects.toThrow(
      "Set POSTIZ_API_KEY to a Postiz API key",
    );
    expect(missing.requests).toHaveLength(0);

    const rejected = harness(() => new Response("{}", { status: 401 }));
    const error = await rejected.target.publish(rejected.ctx, { dir }, settings).catch((e) => e);
    expect(error.message).toBe("Postiz rejected the API key in POSTIZ_API_KEY");
    expect(rejected.logs.join("\n")).not.toContain(KEY);
  });

  it("fails before saving anything when a mapped integration does not exist", async () => {
    await writePebble();
    const { ctx, requests, target } = harness();
    const settings = target.settings.parse({ channels: { linkedin: "int-missing" } });
    await expect(target.publish(ctx, { dir }, settings)).rejects.toThrow(
      "Postiz has no integration int-missing, which settings map to linkedin",
    );
    expect(drafts(requests)).toHaveLength(0);
  });

  it("plans without touching the network", async () => {
    await writePebble();
    const { ctx, requests, target } = harness();
    const settings = target.settings.parse({ channels, existing: { x: "post-draft-x" } });
    const plan = await target.plan(ctx, { dir }, settings);

    expect(requests).toHaveLength(0);
    expect(plan.summary).toBe("2 Postiz draft(s), nothing published");
    expect(plan.actions).toEqual([
      "Update Postiz draft post-draft-x for x, unless it is no longer a draft",
      "Create a Postiz draft for linkedin",
      "Skip bluesky: no Postiz integration id in settings",
    ]);
  });

  it("rejects a recorded path that leaves the bundle folder", async () => {
    await writeBundle([{ channel: "x", path: "social/x.md", images: ["../../secret.png"] }], {
      "social/x.md": "Pebble 1.2.0 is out.\n",
    });
    const { ctx, requests, target } = harness();
    await expect(target.publish(ctx, { dir }, target.settings.parse({ channels }))).rejects.toThrow(
      /outside the bundle folder/,
    );
    expect(requests).toHaveLength(0);
  });

  it("refuses an image that is a symlink to outside the bundle", async () => {
    const outside = await mkdtemp(join(tmpdir(), "justshipped-postiz-outside-"));
    try {
      await writeFile(join(outside, "notes.png"), "not part of the bundle");
      await writeBundle([{ channel: "x", path: "social/x.md", images: ["images/hero.png"] }], {
        "social/x.md": "Pebble 1.2.0 is out.\n",
      });
      await mkdir(join(dir, "images"));
      await symlink(join(outside, "notes.png"), join(dir, "images/hero.png"));
      const { ctx, requests, target } = harness();
      await expect(
        target.publish(ctx, { dir }, target.settings.parse({ channels })),
      ).rejects.toThrow(/passes through a symlink/);
      expect(requests.map(route)).not.toContain("POST /upload");
      expect(drafts(requests)).toHaveLength(0);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("accepts only an https host with no credentials, query, or fragment", () => {
    for (const host of [
      "http://postiz.pebble.example.com",
      "https://user:pass@postiz.pebble.example.com",
      "https://token@postiz.pebble.example.com",
      "https://postiz.pebble.example.com/?x=1",
      "https://postiz.pebble.example.com/#top",
      "ftp://postiz.pebble.example.com",
    ]) {
      expect(postizTarget.settings.safeParse({ host }).success, host).toBe(false);
    }
    expect(postizTarget.settings.parse({ host: "https://postiz.pebble.example.com" }).host).toBe(
      "https://postiz.pebble.example.com",
    );
  });

  it("rejects settings that map two channels to one integration", () => {
    expect(() =>
      postizTarget.settings.parse({ channels: { x: "int-x", bluesky: "int-x" } }),
    ).toThrow(/same Postiz integration id/);
  });
});

describe("postiz target, failing part-way", () => {
  /** Postiz answers 500 to the one request that saves drafts. */
  const refusing: Responder = (request) =>
    route(request) === "POST /posts" ? new Response("{}", { status: 500 }) : succeed(request, 0);

  it("reports the draft an earlier run made, which is all one request can leave known", async () => {
    await writePebble();
    const failing = harness(refusing);
    const error = await failing.target
      .publish(
        failing.ctx,
        { dir },
        failing.target.settings.parse({ channels, existing: { x: "post-draft-x" } }),
      )
      .catch((thrown) => thrown);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(((error as Error).cause as Error).message);
    expect(partlyPublished(error)).toEqual({ links: [], ids: { x: "post-draft-x" } });
    expect((error as Error).message).not.toContain(KEY);

    const { ctx, requests, target } = harness();
    const result = await target.publish(
      ctx,
      { dir },
      target.settings.parse({ channels, existing: { x: "post-draft-x" } }),
    );
    assertDraftOnly(requests);
    const bodies = drafts(requests);
    expect(bodies).toHaveLength(1);
    // One update for the draft that was there, one new draft for the channel that had none.
    expect(bodies[0]?.posts.map((post) => post.value.map((value) => value.id))).toEqual([
      ["post-draft-x"],
      [undefined],
    ]);
    expect(result.ids).toEqual({ x: "post-draft-x", linkedin: "post-int-li" });
  });

  it("fails plainly on a first run, when no draft is known", async () => {
    await writePebble();
    const { ctx, target } = harness(refusing);
    const error = await target
      .publish(ctx, { dir }, target.settings.parse({ channels }))
      .catch((thrown) => thrown);
    expect(error).toBeInstanceOf(Error);
    expect(partlyPublished(error)).toBeUndefined();
  });
});

describe("postiz alt text, threads and app link", () => {
  const withBluesky = [
    ...integrations,
    { id: "int-bsky", name: "Pebble", identifier: "bluesky", disabled: false },
  ];
  const answering: Responder = (request) =>
    new URL(request.url).pathname.endsWith("/integrations")
      ? json(withBluesky)
      : succeed(request, 0);
  const THREAD = [
    "Pebble 1.2.0 is out: reminders and dark mode.",
    "Streak reminders: A nudge before a streak ends.",
    "Everything in Pebble 1.2.0: https://pebble.example.com",
  ];
  async function writeThreads(): Promise<void> {
    await writeBundle(
      [
        {
          channel: "x",
          path: "social/x.md",
          images: ["images/hero.png"],
          thread: "social/x.thread.md",
        },
        {
          channel: "linkedin",
          path: "social/linkedin.md",
          images: [],
          thread: "social/linkedin.thread.md",
        },
        {
          channel: "bluesky",
          path: "social/bluesky.md",
          images: ["images/hero.png"],
          thread: "social/bluesky.thread.md",
        },
      ],
      {
        "social/x.md": `${THREAD[0]}\n`,
        "social/x.thread.md": `${THREAD.join("\n\n---\n\n")}\n`,
        "social/linkedin.md": "Pebble 1.2.0 is out.\n",
        "social/linkedin.thread.md": "One.\n\n---\n\nTwo.\n",
        "social/bluesky.md": "Pebble 1.2.0 is out on Bluesky.\n",
        "social/bluesky.thread.md": "Pebble 1.2.0 is out on Bluesky.\n\n---\n\nTwo.\n",
        "images/hero.png": "png-bytes",
        "images/hero.json": JSON.stringify({
          template: "feature-card",
          fields: {},
          alt: "Pebble 1.2.0: Streak reminders. A nudge before a streak ends.",
        }),
      },
    );
  }
  const threadChannels = { ...channels, bluesky: "int-bsky" };

  it("drafts each thread as one post's values, with alt text only where the network reads it", async () => {
    await writeThreads();
    const { ctx, requests, target } = harness(answering);
    const result = await target.publish(
      ctx,
      { dir },
      target.settings.parse({ channels: threadChannels }),
    );
    assertDraftOnly(requests);
    expect(drafts(requests)).toHaveLength(1);
    expect(drafts(requests)[0]?.posts).toEqual(fixture("posts-thread-request"));
    expect(result.notes).toEqual([
      "Postiz takes no thread for linkedin: the single post was sent.",
    ]);
    expect(result.links).toEqual([]);
  });

  it("leads the thread with the single post as it is, when only the single post was edited", async () => {
    await writeThreads();
    await writeFile(join(dir, "social/x.md"), "Pebble 1.2.0: edited by hand.\n");
    const { ctx, requests, target } = harness(answering);
    await target.publish(ctx, { dir }, target.settings.parse({ channels: threadChannels }));
    assertDraftOnly(requests);
    const posts = drafts(requests)[0]?.posts as {
      integration: { id: string };
      value: { content: string }[];
    }[];
    const x = posts.find((post) => post.integration.id === channels.x);
    expect(x?.value.map((value) => value.content)).toEqual([
      "Pebble 1.2.0: edited by hand.",
      THREAD[1],
      THREAD[2],
    ]);
  });

  it("rewrites a thread draft's later posts on a re-run, through the draft's group", async () => {
    await writeThreads();
    const { ctx, requests, logs, target } = harness(answering);
    const result = await target.publish(
      ctx,
      { dir },
      target.settings.parse({ channels: threadChannels, existing: { x: "post-draft-x" } }),
    );
    assertDraftOnly(requests);
    // X sends its group, its opening post's id and the later posts without ids; Bluesky has no
    // recorded draft, so its whole thread is made as on a first run.
    expect(drafts(requests)[0]?.posts).toEqual(fixture("posts-thread-update-request"));
    expect(logs.join("\n")).not.toContain("delete the draft");
    expect(logs.join("\n")).not.toContain("later posts of its thread");
    expect(result.ids.x).toBe("post-draft-x");
  });

  it("updates only the opening post, and says so, when Postiz lists no group", async () => {
    await writeThreads();
    const listed = postsList as { posts: Record<string, unknown>[] };
    const noGroup = { posts: listed.posts.map(({ group: _group, ...post }) => post) };
    const { ctx, requests, logs, target } = harness((request) =>
      request.method === "GET" && new URL(request.url).pathname.endsWith("/posts")
        ? json(noGroup)
        : answering(request, 0),
    );
    await target.publish(
      ctx,
      { dir },
      target.settings.parse({ channels: threadChannels, existing: { x: "post-draft-x" } }),
    );
    assertDraftOnly(requests);
    const x = drafts(requests)[0]?.posts.find((post) => post.integration.id === channels.x);
    expect(x?.group).toBeUndefined();
    expect(x?.value.map((value) => ({ id: value.id, content: value.content }))).toEqual([
      { id: "post-draft-x", content: THREAD[0] },
    ]);
    expect(logs.filter((line) => line.includes("later posts of its thread"))).toEqual([
      "Postiz listed no usable group for draft post-draft-x for x, so only its opening post was updated and the later posts of its thread were not changed.",
    ]);
    expect(logs.join("\n")).not.toContain("delete the draft");
  });

  it("never sends a group another listed post shares, or one that does not look like an id", async () => {
    for (const group of ["shared-group", "../not an id"]) {
      await writeThreads();
      const listed = postsList as { posts: Record<string, unknown>[] };
      const odd = {
        posts: listed.posts.map((post) =>
          post.id === "post-draft-x" || (group === "shared-group" && post.id === "post-queued-x")
            ? { ...post, group }
            : post,
        ),
      };
      const { ctx, requests, logs, target } = harness((request) =>
        request.method === "GET" && new URL(request.url).pathname.endsWith("/posts")
          ? json(odd)
          : answering(request, 0),
      );
      await target.publish(
        ctx,
        { dir },
        target.settings.parse({ channels: threadChannels, existing: { x: "post-draft-x" } }),
      );
      const x = drafts(requests)[0]?.posts.find((post) => post.integration.id === channels.x);
      expect(x?.group).toBeUndefined();
      expect(x?.value).toHaveLength(1);
      expect(logs.join("\n")).toContain("Postiz listed no usable group for draft post-draft-x");
    }
  });

  it("leaves exactly one copy of each post after re-runs of an edited thread", async () => {
    await writeThreads();
    const postiz = fakePostiz(withBluesky);
    // A post of someone else's, in its own group, that no re-run may touch.
    postiz.rows.push({
      id: "post-other",
      integration: "int-x",
      group: "group-other",
      parent: null,
      content: "Something else.",
      deleted: false,
    });
    const run = async (existing: Record<string, string>) => {
      const { ctx, requests, target } = harness(postiz.respond);
      const result = await target.publish(
        ctx,
        { dir },
        target.settings.parse({ channels: threadChannels, existing }),
      );
      assertDraftOnly(requests);
      return result.ids;
    };

    const first = await run({});
    expect(postiz.threads("int-x")).toEqual([["Something else."], THREAD]);

    // The middle post is edited and the last one dropped.
    const edited = [THREAD[0] as string, "Streak reminders: a nudge an hour before."];
    await writeFile(join(dir, "social/x.thread.md"), `${edited.join("\n\n---\n\n")}\n`);
    const second = await run(first);
    expect(second).toEqual(first);
    expect(postiz.threads("int-x")).toEqual([["Something else."], edited]);
    expect(postiz.roots("int-x")).toEqual(["post-other", first.x]);
    expect(postiz.threads("int-li")).toEqual([["Pebble 1.2.0 is out."]]);
    expect(postiz.threads("int-bsky")).toEqual([["Pebble 1.2.0 is out on Bluesky.", "Two."]]);

    // Run again with nothing edited: still one copy of each.
    expect(await run(second)).toEqual(first);
    expect(postiz.threads("int-x")).toEqual([["Something else."], edited]);
    expect(postiz.threads("int-li")).toEqual([["Pebble 1.2.0 is out."]]);
    expect(postiz.threads("int-bsky")).toEqual([["Pebble 1.2.0 is out on Bluesky.", "Two."]]);
    expect(postiz.rows.filter((row) => !row.deleted)).toHaveLength(6);
  });

  it("makes the whole thread again when the recorded draft was deleted in Postiz", async () => {
    await writeThreads();
    const { ctx, requests, logs, target } = harness(answering);
    await target.publish(
      ctx,
      { dir },
      target.settings.parse({ channels: threadChannels, existing: { x: "post-gone-x" } }),
    );
    const x = drafts(requests)[0]?.posts.find((post) => post.integration.id === channels.x);
    expect(x?.value.map((value) => ({ id: value.id, content: value.content }))).toEqual(
      THREAD.map((content) => ({ id: undefined, content })),
    );
    expect(logs.join("\n")).not.toContain("later posts of its thread");
  });

  it("records the app link for each draft only when app_url is set", async () => {
    await writePebble();
    const { ctx, target } = harness();
    const result = await target.publish(
      ctx,
      { dir },
      target.settings.parse({ channels, app_url: "https://postiz.pebble.example.com" }),
    );
    expect(result.links).toEqual([
      { label: "Postiz draft (x)", url: "https://postiz.pebble.example.com" },
      { label: "Postiz draft (linkedin)", url: "https://postiz.pebble.example.com" },
    ]);
    expect(target.settings.safeParse({ app_url: "http://postiz.pebble.example.com" }).success).toBe(
      false,
    );
  });
});
