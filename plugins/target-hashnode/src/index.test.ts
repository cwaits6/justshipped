// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundle } from "@justshipped/core";
import type { Ctx, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHashnodeTarget, DRAFT_EDITOR, HASHNODE_ENDPOINT, OPERATIONS } from "./index";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));

const PUBLICATION = "6740f0e1b2c3d4e5f6071829";
const DRAFT = "6752a1f0c3d4e5f60718293a";
const POST =
  "---\ntitle: Pebble\npublished: true\n---\n# Pebble 1.2.0: streak reminders\n\nNever lose a streak by accident.\n";
const BODY = "Never lose a streak by accident.\n";
const target = createHashnodeTarget();
const settings = (extra: Record<string, unknown> = {}) =>
  target.settings.parse({ publication_id: PUBLICATION, ...extra });

/** A throwaway token made for each run: no real token is ever needed. */
const TOKEN = `test-${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;

interface Sent {
  url: string;
  method: string;
  headers: Headers;
  redirect: RequestInit["redirect"];
  body: { query: string; variables: Record<string, unknown>; operationName: string };
}

type Answer = unknown | { status: number; body: unknown };

/** A fetch that records each request and answers from a table keyed by operation name. */
function recorder(routes: Record<string, Answer>) {
  const requests: Sent[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Sent["body"];
    requests.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      redirect: init?.redirect,
      body,
    });
    if (!Object.hasOwn(routes, body.operationName)) {
      throw new Error(`unexpected operation ${body.operationName}`);
    }
    const answer = routes[body.operationName];
    if (typeof answer === "object" && answer !== null && "status" in answer) {
      const { status, body: sent } = answer as { status: number; body: unknown };
      return Response.json(sent, { status });
    }
    return Response.json(answer);
  }) as typeof globalThis.fetch;
  return { requests, fetch };
}

let dir: string;

function context(fetch: typeof globalThis.fetch, env: Record<string, string | undefined> = {}) {
  const lines: string[] = [];
  const log = (message: string) => void lines.push(message);
  const vars: Record<string, string | undefined> = { HASHNODE_TOKEN: TOKEN, ...env };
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

const ops = (requests: Sent[]) => requests.map((r) => r.body.operationName);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-hashnode-"));
  await bundle();
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function checkRequest(sent: Sent): void {
  expect(sent.url).toBe(HASHNODE_ENDPOINT);
  expect(sent.method).toBe("POST");
  expect(sent.redirect).toBe("error");
  expect(sent.headers.get("authorization")).toBe(TOKEN);
  expect(sent.headers.get("content-type")).toBe("application/json");
  // The document is always one of the fixed constants: values travel only as variables.
  expect(sent.body.query).toBe(OPERATIONS[sent.body.operationName as keyof typeof OPERATIONS]);
}

describe("hashnode target", () => {
  it("creates a draft from post.md, with no front matter and the title from its heading", async () => {
    const { requests, fetch } = recorder({ CreateDraft: fixture("draft-created") });
    const { ctx, lines } = context(fetch);
    const result = await target.publish(
      ctx,
      { dir },
      settings({
        tags: ["release-notes", "pebble"],
        cover_image: "https://pebble.example.com/images/streak-card.png",
      }),
    );
    expect(ops(requests)).toEqual(["CreateDraft"]);
    const [sent] = requests as [Sent];
    checkRequest(sent);
    expect(sent.body.variables).toEqual({
      input: {
        publicationId: PUBLICATION,
        title: "Pebble 1.2.0: streak reminders",
        contentMarkdown: BODY,
        tags: [{ slug: "release-notes" }, { slug: "pebble" }],
        coverImageOptions: { coverImageURL: "https://pebble.example.com/images/streak-card.png" },
      },
    });
    expect(result).toEqual({
      links: [{ label: "Hashnode draft", url: `${DRAFT_EDITOR}${DRAFT}` }],
      ids: { draft: DRAFT },
    });
    expect(lines.join("\n")).not.toContain(TOKEN);
  });

  it("sends no tags or cover image when none are set", async () => {
    const { requests, fetch } = recorder({ CreateDraft: fixture("draft-created") });
    await target.publish(context(fetch).ctx, { dir }, settings());
    const input = (requests[0] as Sent).body.variables.input as Record<string, unknown>;
    expect(Object.keys(input).sort()).toEqual(["contentMarkdown", "publicationId", "title"]);
  });

  it("falls back to the app and version for the title, and never opens front matter", async () => {
    await bundle("---\npublished: true\n---\n---\nscheduled: true\n");
    const { requests, fetch } = recorder({ CreateDraft: fixture("draft-created") });
    await target.publish(context(fetch).ctx, { dir }, settings());
    const input = (requests[0] as Sent).body.variables.input as Record<string, unknown>;
    expect(input.title).toBe("Pebble 1.2.0");
    expect(String(input.contentMarkdown)).not.toMatch(/^\s*---/);
  });

  it("updates the draft an earlier run made", async () => {
    const { requests, fetch } = recorder({
      ReadDraft: fixture("read-draft"),
      UpdateDraft: fixture("draft-updated"),
    });
    const { ctx } = context(fetch);
    const result = await target.publish(ctx, { dir }, settings({ existing: { draft: DRAFT } }));
    expect(ops(requests)).toEqual(["ReadDraft", "UpdateDraft"]);
    for (const sent of requests) checkRequest(sent);
    expect((requests[0] as Sent).body.variables).toEqual({ id: DRAFT });
    expect((requests[1] as Sent).body.variables).toEqual({
      input: { draftId: DRAFT, title: "Pebble 1.2.0: streak reminders", contentMarkdown: BODY },
    });
    expect(result.ids).toEqual({ draft: DRAFT });
  });

  it("leaves a published draft alone, with a warning, and writes nothing", async () => {
    const { requests, fetch } = recorder({
      ReadDraft: fixture("read-draft-not-found"),
      ReadPost: fixture("read-post-published"),
    });
    const { ctx, lines } = context(fetch);
    const result = await target.publish(ctx, { dir }, settings({ existing: { draft: DRAFT } }));
    expect(ops(requests)).toEqual(["ReadDraft", "ReadPost"]);
    expect(result).toEqual({
      links: [
        {
          label: "Hashnode post",
          url: "https://blog.pebble.example.com/pebble-1-2-0-streak-reminders",
        },
      ],
      ids: { draft: DRAFT },
    });
    expect(lines.some((line) => line.includes("was published, so it was left as it is"))).toBe(
      true,
    );
  });

  it.each([
    ["scheduled", "read-draft-scheduled", "is scheduled"],
    [
      "submitted for review",
      { data: { draft: { id: DRAFT, scheduledDate: null, isSubmittedForReview: true } } },
      "was submitted for review",
    ],
  ])("leaves a %s draft alone, with a warning", async (_name, answer, words) => {
    const { requests, fetch } = recorder({
      ReadDraft: typeof answer === "string" ? fixture(answer) : answer,
    });
    const { ctx, lines } = context(fetch);
    const result = await target.publish(ctx, { dir }, settings({ existing: { draft: DRAFT } }));
    expect(ops(requests)).toEqual(["ReadDraft"]);
    expect(result.ids).toEqual({ draft: DRAFT });
    expect(lines.some((line) => line.includes(words))).toBe(true);
  });

  it("makes a new draft when the earlier one is gone", async () => {
    const { requests, fetch } = recorder({
      ReadDraft: fixture("read-draft-not-found"),
      ReadPost: fixture("read-post-not-found"),
      CreateDraft: fixture("draft-created"),
    });
    const { ctx, lines } = context(fetch);
    await target.publish(ctx, { dir }, settings({ existing: { draft: DRAFT } }));
    expect(ops(requests)).toEqual(["ReadDraft", "ReadPost", "CreateDraft"]);
    expect(lines.some((line) => line.includes("is gone"))).toBe(true);
  });

  it("also takes a null draft with no error as gone", async () => {
    const { requests, fetch } = recorder({
      ReadDraft: { data: { draft: null } },
      ReadPost: { data: { post: null } },
      CreateDraft: fixture("draft-created"),
    });
    await target.publish(context(fetch).ctx, { dir }, settings({ existing: { draft: DRAFT } }));
    expect(ops(requests)).toEqual(["ReadDraft", "ReadPost", "CreateDraft"]);
  });

  it("fails when Hashnode says it saved a scheduled draft", async () => {
    const { fetch } = recorder({
      CreateDraft: {
        data: { createDraft: { draft: { id: DRAFT, scheduledDate: "2026-12-08T09:00:00Z" } } },
      },
    });
    await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
      /scheduled/,
    );
  });

  it.each([
    ["error-unauthenticated", /CreateDraft failed with UNAUTHENTICATED: check the token/],
    ["error-forbidden", /CreateDraft failed with FORBIDDEN: .*Pro/],
  ])(
    "names only the operation and code on %s, never the token or the message",
    async (name, re) => {
      const { fetch } = recorder({ CreateDraft: fixture(name) });
      const error = await target.publish(context(fetch).ctx, { dir }, settings()).catch((e) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(re);
      expect(error.message).not.toContain(TOKEN);
      expect(error.message).not.toContain("TOKEN-ECHO");
      expect(error.message).not.toContain("Upgrade in your dashboard");
    },
  );

  it("names the status on an HTTP error", async () => {
    const { fetch } = recorder({ CreateDraft: { status: 401, body: { errors: [] } } });
    await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
      "Hashnode CreateDraft answered 401: check the token",
    );
  });

  it("does not take a non-NOT_FOUND error on a read as gone", async () => {
    const { requests, fetch } = recorder({ ReadDraft: fixture("error-forbidden") });
    await expect(
      target.publish(context(fetch).ctx, { dir }, settings({ existing: { draft: DRAFT } })),
    ).rejects.toThrow(/ReadDraft failed with FORBIDDEN/);
    expect(ops(requests)).toEqual(["ReadDraft"]);
  });

  it("fails without the token, and the plan says to set it, sending nothing", async () => {
    const { requests, fetch } = recorder({});
    const { ctx } = context(fetch, { HASHNODE_TOKEN: undefined });
    await expect(target.publish(ctx, { dir }, settings())).rejects.toThrow(
      "Hashnode: set the HASHNODE_TOKEN environment variable",
    );
    const plan = await target.plan(ctx, { dir }, settings({ existing: { draft: DRAFT } }));
    expect(plan.actions.join("\n")).toContain(`update Hashnode draft ${DRAFT}`);
    expect(plan.actions.join("\n")).toContain("set the HASHNODE_TOKEN environment variable");
    expect(requests).toEqual([]);
  });

  it("fails on a bundle without a blog post", async () => {
    await bundle(null);
    const { fetch } = recorder({});
    await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
      /no blog post/,
    );
  });

  it("refuses settings that are not ids, slugs or https addresses", () => {
    for (const bad of [
      {},
      { publication_id: "pebble" },
      { publication_id: PUBLICATION, tags: ["Release Notes"] },
      { publication_id: PUBLICATION, tags: Array.from({ length: 16 }, (_, i) => `t${i}`) },
      { publication_id: PUBLICATION, cover_image: "http://pebble.example.com/card.png" },
      { publication_id: PUBLICATION, existing: { draft: "../posts" } },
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
    const { requests, fetch } = recorder({ CreateDraft: fixture("draft-created") });
    const { ctx, lines } = context(fetch);
    await target.publish(ctx, { dir, ...handle }, settings(extra));
    const variables = requests[0]?.body.variables as
      | { input: { coverImageOptions?: { coverImageURL?: string } } }
      | undefined;
    const options = variables?.input.coverImageOptions;
    return { cover: options?.coverImageURL, lines, requests };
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
      expect(ops(requests)).toEqual(["CreateDraft"]);
    }
  });

  it("an explicit cover_image wins", async () => {
    const { cover } = await send(
      { images: fromRelease },
      { cover_image: "https://cdn.pebble.example.com/cover.png" },
    );
    expect(cover).toBe("https://cdn.pebble.example.com/cover.png");
  });

  it("no address: no cover image, and the reason is said", async () => {
    const why = "The Release is still a draft, and a draft's assets have no public address.";
    const { cover, lines } = await send({ images: { from: "release", urls: {}, missing: why } });
    expect(cover).toBeUndefined();
    expect(lines).toContain(`hashnode: the draft gets no cover image. ${why}`);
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
