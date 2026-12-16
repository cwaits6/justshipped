// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Ctx, partlyPublished } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import bufferTarget, { createBufferTarget, POST_STATUS } from "./index";

/** Recorded answers to the status read, shaped like Buffer's `post` query answer. */
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));

const KEY = "buffer-secret-key-value";

interface Recorded {
  url: string;
  method: string;
  authorization: string | null;
  body: { query: string; variables: { input: Record<string, unknown> } };
}

type Responder = (request: Recorded, index: number) => Response;

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

/** Answers like Buffer: a created or edited post, with ids counted up from `post-1`. */
const succeed: Responder = (request, index) => {
  if (request.body.query === POST_STATUS) {
    return json({ data: { post: { id: request.body.variables.input.id, status: "draft" } } });
  }
  const field = request.body.query.includes("editPost") ? "editPost" : "createPost";
  const id = (request.body.variables.input.id as string | undefined) ?? `post-${index + 1}`;
  return json({ data: { [field]: { __typename: "PostActionSuccess", post: { id } } } });
};

function harness(
  responder: Responder = succeed,
  env: Record<string, string> = { BUFFER_API_KEY: KEY },
) {
  const requests: Recorded[] = [];
  const logs: string[] = [];
  const sleeps: number[] = [];
  const log = (message: string) => void logs.push(message);
  const ctx: Ctx = {
    logger: { debug: log, info: log, warn: log, error: log },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const request: Recorded = {
        url: String(input),
        method: init?.method ?? "GET",
        authorization: headers.get("authorization"),
        body: JSON.parse(String(init?.body)),
      };
      requests.push(request);
      return responder(request, requests.length - 1);
    }) as typeof fetch,
    env: (name) => env[name],
    cwd: "/",
    signal: new AbortController().signal,
  };
  const target = createBufferTarget({
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { ctx, requests, logs, sleeps, target };
}

/**
 * Fails on any request that is not a draft save or the read-only status read: the drafts-only
 * rule, checked on the wire.
 */
function assertDraftOnly(requests: Recorded[]): void {
  expect(requests.length).toBeGreaterThan(0);
  for (const request of requests) {
    expect(request.url).toBe("https://api.buffer.com");
    expect(request.method).toBe("POST");
    if (request.body.query === POST_STATUS) {
      expect(request.body.query).not.toMatch(/mutation/);
      expect(Object.keys(request.body.variables.input)).toEqual(["id"]);
      continue;
    }
    const mutations = request.body.query.match(/\b\w+(?=\s*\(input:)/g);
    expect(mutations).toHaveLength(1);
    expect(["createPost", "editPost"]).toContain(mutations?.[0]);
    expect(request.body.query).not.toMatch(/deletePost|dueAt|shareNow|shareNext|customScheduled/);
    const input = request.body.variables.input;
    expect(input.saveToDraft).toBe(true);
    expect(input).not.toHaveProperty("dueAt");
    expect(input).not.toHaveProperty("needsApproval");
    expect(input).not.toHaveProperty("approvalChange");
    if (mutations?.[0] === "createPost") {
      expect(input.mode).toBe("addToQueue");
    } else {
      expect(input).not.toHaveProperty("mode");
      expect(input).not.toHaveProperty("schedulingType");
    }
  }
}

function operation(request: Recorded): string {
  if (request.body.query === POST_STATUS) return "readStatus";
  return request.body.query.includes("editPost(") ? "editPost" : "createPost";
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

const X_TEXT = 'Pebble 1.2.0: reminders that keep your "streak" alive. $input }';

async function writePebble(): Promise<void> {
  await writeBundle(
    [
      { channel: "x", path: "social/x.md", images: ["images/hero card.png"] },
      { channel: "linkedin", path: "social/linkedin.md", images: [] },
      { channel: "bluesky", path: "social/bluesky.md", images: [] },
    ],
    {
      "social/x.md": `${X_TEXT}\n`,
      "social/linkedin.md": "Pebble 1.2.0 is out, with reminders.\n",
      "social/bluesky.md": "Pebble 1.2.0 is out.\n",
      "images/hero card.png": "png",
    },
  );
}

const channels = { x: "chan-x", linkedin: "chan-li" };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-buffer-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("buffer target", () => {
  it("declares a drafts-only target that links images by address", () => {
    expect(bufferTarget.id).toBe("buffer");
    expect(bufferTarget.kind).toBe("target");
    expect(bufferTarget.capabilities).toEqual({
      drafts: true,
      approval: false,
      media: "url",
      channels: [],
    });
  });

  it("sends only draft requests on a first run, one per mapped channel", async () => {
    await writePebble();
    const { ctx, requests, logs, target } = harness();
    const settings = target.settings.parse({
      channels,
      image_base_url: "https://pebble.example.com/releases/1.2.0/",
    });
    const result = await target.publish(ctx, { dir }, settings);

    assertDraftOnly(requests);
    expect(requests.map(operation)).toEqual(["createPost", "createPost"]);
    expect(requests.map((request) => request.authorization)).toEqual([
      `Bearer ${KEY}`,
      `Bearer ${KEY}`,
    ]);
    expect(requests[0]?.body.variables.input).toEqual({
      text: X_TEXT,
      channelId: "chan-x",
      schedulingType: "automatic",
      mode: "addToQueue",
      saveToDraft: true,
      assets: [
        { image: { url: "https://pebble.example.com/releases/1.2.0/images/hero%20card.png" } },
      ],
    });
    // The post text is data: it rides in variables and never reaches the query.
    expect(requests[0]?.body.query).not.toContain("Pebble");
    expect(result.ids).toEqual({ x: "post-1", linkedin: "post-2" });
    expect(result.links).toEqual([
      { label: "Buffer draft (x)", url: "https://publish.buffer.com" },
      { label: "Buffer draft (linkedin)", url: "https://publish.buffer.com" },
    ]);
    expect(logs.join("\n")).toContain("Skipping bluesky");
    expect(logs.join("\n")).not.toContain(KEY);
  });

  it("reads each recorded post's status, then edits only a draft, on a re-run", async () => {
    await writePebble();
    const { ctx, requests, target } = harness();
    const existing = { x: "post-1", linkedin: "post-2" };
    const settings = target.settings.parse({ channels, existing });
    const result = await target.publish(ctx, { dir }, settings);

    assertDraftOnly(requests);
    expect(requests.map(operation)).toEqual(["readStatus", "editPost", "readStatus", "editPost"]);
    expect(requests[0]?.body.variables.input).toEqual({ id: "post-1" });
    expect(requests[1]?.body.variables.input).toEqual({
      id: "post-1",
      text: X_TEXT,
      saveToDraft: true,
    });
    expect(result.ids).toEqual(existing);
  });

  for (const status of ["scheduled", "sent"]) {
    it(`leaves a ${status} post alone, warns, and keeps its id`, async () => {
      await writePebble();
      const { ctx, requests, logs, target } = harness((request, index) =>
        operation(request) === "readStatus"
          ? json(fixture(`post-${status}`))
          : succeed(request, index),
      );
      const settings = target.settings.parse({
        channels: { x: "chan-x" },
        existing: { x: "post-1" },
      });
      const result = await target.publish(ctx, { dir }, settings);

      assertDraftOnly(requests);
      expect(requests.map(operation)).toEqual(["readStatus"]);
      expect(result.ids).toEqual({ x: "post-1" });
      expect(result.links).toEqual([
        { label: "Buffer draft (x)", url: "https://publish.buffer.com" },
      ]);
      expect(logs.join("\n")).toContain(`Buffer post post-1 for x is ${status}, not a draft`);
    });
  }

  it("edits a post the read confirms is a draft", async () => {
    await writePebble();
    const { ctx, requests, target } = harness((request, index) =>
      operation(request) === "readStatus" ? json(fixture("post-draft")) : succeed(request, index),
    );
    const settings = target.settings.parse({
      channels: { x: "chan-x" },
      existing: { x: "post-1" },
    });
    const result = await target.publish(ctx, { dir }, settings);

    assertDraftOnly(requests);
    expect(requests.map(operation)).toEqual(["readStatus", "editPost"]);
    expect(result.ids).toEqual({ x: "post-1" });
  });

  it("creates a new draft when the status read finds no post", async () => {
    await writePebble();
    const { ctx, requests, logs, target } = harness((request, index) =>
      operation(request) === "readStatus"
        ? json(fixture("post-not-found"))
        : succeed(request, index),
    );
    const settings = target.settings.parse({
      channels: { x: "chan-x" },
      existing: { x: "post-1" },
    });
    const result = await target.publish(ctx, { dir }, settings);

    assertDraftOnly(requests);
    expect(requests.map(operation)).toEqual(["readStatus", "createPost"]);
    expect(result.ids).toEqual({ x: "post-2" });
    expect(logs.join("\n")).toContain("no longer exists");
  });

  it("leaves the post alone when the key may not read it, naming the env var only", async () => {
    await writePebble();
    for (const refusal of [
      () => json(fixture("post-forbidden")),
      () => json({ error: KEY }, { status: 403 }),
    ]) {
      const { ctx, requests, logs, target } = harness((request, index) =>
        operation(request) === "readStatus" ? refusal() : succeed(request, index),
      );
      const settings = target.settings.parse({
        channels: { x: "chan-x" },
        existing: { x: "post-1" },
      });
      const result = await target.publish(ctx, { dir }, settings);

      expect(requests.map(operation)).toEqual(["readStatus"]);
      expect(result.ids).toEqual({ x: "post-1" });
      expect(logs.join("\n")).toContain("personal API key in BUFFER_API_KEY");
      expect(logs.join("\n")).not.toContain(KEY);
    }
  });

  it("creates a new draft when the draft is gone by the time it is edited", async () => {
    await writePebble();
    const { ctx, requests, logs, target } = harness((request, index) =>
      operation(request) === "editPost"
        ? json({ data: { editPost: { __typename: "NotFoundError", message: "Post not found" } } })
        : succeed(request, index),
    );
    const settings = target.settings.parse({ channels: { x: "chan-x" }, existing: { x: "gone" } });
    const result = await target.publish(ctx, { dir }, settings);

    assertDraftOnly(requests);
    expect(requests.map(operation)).toEqual(["readStatus", "editPost", "createPost"]);
    expect(result.ids).toEqual({ x: "post-3" });
    expect(logs.join("\n")).toContain("no longer exists");
  });

  it("creates a new draft when the missing one is reported as a top-level error", async () => {
    await writePebble();
    const { ctx, requests, target } = harness((request, index) =>
      operation(request) === "editPost"
        ? json({ errors: [{ message: "Post not found", extensions: { code: "NOT_FOUND" } }] })
        : succeed(request, index),
    );
    const settings = target.settings.parse({ channels: { x: "chan-x" }, existing: { x: "gone" } });
    const result = await target.publish(ctx, { dir }, settings);

    assertDraftOnly(requests);
    expect(requests.map(operation)).toEqual(["readStatus", "editPost", "createPost"]);
    expect(result.ids).toEqual({ x: "post-3" });
  });

  it("saves the draft without an image that has no public address, and warns", async () => {
    await writePebble();
    const { ctx, requests, logs, target } = harness();
    await target.publish(ctx, { dir }, target.settings.parse({ channels: { x: "chan-x" } }));

    assertDraftOnly(requests);
    expect(requests[0]?.body.variables.input.assets).toEqual([]);
    expect(logs.join("\n")).toContain("images/hero card.png");
  });

  it("waits as long as Retry-After says on a 429, then sends again", async () => {
    await writePebble();
    const { ctx, requests, sleeps, target } = harness((request, index) =>
      index === 0
        ? new Response("{}", { status: 429, headers: { "Retry-After": "7" } })
        : succeed(request, index),
    );
    const settings = target.settings.parse({ channels: { linkedin: "chan-li" } });
    const result = await target.publish(ctx, { dir }, settings);

    expect(sleeps).toEqual([7000]);
    expect(requests).toHaveLength(2);
    assertDraftOnly(requests);
    expect(result.ids).toEqual({ linkedin: "post-2" });
  });

  it("gives up with a clear error when the rate limit never lifts", async () => {
    await writePebble();
    const { ctx, requests, sleeps, target } = harness(
      () => new Response("{}", { status: 429, headers: { "Retry-After": "2" } }),
    );
    const settings = target.settings.parse({ channels: { linkedin: "chan-li" } });
    await expect(target.publish(ctx, { dir }, settings)).rejects.toThrow(/still rate limiting/);
    expect(sleeps).toEqual([2000]);
    expect(requests).toHaveLength(2);
  });

  it("fails without waiting when asked to wait longer than a run should", async () => {
    await writePebble();
    const { ctx, sleeps, target } = harness(
      () => new Response("{}", { status: 429, headers: { "Retry-After": "753" } }),
    );
    const settings = target.settings.parse({ channels: { linkedin: "chan-li" } });
    await expect(target.publish(ctx, { dir }, settings)).rejects.toThrow(/753 seconds/);
    expect(sleeps).toEqual([]);
  });

  it("names the env var, never the key, when the key is missing or rejected", async () => {
    await writePebble();
    const missing = harness(succeed, {});
    const settings = missing.target.settings.parse({ channels });
    await expect(missing.target.publish(missing.ctx, { dir }, settings)).rejects.toThrow(
      "Set BUFFER_API_KEY to a Buffer API key",
    );
    expect(missing.requests).toHaveLength(0);

    for (const responder of [
      () => new Response("{}", { status: 401 }),
      () =>
        json({
          data: null,
          errors: [{ message: "Not authorized", extensions: { code: "UNAUTHORIZED" } }],
        }),
    ]) {
      const rejected = harness(responder);
      const error = await rejected.target.publish(rejected.ctx, { dir }, settings).catch((e) => e);
      expect(error.message).toBe("Buffer rejected the API key in BUFFER_API_KEY");
      expect(rejected.logs.join("\n")).not.toContain(KEY);
    }
  });

  it("reports a mutation error with the channel", async () => {
    await writePebble();
    const { ctx, target } = harness(() =>
      json({
        data: { createPost: { __typename: "InvalidInputError", message: "Text is too long" } },
      }),
    );
    await expect(target.publish(ctx, { dir }, target.settings.parse({ channels }))).rejects.toThrow(
      "Buffer could not save the x draft: Text is too long",
    );
  });

  it("plans without touching the network", async () => {
    await writePebble();
    const { ctx, requests, target } = harness();
    const settings = target.settings.parse({ channels, existing: { x: "post-1" } });
    const plan = await target.plan(ctx, { dir }, settings);

    expect(requests).toHaveLength(0);
    expect(plan.summary).toBe("2 Buffer draft(s), nothing published");
    expect(plan.actions).toEqual([
      "Update Buffer draft post-1 for x, unless it is no longer a draft",
      "The x draft is saved without images/hero card.png. No public address for images/hero card.png: set outputs.images.public to release or site, or image_base_url on this target.",
      "Create a Buffer draft for linkedin",
      "Skip bluesky: no Buffer channel id in settings",
    ]);
  });

  it("accepts only an https image address with no credentials, query, or fragment", () => {
    for (const image_base_url of [
      "http://pebble.example.com/releases",
      "https://user:pass@pebble.example.com/releases",
      "https://pebble.example.com/releases?token=1",
      "https://pebble.example.com/releases#top",
    ]) {
      expect(bufferTarget.settings.safeParse({ image_base_url }).success, image_base_url).toBe(
        false,
      );
    }
    expect(
      bufferTarget.settings.parse({ image_base_url: "https://pebble.example.com/releases" })
        .image_base_url,
    ).toBe("https://pebble.example.com/releases");
  });

  it("rejects a recorded path that leaves the bundle folder", async () => {
    await writeBundle([{ channel: "x", path: "../outside.md", images: [] }], {});
    const { ctx, requests, target } = harness();
    await expect(target.publish(ctx, { dir }, target.settings.parse({ channels }))).rejects.toThrow(
      /outside the bundle folder/,
    );
    expect(requests).toHaveLength(0);
  });

  it("refuses a post file that is a symlink to outside the bundle", async () => {
    const outside = await mkdtemp(join(tmpdir(), "justshipped-buffer-outside-"));
    try {
      await writeFile(join(outside, "notes.md"), "not part of the bundle");
      await writeBundle([{ channel: "x", path: "social/x.md", images: [] }], {});
      await mkdir(join(dir, "social"));
      await symlink(join(outside, "notes.md"), join(dir, "social/x.md"));
      const { ctx, requests, target } = harness();
      await expect(
        target.publish(ctx, { dir }, target.settings.parse({ channels })),
      ).rejects.toThrow(/passes through a symlink/);
      expect(requests).toHaveLength(0);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

/** Shaped like Buffer's documented `post` query answer (developers.buffer.com, post metrics). */
const SENT_POST = {
  data: {
    post: {
      id: "post-x",
      status: "sent",
      sentAt: "2026-12-01T15:00:00.000Z",
      externalLink: "https://x.com/pebble/status/1860000000000000001",
      metrics: [
        { type: "impressions", value: 1520, unit: "count" },
        { type: "reactions", value: 48, unit: "count" },
        { type: "reposts", value: 6, unit: "count" },
        { type: "shares", value: 2, unit: "count" },
        { type: "comments", value: 5, unit: "count" },
        { type: "clicks", value: 31, unit: "count" },
        { type: "engagementRate", value: 5.9, unit: "percentage" },
        { type: "saves", value: 3, unit: "count" },
      ],
    },
  },
};

describe("buffer metrics", () => {
  const posts = [
    { channel: "x", postId: "post-x" },
    { channel: "linkedin", postId: "post-li" },
  ];

  it("reads each recorded post with one read-only query and keeps its numbers", async () => {
    const { ctx, requests, target } = harness((request) =>
      request.body.variables.input.id === "post-x"
        ? json(SENT_POST)
        : json({ data: { post: { id: "post-li", status: "draft", metrics: null } } }),
    );
    const answer = await target.metrics(ctx, { posts }, target.settings.parse({ channels }));
    expect(answer).toEqual([
      {
        channel: "x",
        postId: "post-x",
        url: "https://x.com/pebble/status/1860000000000000001",
        at: "2026-12-01T15:00:00.000Z",
        impressions: 1520,
        likes: 48,
        reposts: 8,
        replies: 5,
        clicks: 31,
      },
    ]);
    expect(requests.map((request) => request.body.variables.input)).toEqual([
      { id: "post-x" },
      { id: "post-li" },
    ]);
    for (const request of requests) {
      expect(request.authorization).toBe(`Bearer ${KEY}`);
      expect(request.body.query.trimStart().startsWith("query ")).toBe(true);
      expect(request.body.query).not.toMatch(/mutation|comments\s*\{|text|author/);
    }
  });

  it("warns once and asks nothing without a key", async () => {
    const { ctx, requests, logs, target } = harness(succeed, {});
    expect(await target.metrics(ctx, { posts }, target.settings.parse({ channels }))).toEqual([]);
    expect(requests).toEqual([]);
    expect(logs).toEqual(["Buffer: set BUFFER_API_KEY to read how posts did"]);
  });

  it("names the status and the env var, never the key, when refused", async () => {
    const { ctx, target } = harness(() => json({ error: KEY }, { status: 403 }));
    const failure = target.metrics(ctx, { posts }, target.settings.parse({ channels }));
    await expect(failure).rejects.toThrow(
      "Buffer answered 403: post numbers need a personal API key in BUFFER_API_KEY",
    );
  });

  it("skips a post Buffer no longer has", async () => {
    const { ctx, target } = harness(() =>
      json({ errors: [{ message: "gone", extensions: { code: "NOT_FOUND" } }] }),
    );
    expect(await target.metrics(ctx, { posts }, target.settings.parse({ channels }))).toEqual([]);
  });
});

describe("buffer target, failing part-way", () => {
  /** Buffer answers 500 from the `nth` create on. */
  const refusing = (nth: number): Responder => {
    let creates = 0;
    return (request, index) =>
      operation(request) === "createPost" && ++creates >= nth
        ? new Response("{}", { status: 500 })
        : succeed(request, index);
  };

  it("reports the drafts made before the failure, so a re-run creates only what is missing", async () => {
    await writePebble();
    const failing = harness(refusing(2));
    const settings = failing.target.settings.parse({ channels });
    const error = await failing.target
      .publish(failing.ctx, { dir }, settings)
      .catch((thrown) => thrown);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(((error as Error).cause as Error).message);
    expect(partlyPublished(error)).toEqual({
      links: [{ label: "Buffer draft (x)", url: "https://publish.buffer.com" }],
      ids: { x: "post-1" },
    });
    expect(failing.logs.join("\n")).not.toContain(KEY);

    const { ctx, requests, target } = harness();
    const result = await target.publish(
      ctx,
      { dir },
      target.settings.parse({ channels, existing: { x: "post-1" } }),
    );
    assertDraftOnly(requests);
    expect(requests.map(operation)).toEqual(["readStatus", "editPost", "createPost"]);
    expect(result.ids.x).toBe("post-1");
    expect(Object.keys(result.ids)).toEqual(["x", "linkedin"]);
  });

  it("fails plainly when nothing was made yet", async () => {
    await writePebble();
    const { ctx, target } = harness(refusing(1));
    const error = await target
      .publish(ctx, { dir }, target.settings.parse({ channels }))
      .catch((thrown) => thrown);
    expect(error).toBeInstanceOf(Error);
    expect(partlyPublished(error)).toBeUndefined();
  });
});

describe("the images' public address", () => {
  const HERO = "images/hero card.png";
  const fromRelease = {
    from: "release" as const,
    urls: {
      [HERO]: "https://github.com/example/pebble/releases/download/v1.2.0/images-hero-card.png",
    },
  };
  const fromSite = {
    from: "site" as const,
    pending: true,
    urls: { [HERO]: "https://pebble.example.com/releases/1.2.0/images/hero%20card.png" },
  };
  const assetsOf = (request: Recorded | undefined) => request?.body.variables.input.assets;

  it("none: a draft is saved without its image, and the warning names both settings", async () => {
    await writePebble();
    const { ctx, requests, logs, target } = harness();
    await target.publish(ctx, { dir }, target.settings.parse({ channels }));
    assertDraftOnly(requests);
    expect(assetsOf(requests[0])).toEqual([]);
    const warning = logs.find((line) => line.includes("saved without")) ?? "";
    expect(warning).toContain("The x draft is saved without images/hero card.png");
    expect(warning).toContain("outputs.images.public");
    expect(warning).toContain("image_base_url");
  });

  it("release: links the Release asset the host handed over", async () => {
    await writePebble();
    const { ctx, requests, logs, target } = harness();
    await target.publish(ctx, { dir, images: fromRelease }, target.settings.parse({ channels }));
    assertDraftOnly(requests);
    expect(assetsOf(requests[0])).toEqual([{ image: { url: fromRelease.urls[HERO] } }]);
    expect(logs.join("\n")).not.toContain("saved without");
  });

  it("site: links the image under the site's address", async () => {
    await writePebble();
    const { ctx, requests, target } = harness();
    await target.publish(ctx, { dir, images: fromSite }, target.settings.parse({ channels }));
    expect(assetsOf(requests[0])).toEqual([{ image: { url: fromSite.urls[HERO] } }]);
    // Only Buffer is asked: the address is never fetched to check.
    expect(new Set(requests.map((request) => request.url))).toEqual(
      new Set(["https://api.buffer.com"]),
    );
  });

  it("an explicit image_base_url wins over the setting's address", async () => {
    await writePebble();
    for (const images of [fromRelease, fromSite]) {
      const { ctx, requests, target } = harness();
      await target.publish(
        ctx,
        { dir, images },
        target.settings.parse({ channels, image_base_url: "https://cdn.pebble.example.com/1.2.0" }),
      );
      expect(assetsOf(requests[0])).toEqual([
        { image: { url: "https://cdn.pebble.example.com/1.2.0/images/hero%20card.png" } },
      ]);
    }
  });

  it("says why when the Release target has not given the images an address", async () => {
    await writePebble();
    const why =
      "The Release is still a draft, and a draft's assets have no public address: publish the Release, then run `justshipped publish` again.";
    const { ctx, requests, logs, target } = harness();
    await target.publish(
      ctx,
      { dir, images: { from: "release", urls: {}, missing: why } },
      target.settings.parse({ channels }),
    );
    expect(assetsOf(requests[0])).toEqual([]);
    expect(logs).toContain(`The x draft is saved without images/hero card.png. ${why}`);
  });
});

describe("buffer alt text, threads and review link", () => {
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
          images: ["images/hero card.png"],
          thread: "social/x.thread.md",
        },
        {
          channel: "linkedin",
          path: "social/linkedin.md",
          images: [],
          thread: "social/linkedin.thread.md",
        },
      ],
      {
        "social/x.md": `${THREAD[0]}\n`,
        "social/x.thread.md": `${THREAD.join("\n\n---\n\n")}\n`,
        "social/linkedin.md": "Pebble 1.2.0 is out.\n",
        "social/linkedin.thread.md": "One.\n\n---\n\nTwo.\n",
        "images/hero card.png": "png",
        "images/hero card.json": JSON.stringify({
          template: "feature-card",
          fields: {},
          alt: "Pebble 1.2.0: Streak reminders.\u0000 A nudge before a streak ends.",
        }),
      },
    );
  }

  it("drafts a thread as one draft with the image's alt text, and says which network took none", async () => {
    await writeThreads();
    const { ctx, requests, target } = harness();
    const result = await target.publish(
      ctx,
      { dir },
      target.settings.parse({
        channels,
        image_base_url: "https://pebble.example.com/releases/1.2.0/",
      }),
    );
    assertDraftOnly(requests);
    expect(requests.map(operation)).toEqual(["createPost", "createPost"]);
    expect(requests[0]?.body.variables.input).toEqual(fixture("create-thread-input"));
    expect(requests[1]?.body.variables.input).not.toHaveProperty("metadata");
    expect(result.notes).toEqual([
      "Buffer takes no thread for linkedin: the single post was sent.",
    ]);
  });

  it("leads the thread with the single post as it is, when only the single post was edited", async () => {
    await writeThreads();
    await writeFile(join(dir, "social/x.md"), "Pebble 1.2.0: edited by hand.\n");
    const { ctx, requests, target } = harness();
    await target.publish(ctx, { dir }, target.settings.parse({ channels: { x: "chan-x" } }));
    const input = requests[0]?.body.variables.input as {
      text: string;
      metadata: { twitter: { thread: { text: string }[] } };
    };
    expect(input.text).toBe("Pebble 1.2.0: edited by hand.");
    expect(input.metadata.twitter.thread.map((post) => post.text)).toEqual([
      "Pebble 1.2.0: edited by hand.",
      THREAD[1],
      THREAD[2],
    ]);
  });

  it("keeps the thread on a re-run's edit, still a draft", async () => {
    await writeThreads();
    const { ctx, requests, target } = harness();
    await target.publish(
      ctx,
      { dir },
      target.settings.parse({ channels, existing: { x: "post-1" } }),
    );
    assertDraftOnly(requests);
    const edit = requests.find((request) => operation(request) === "editPost");
    expect(edit?.body.variables.input).toMatchObject({
      id: "post-1",
      saveToDraft: true,
      metadata: (fixture("create-thread-input") as { metadata: unknown }).metadata,
    });
  });

  it.each([
    [undefined, "https://publish.buffer.com"],
    ["https://review.pebble.example.com/buffer", "https://review.pebble.example.com/buffer"],
  ])("records the review link %s", async (review_url, url) => {
    await writePebble();
    const { ctx, target } = harness();
    const result = await target.publish(
      ctx,
      { dir },
      target.settings.parse({ channels: { linkedin: "chan-li" }, review_url }),
    );
    expect(result.links).toEqual([{ label: "Buffer draft (linkedin)", url }]);
  });

  it("refuses a review link that is not plain https", () => {
    for (const review_url of ["http://pebble.example.com", "https://a:b@pebble.example.com"]) {
      expect(bufferTarget.settings.safeParse({ review_url }).success).toBe(false);
    }
  });
});
