// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundle } from "@justshipped/core";
import type { Ctx, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createResendTarget, neutralizeHtml, neutralizeText, RESEND_API } from "./index";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));

const BROADCAST = "4f1c2b7e-9a3d-4e5f-8b6a-1c2d3e4f5a6b";
const SEGMENT = "78261eea-8f8b-4381-83c6-79fa7120f1cf";
const EMAIL =
  "## Pebble 1.2.0\n\n- **Streak reminders**: a nudge before a streak ends.\n- **Dark mode**: easier at night.\n\nBug fixes and performance improvements.\n\n[Read more](<https://pebble.example.com/releases/1.2.0>)\n";
const target = createResendTarget();
const base = { segment_id: SEGMENT, from: "Pebble <news@pebble.example.com>" };
const settings = (extra: Record<string, unknown> = {}) =>
  target.settings.parse({ ...base, ...extra });

/** A throwaway key made for each run: no real key is ever needed. */
const KEY = `test-${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;

interface Sent {
  method: string;
  url: URL;
  headers: Headers;
  redirect: RequestInit["redirect"];
  body: Record<string, unknown> | undefined;
}

type Answer = unknown | { httpStatus: number; body: unknown };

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
    if (typeof answer === "object" && answer !== null && "httpStatus" in answer) {
      const { httpStatus: status, body } = answer as { httpStatus: number; body: unknown };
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
  const vars: Record<string, string | undefined> = { RESEND_API_KEY: KEY, ...env };
  const ctx: Ctx = {
    cwd: dir,
    fetch,
    env: (name) => vars[name],
    signal: new AbortController().signal,
    logger: { debug: log, info: log, warn: log, error: log },
  };
  return { ctx, lines };
}

async function bundle(email: string | null = EMAIL, images: string[] = []): Promise<void> {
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
      ...(email === null ? {} : { email: { path: "email.md", images } }),
      social: [],
      images: [],
    },
    fileHashes: {},
    overrides: [],
  };
  const files: Record<string, string> = { "changelog.md": "## New\n\n- Streak reminders\n" };
  if (email !== null) files["email.md"] = email;
  await writeBundle(dir, release, files);
}

const CREATE = "POST /broadcasts";
const READ = `GET /broadcasts/${BROADCAST}`;
const UPDATE = `PATCH /broadcasts/${BROADCAST}`;
const calls = (requests: Sent[]) => requests.map((r) => `${r.method} ${r.url.pathname}`);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-resend-"));
  await bundle();
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function checkRequest(sent: Sent): void {
  expect(sent.url.origin).toBe(RESEND_API);
  expect(sent.url.search).toBe("");
  expect(sent.redirect).toBe("error");
  expect(sent.headers.get("authorization")).toBe(`Bearer ${KEY}`);
}

describe("resend target", () => {
  it("creates a draft broadcast from email.md, with HTML and a text part, and never sends it", async () => {
    const { requests, fetch } = recorder({ [CREATE]: fixture("broadcast-created") });
    const { ctx, lines } = context(fetch);
    const result = await target.publish(
      ctx,
      { dir },
      settings({ reply_to: "help@pebble.example.com" }),
    );
    expect(calls(requests)).toEqual([CREATE]);
    const [sent] = requests as [Sent];
    checkRequest(sent);
    expect(Object.keys(sent.body ?? {}).sort()).toEqual(
      ["from", "html", "name", "reply_to", "segment_id", "subject", "text"].sort(),
    );
    expect(sent.body).toMatchObject({
      segment_id: SEGMENT,
      from: "Pebble <news@pebble.example.com>",
      subject: "Pebble 1.2.0",
      name: "Pebble 1.2.0",
      reply_to: "help@pebble.example.com",
    });
    expect(sent.body?.html).toContain("<h2>Pebble 1.2.0</h2>");
    expect(sent.body?.html).toContain("<strong>Streak reminders</strong>");
    expect(sent.body?.html).toContain('<a href="https://pebble.example.com/releases/1.2.0">');
    expect(sent.body?.text).toContain("- Streak reminders: a nudge before a streak ends.");
    expect(sent.body?.text).toContain("Read more (https://pebble.example.com/releases/1.2.0)");
    expect(sent.body).not.toHaveProperty("send");
    expect(sent.body).not.toHaveProperty("scheduled_at");
    expect(result).toEqual({
      links: [
        { label: "Resend draft broadcast", url: `https://resend.com/broadcasts/${BROADCAST}` },
      ],
      ids: { broadcast: BROADCAST },
    });
    expect(lines.join("\n")).not.toContain(KEY);
  });

  it("takes the subject from the setting, and audience_id as the older name for segment_id", async () => {
    const { requests, fetch } = recorder({ [CREATE]: fixture("broadcast-created") });
    const { ctx } = context(fetch);
    await target.publish(
      ctx,
      { dir },
      target.settings.parse({
        audience_id: SEGMENT,
        from: "news@pebble.example.com",
        subject: "What's new in Pebble",
      }),
    );
    expect(requests[0]?.body).toMatchObject({
      segment_id: SEGMENT,
      subject: "What's new in Pebble",
      from: "news@pebble.example.com",
    });
  });

  it("drops raw HTML and unsafe links, and leaves no placeholder Resend would fill", async () => {
    await bundle(
      "## Pebble 1.2.0\n\n<script>alert(1)</script>\n\nHi {{{contact.email}}} and [x](javascript:alert(1)).\n",
    );
    const { requests, fetch } = recorder({ [CREATE]: fixture("broadcast-created") });
    const { ctx } = context(fetch);
    await target.publish(ctx, { dir }, settings());
    const body = requests[0]?.body as { html: string; text: string };
    expect(body.html).not.toContain("<script");
    expect(body.html).not.toContain("javascript:");
    expect(body.html).not.toContain("{");
    expect(body.html).toContain("&#123;&#123;&#123;contact.email&#125;&#125;&#125;");
    expect(body.text).not.toContain("{{");
    expect(body.text).not.toContain("<script");
  });

  it("links the header image from image_base_url, and uploads nothing", async () => {
    await bundle(EMAIL, ["images/feature-card-newsletter.png"]);
    const { requests, fetch } = recorder({ [CREATE]: fixture("broadcast-created") });
    const { ctx } = context(fetch);
    await target.publish(
      ctx,
      { dir },
      settings({ image_base_url: "https://pebble.example.com/releases/1.2.0/" }),
    );
    expect(calls(requests)).toEqual([CREATE]);
    expect(requests[0]?.body?.html).toMatch(
      /^<p><img src="https:\/\/pebble\.example\.com\/releases\/1\.2\.0\/images\/feature-card-newsletter\.png" alt="Pebble 1\.2\.0"/,
    );
  });

  it("warns and sends no image without image_base_url", async () => {
    await bundle(EMAIL, ["images/feature-card-newsletter.png"]);
    const { requests, fetch } = recorder({ [CREATE]: fixture("broadcast-created") });
    const { ctx, lines } = context(fetch);
    await target.publish(ctx, { dir }, settings());
    expect(requests[0]?.body?.html).not.toContain("<img");
    expect(
      lines.some(
        (line) =>
          line.includes("gets no header image") &&
          line.includes("outputs.images.public") &&
          line.includes("image_base_url"),
      ),
    ).toBe(true);
  });

  it("updates its own draft on a re-run", async () => {
    const { requests, fetch } = recorder({
      [READ]: fixture("broadcast-draft"),
      [UPDATE]: fixture("broadcast-updated"),
    });
    const { ctx } = context(fetch);
    const result = await target.publish(
      ctx,
      { dir },
      settings({ existing: { broadcast: BROADCAST } }),
    );
    expect(calls(requests)).toEqual([READ, UPDATE]);
    for (const sent of requests) checkRequest(sent);
    expect(requests[1]?.body).toMatchObject({ segment_id: SEGMENT, subject: "Pebble 1.2.0" });
    expect(requests[1]?.body).not.toHaveProperty("send");
    expect(result.ids).toEqual({ broadcast: BROADCAST });
  });

  it.each(["sent", "queued", "scheduled"])(
    "leaves a %s broadcast alone, with a warning",
    async (status) => {
      const { requests, fetch } = recorder({ [READ]: fixture(`broadcast-${status}`) });
      const { ctx, lines } = context(fetch);
      const result = await target.publish(
        ctx,
        { dir },
        settings({ existing: { broadcast: BROADCAST } }),
      );
      expect(calls(requests)).toEqual([READ]);
      expect(lines.some((line) => line.includes(`is ${status}, no longer a draft`))).toBe(true);
      expect(result.ids).toEqual({ broadcast: BROADCAST });
    },
  );

  it("makes a new draft when the earlier one is gone", async () => {
    const { requests, fetch } = recorder({
      [READ]: { httpStatus: 404, body: fixture("error-not-found") },
      [CREATE]: fixture("broadcast-created"),
    });
    const { ctx, lines } = context(fetch);
    await target.publish(ctx, { dir }, settings({ existing: { broadcast: BROADCAST } }));
    expect(calls(requests)).toEqual([READ, CREATE]);
    expect(lines.some((line) => line.includes("is gone"))).toBe(true);
  });

  it("names the method, path and status in an error, never the key or the body", async () => {
    const { fetch } = recorder({
      [CREATE]: { httpStatus: 401, body: fixture("error-unauthorized") },
    });
    const { ctx } = context(fetch);
    const error = await target.publish(ctx, { dir }, settings()).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "Resend POST /broadcasts answered 401: check the API key",
    );
    expect((error as Error).message).not.toContain(KEY);
    expect((error as Error).message).not.toContain("invalid");
  });

  it("asks for the key by its variable's name", async () => {
    const { requests, fetch } = recorder({});
    const { ctx } = context(fetch, { RESEND_API_KEY: undefined });
    await expect(target.publish(ctx, { dir }, settings())).rejects.toThrow(
      "Resend: set the RESEND_API_KEY environment variable",
    );
    expect(requests).toEqual([]);
  });

  it("fails without a newsletter snippet in the bundle", async () => {
    await bundle(null);
    const { fetch } = recorder({});
    const { ctx } = context(fetch);
    await expect(target.publish(ctx, { dir }, settings())).rejects.toThrow(/outputs\.email/);
  });

  it("plans without sending anything", async () => {
    await bundle(EMAIL, ["images/feature-card-newsletter.png"]);
    const { requests, fetch } = recorder({});
    const { ctx } = context(fetch, { RESEND_API_KEY: undefined });
    const plan = await target.plan(ctx, { dir }, settings({ existing: { broadcast: BROADCAST } }));
    expect(requests).toEqual([]);
    expect(plan.actions).toEqual([
      `update draft broadcast ${BROADCAST} ("Pebble 1.2.0"), unless it is no longer a draft`,
      "the broadcast gets no header image. No public address for images/feature-card-newsletter.png: set outputs.images.public to release or site, or image_base_url on this target.",
      "set the RESEND_API_KEY environment variable before publishing",
    ]);
  });

  it("checks its settings", () => {
    const parse = (extra: Record<string, unknown>) =>
      target.settings.safeParse({ ...base, ...extra });
    expect(parse({}).success).toBe(true);
    expect(target.settings.safeParse({ from: base.from }).success).toBe(false);
    expect(parse({ audience_id: "other" }).success).toBe(false);
    expect(parse({ from: "Pebble\r\nBcc: x@example.com <news@pebble.example.com>" }).success).toBe(
      false,
    );
    expect(parse({ subject: "Pebble\nBcc: x" }).success).toBe(false);
    expect(parse({ api_key_env: "not a name" }).success).toBe(false);
    expect(parse({ image_base_url: "http://pebble.example.com" }).success).toBe(false);
    expect(parse({ image_base_url: "https://user:pw@pebble.example.com" }).success).toBe(false);
    expect(parse({ existing: { broadcast: "../../domains" } }).success).toBe(false);
    expect(parse({ reply_to: "not an address" }).success).toBe(false);
  });

  it("neutralizes placeholders in HTML and text", () => {
    expect(neutralizeHtml('<a href="https://x.example/{a}">{{b}}</a>')).toBe(
      '<a href="https://x.example/&#123;a&#125;">&#123;&#123;b&#125;&#125;</a>',
    );
    expect(neutralizeText("{{{contact.email}}} {one}")).toBe("{ { {contact.email} } } {one}");
  });
});

describe("drafts to the people who asked", () => {
  const INBOX = "pebble-inbox-1";
  const DRAFT = "b1f0c3a2-7d4e-4f5a-9b6c-0d1e2f3a4b5c";
  const person = {
    key: "k1a2b3c4d5e6",
    to: "dana@pebble-customer.example.com",
    name: "Dana Reyes",
    subject: "Share a streak with a friend: now in Pebble 1.2.0",
    text: "Hi Dana Reyes,\n\nYou asked for this {{{contact.first_name}}}.\n",
    html: "<p>Hi Dana Reyes,</p>\n<p>You asked for this {{{contact.first_name}}}.</p>\n",
  };
  const withInbox = () => settings({ requesters: true, inbox_id: INBOX });

  it("needs inbox_id when requesters is on", () => {
    expect(() => settings({ requesters: true })).toThrow(/inbox_id/);
    expect(() => settings({ requesters: true, inbox_id: "../x" })).toThrow();
  });

  it("saves one draft per person in the inbox, addressed to them, and never sends", async () => {
    const { requests, fetch } = recorder({ [`POST /inboxes/${INBOX}/drafts`]: { id: DRAFT } });
    const { ctx, lines } = context(fetch);
    const made = await target.requesterDrafts?.(
      ctx,
      { drafts: [person], existing: {} },
      withInbox(),
    );
    expect(made).toEqual({ links: [], ids: { [person.key]: DRAFT } });
    expect(calls(requests)).toEqual([`POST /inboxes/${INBOX}/drafts`]);
    const body = requests[0]?.body ?? {};
    expect(Object.keys(body).sort()).toEqual(["html", "subject", "text", "to"]);
    expect(body.to).toEqual([person.to]);
    // Personalization tags are neutralized, as in the newsletter.
    expect(String(body.html)).not.toContain("{");
    expect(String(body.text)).not.toContain("{{");
    expect(requests[0]?.redirect).toBe("error");
    expect(requests.every((r) => r.url.origin === RESEND_API)).toBe(true);
    expect(requests.some((r) => /send/.test(r.url.pathname))).toBe(false);
    // The address is never logged.
    expect(lines.join("\n")).not.toContain(person.to);
  });

  it("updates a draft on a re-run, and leaves one a person sent as it is", async () => {
    const path = `/inboxes/${INBOX}/drafts/${DRAFT}`;
    const draft = recorder({
      [`GET ${path}`]: { id: DRAFT, email_id: null },
      [`PATCH ${path}`]: { id: DRAFT },
    });
    const made = await target.requesterDrafts?.(
      context(draft.fetch).ctx,
      { drafts: [person], existing: { [person.key]: DRAFT } },
      withInbox(),
    );
    expect(calls(draft.requests)).toEqual([`GET ${path}`, `PATCH ${path}`]);
    expect(made?.ids).toEqual({ [person.key]: DRAFT });

    const sent = recorder({ [`GET ${path}`]: { id: DRAFT, email_id: "e-1" } });
    const run = context(sent.fetch);
    const kept = await target.requesterDrafts?.(
      run.ctx,
      { drafts: [person], existing: { [person.key]: DRAFT } },
      withInbox(),
    );
    expect(calls(sent.requests)).toEqual([`GET ${path}`]);
    expect(kept?.ids).toEqual({ [person.key]: DRAFT });
    expect(run.lines.join("\n")).toMatch(/already sent/);

    const gone = recorder({
      [`GET ${path}`]: { httpStatus: 404, body: {} },
      [`POST /inboxes/${INBOX}/drafts`]: { id: "c2" },
    });
    const again = await target.requesterDrafts?.(
      context(gone.fetch).ctx,
      { drafts: [person], existing: { [person.key]: DRAFT } },
      withInbox(),
    );
    expect(again?.ids).toEqual({ [person.key]: "c2" });
  });

  it("names the path and status, never the address, when Resend refuses", async () => {
    const { fetch } = recorder({
      [`POST /inboxes/${INBOX}/drafts`]: { httpStatus: 422, body: { message: person.to } },
    });
    const error = await target
      .requesterDrafts?.(context(fetch).ctx, { drafts: [person], existing: {} }, withInbox())
      .catch((caught: unknown) => caught);
    expect(String(error)).toMatch(/POST \/inboxes\/pebble-inbox-1\/drafts answered 422/);
    expect(String(error)).not.toContain(person.to);
  });
});

describe("the header image's public address", () => {
  const HEADER = "images/feature-card-newsletter.png";
  const fromRelease = {
    from: "release" as const,
    urls: {
      [HEADER]:
        "https://github.com/example/pebble/releases/download/v1.2.0/images-feature-card-newsletter.png",
    },
  };
  const fromSite = {
    from: "site" as const,
    pending: true,
    urls: {
      [HEADER]: "https://pebble.example.com/releases/1.2.0/images/feature-card-newsletter.png",
    },
  };
  const send = async (handle: object, extra: Record<string, unknown> = {}) => {
    await bundle(EMAIL, [HEADER]);
    const { requests, fetch } = recorder({ [CREATE]: fixture("broadcast-created") });
    const { ctx, lines } = context(fetch);
    await target.publish(ctx, { dir, ...handle }, settings(extra));
    return { html: String(requests[0]?.body?.html), lines, requests };
  };

  it("release and site: the address the host handed over heads the draft", async () => {
    for (const images of [fromRelease, fromSite]) {
      const { html, lines, requests } = await send({ images });
      expect(html.startsWith(`<p><img src="${images.urls[HEADER]}"`)).toBe(true);
      expect(lines.some((line) => line.includes("no header image"))).toBe(false);
      // The image is linked, never fetched.
      expect(calls(requests)).toEqual([CREATE]);
    }
  });

  it("an explicit image_base_url wins", async () => {
    const { html } = await send(
      { images: fromRelease },
      { image_base_url: "https://cdn.pebble.example.com/1.2.0" },
    );
    expect(html.startsWith(`<p><img src="https://cdn.pebble.example.com/1.2.0/${HEADER}"`)).toBe(
      true,
    );
  });

  it("no address: no image, and the reason is said", async () => {
    const why =
      "The repository is not public, so its Release assets cannot be loaded without a login.";
    const { html, lines } = await send({ images: { from: "release", urls: {}, missing: why } });
    expect(html).not.toContain("<img");
    expect(lines).toContain(`resend: the broadcast gets no header image. ${why}`);
  });

  it("a plan says when the image waits for the site", async () => {
    await bundle(EMAIL, [HEADER]);
    const { ctx } = context(recorder({}).fetch);
    const plan = await target.plan(ctx, { dir, images: fromSite }, settings());
    expect(plan.actions).toContain(
      "the broadcast's header image is linked from the changelog site and loads once the site is built and deployed with this release",
    );
  });
});
