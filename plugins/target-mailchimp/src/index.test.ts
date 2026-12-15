// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishTargets, TargetError, writeBundle } from "@justshipped/core";
import { Config, type Ctx, PartlyPublishedError, type ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createMailchimpTarget, neutralizeHtml, neutralizeText } from "./index";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));

const CAMPAIGN = "b03bfc273a";
const LIST = "57afe96172";
const ORIGIN = "https://us6.api.mailchimp.com";
const EMAIL =
  "## Pebble 1.2.0\n\n- **Streak reminders**: a nudge before a streak ends.\n- **Dark mode**: easier at night.\n\nBug fixes and performance improvements.\n\n[Read more](<https://pebble.example.com/releases/1.2.0>)\n";
const target = createMailchimpTarget();
const base = { list_id: LIST, from_name: "Pebble", reply_to: "news@pebble.example.com" };
const settings = (extra: Record<string, unknown> = {}) =>
  target.settings.parse({ ...base, ...extra });

/** A throwaway key made for each run, with the data center suffix Mailchimp keys end in. */
const KEY = `test${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("")}-us6`;
const AUTH = `Basic ${btoa(`justshipped:${KEY}`)}`;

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
      const { httpStatus, body } = answer as { httpStatus: number; body: unknown };
      return Response.json(body, { status: httpStatus });
    }
    return Response.json(answer);
  }) as typeof globalThis.fetch;
  return { requests, fetch };
}

let dir: string;

function context(fetch: typeof globalThis.fetch, env: Record<string, string | undefined> = {}) {
  const lines: string[] = [];
  const log = (message: string) => void lines.push(message);
  const vars: Record<string, string | undefined> = { MAILCHIMP_API_KEY: KEY, ...env };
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

const CREATE = "POST /3.0/campaigns";
const READ = `GET /3.0/campaigns/${CAMPAIGN}`;
const UPDATE = `PATCH /3.0/campaigns/${CAMPAIGN}`;
const CONTENT = `PUT /3.0/campaigns/${CAMPAIGN}/content`;
const calls = (requests: Sent[]) => requests.map((r) => `${r.method} ${r.url.pathname}`);
const EDITOR = "https://us6.admin.mailchimp.com/campaigns/edit?id=1234567";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-mailchimp-"));
  await bundle();
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function checkRequest(sent: Sent): void {
  expect(sent.url.origin).toBe(ORIGIN);
  expect(sent.url.search).toBe("");
  expect(sent.redirect).toBe("error");
  expect(sent.headers.get("authorization")).toBe(AUTH);
}

describe("mailchimp target", () => {
  it("creates a regular campaign, sets its content, and never sends, schedules or tests it", async () => {
    const { requests, fetch } = recorder({
      [CREATE]: fixture("campaign-created"),
      [CONTENT]: fixture("content-set"),
    });
    const { ctx, lines } = context(fetch);
    const result = await target.publish(ctx, { dir }, settings());
    expect(calls(requests)).toEqual([CREATE, CONTENT]);
    for (const sent of requests) checkRequest(sent);
    expect(requests[0]?.body).toEqual({
      type: "regular",
      recipients: { list_id: LIST },
      settings: {
        subject_line: "Pebble 1.2.0",
        title: "Pebble 1.2.0",
        from_name: "Pebble",
        reply_to: "news@pebble.example.com",
      },
    });
    const content = requests[1]?.body as { html: string; plain_text: string };
    expect(Object.keys(content).sort()).toEqual(["html", "plain_text"]);
    expect(content.html).toContain("<h2>Pebble 1.2.0</h2>");
    expect(content.html).toContain("<strong>Streak reminders</strong>");
    expect(content.plain_text).toContain("- Dark mode: easier at night.");
    expect(result).toEqual({
      links: [{ label: "Mailchimp draft campaign", url: EDITOR }],
      ids: { campaign: CAMPAIGN },
    });
    expect(lines.join("\n")).not.toContain(KEY);
  });

  it("takes the data center from server over the key's suffix", async () => {
    const { requests, fetch } = recorder({
      [CREATE]: fixture("campaign-created"),
      [CONTENT]: fixture("content-set"),
    });
    const { ctx } = context(fetch, { MAILCHIMP_API_KEY: "testkeywithoutsuffix" });
    const result = await target.publish(ctx, { dir }, settings({ server: "us21" }));
    expect(requests.every((sent) => sent.url.origin === "https://us21.api.mailchimp.com")).toBe(
      true,
    );
    expect(result.links[0]?.url).toBe("https://us21.admin.mailchimp.com/campaigns/edit?id=1234567");
  });

  it("fails on a key with no data center, naming the variable and not the key", async () => {
    const { requests, fetch } = recorder({});
    const { ctx } = context(fetch, { MAILCHIMP_API_KEY: "testkey-evil.example.com/x" });
    const error = await target.publish(ctx, { dir }, settings()).catch((e: Error) => e);
    expect((error as Error).message).toBe(
      "Mailchimp: MAILCHIMP_API_KEY has no data center suffix (such as -us6); set server",
    );
    expect(requests).toEqual([]);
  });

  it("drops raw HTML and leaves no merge tag Mailchimp would fill", async () => {
    await bundle("## Pebble 1.2.0\n\n<img src=x onerror=alert(1)>\n\nHi *|EMAIL|* there.\n");
    const { requests, fetch } = recorder({
      [CREATE]: fixture("campaign-created"),
      [CONTENT]: fixture("content-set"),
    });
    const { ctx } = context(fetch);
    await target.publish(ctx, { dir }, settings());
    const content = requests[1]?.body as { html: string; plain_text: string };
    expect(content.html).not.toContain("onerror");
    expect(content.html).not.toContain("*|");
    expect(content.plain_text).not.toContain("*|");
    expect(content.plain_text).not.toContain("|*");
  });

  it("links the header image from image_base_url, and uploads nothing", async () => {
    await bundle(EMAIL, ["images/feature-card-newsletter.png"]);
    const { requests, fetch } = recorder({
      [CREATE]: fixture("campaign-created"),
      [CONTENT]: fixture("content-set"),
    });
    const { ctx } = context(fetch);
    await target.publish(
      ctx,
      { dir },
      settings({ image_base_url: "https://pebble.example.com/releases/1.2.0" }),
    );
    expect(calls(requests)).toEqual([CREATE, CONTENT]);
    expect(String(requests[1]?.body?.html)).toMatch(
      /^<p><img src="https:\/\/pebble\.example\.com\/releases\/1\.2\.0\/images\/feature-card-newsletter\.png"/,
    );
  });

  it("updates its own draft on a re-run", async () => {
    const { requests, fetch } = recorder({
      [READ]: fixture("campaign-draft"),
      [UPDATE]: fixture("campaign-updated"),
      [CONTENT]: fixture("content-set"),
    });
    const { ctx } = context(fetch);
    const result = await target.publish(
      ctx,
      { dir },
      settings({ existing: { campaign: CAMPAIGN } }),
    );
    expect(calls(requests)).toEqual([READ, UPDATE, CONTENT]);
    for (const sent of requests) checkRequest(sent);
    expect(requests[1]?.body).toEqual({
      recipients: { list_id: LIST },
      settings: {
        subject_line: "Pebble 1.2.0",
        title: "Pebble 1.2.0",
        from_name: "Pebble",
        reply_to: "news@pebble.example.com",
      },
    });
    expect(result).toEqual({
      links: [{ label: "Mailchimp draft campaign", url: EDITOR }],
      ids: { campaign: CAMPAIGN },
    });
  });

  it.each(["sent", "scheduled", "sending"])(
    "leaves a %s campaign alone, with a warning",
    async (name) => {
      const { requests, fetch } = recorder({ [READ]: fixture(`campaign-${name}`) });
      const { ctx, lines } = context(fetch);
      const result = await target.publish(
        ctx,
        { dir },
        settings({ existing: { campaign: CAMPAIGN } }),
      );
      expect(calls(requests)).toEqual([READ]);
      expect(lines.some((line) => line.includes("no longer a draft"))).toBe(true);
      expect(result.ids).toEqual({ campaign: CAMPAIGN });
    },
  );

  it("makes a new draft when the earlier one is gone", async () => {
    const { requests, fetch } = recorder({
      [READ]: { httpStatus: 404, body: fixture("error-not-found") },
      [CREATE]: fixture("campaign-created"),
      [CONTENT]: fixture("content-set"),
    });
    const { ctx, lines } = context(fetch);
    await target.publish(ctx, { dir }, settings({ existing: { campaign: CAMPAIGN } }));
    expect(calls(requests)).toEqual([READ, CREATE, CONTENT]);
    expect(lines.some((line) => line.includes("is gone"))).toBe(true);
  });

  it("stops before the content when Mailchimp saves the campaign as anything but a draft", async () => {
    const { requests, fetch } = recorder({ [CREATE]: fixture("campaign-sent") });
    const { ctx } = context(fetch);
    await expect(target.publish(ctx, { dir }, settings())).rejects.toThrow(/not as a draft/);
    expect(calls(requests)).toEqual([CREATE]);
  });

  it("names the method, path and status in an error, never the key or the body", async () => {
    const { fetch } = recorder({
      [CREATE]: { httpStatus: 401, body: fixture("error-unauthorized") },
    });
    const { ctx } = context(fetch);
    const error = await target.publish(ctx, { dir }, settings()).catch((e: Error) => e);
    expect((error as Error).message).toBe(
      "Mailchimp POST /3.0/campaigns answered 401: check the API key and its data center",
    );
    expect((error as Error).message).not.toContain(KEY);
  });

  it("keeps and names a new draft whose content failed, and the next run updates that draft", async () => {
    const first = recorder({
      [CREATE]: fixture("campaign-created"),
      [CONTENT]: { httpStatus: 500, body: {} },
    });
    const error = await target
      .publish(context(first.fetch).ctx, { dir }, settings())
      .catch((e: Error) => e);
    expect(error).toBeInstanceOf(PartlyPublishedError);
    expect((error as Error).message).toContain(`draft campaign ${CAMPAIGN} (${EDITOR})`);
    expect((error as Error).message).toContain(`existing.campaign: ${CAMPAIGN}`);
    expect((error as Error).message).not.toContain(KEY);
    expect((error as PartlyPublishedError).made.ids).toEqual({ campaign: CAMPAIGN });
    expect(calls(first.requests)).toEqual([CREATE, CONTENT]);
  });

  it("through publish, records the draft whose content failed, so the next run updates it", async () => {
    const run = (fetch: typeof globalThis.fetch) =>
      publishTargets({
        dir,
        config: Config.parse({ targets: [{ plugin: "mailchimp", ...base }] }),
        configFile: "justshipped.config.yaml",
        targets: [target],
        plan: false,
        ctx: context(fetch).ctx,
        now: () => new Date("2026-12-05T12:00:00.000Z"),
      });
    const first = recorder({
      [CREATE]: fixture("campaign-created"),
      [CONTENT]: { httpStatus: 500, body: {} },
    });
    await expect(run(first.fetch)).rejects.toBeInstanceOf(TargetError);
    const published = JSON.parse(await readFile(join(dir, "published.json"), "utf8"));
    expect(published.targets.mailchimp.ids).toEqual({ campaign: CAMPAIGN });

    const second = recorder({
      [READ]: fixture("campaign-draft"),
      [UPDATE]: fixture("campaign-updated"),
      [CONTENT]: fixture("content-set"),
    });
    await run(second.fetch);
    expect(calls(second.requests)).toEqual([READ, UPDATE, CONTENT]);
  });

  it("an update whose content fails is a plain error: its id is already recorded", async () => {
    const { fetch } = recorder({
      [READ]: fixture("campaign-draft"),
      [UPDATE]: fixture("campaign-updated"),
      [CONTENT]: { httpStatus: 500, body: {} },
    });
    const error = await target
      .publish(context(fetch).ctx, { dir }, settings({ existing: { campaign: CAMPAIGN } }))
      .catch((e: Error) => e);
    expect(error).not.toBeInstanceOf(PartlyPublishedError);
    expect((error as Error).message).toBe(
      `Mailchimp PUT /3.0/campaigns/${CAMPAIGN}/content answered 500`,
    );
  });

  it("asks for the key by its variable's name", async () => {
    const { requests, fetch } = recorder({});
    const { ctx } = context(fetch, { MAILCHIMP_API_KEY: undefined });
    await expect(target.publish(ctx, { dir }, settings())).rejects.toThrow(
      "Mailchimp: set the MAILCHIMP_API_KEY environment variable",
    );
    expect(requests).toEqual([]);
  });

  it("plans without sending anything", async () => {
    const { requests, fetch } = recorder({});
    const { ctx } = context(fetch);
    const plan = await target.plan(ctx, { dir }, settings());
    expect(requests).toEqual([]);
    expect(plan.actions).toEqual([`create a draft campaign "Pebble 1.2.0" for audience ${LIST}`]);
  });

  it("checks its settings", () => {
    const parse = (extra: Record<string, unknown>) =>
      target.settings.safeParse({ ...base, ...extra });
    expect(parse({}).success).toBe(true);
    expect(target.settings.safeParse({}).success).toBe(false);
    expect(parse({ server: "evil.example.com/" }).success).toBe(false);
    expect(parse({ server: "us6" }).success).toBe(true);
    expect(parse({ list_id: "../lists" }).success).toBe(false);
    expect(parse({ existing: { campaign: "x/actions/send" } }).success).toBe(false);
    expect(parse({ from_name: "Pebble\r\nBcc: x" }).success).toBe(false);
  });

  it("neutralizes merge tags in HTML and text", () => {
    expect(neutralizeHtml("<p>*|UNSUB|*</p>")).toBe("<p>*&#124;UNSUB&#124;*</p>");
    expect(neutralizeText("*|FNAME|* and a | b")).toBe("* |FNAME| * and a | b");
  });
});

describe("drafts to the people who asked", () => {
  const person = {
    key: "k1a2b3c4d5e6",
    to: "dana@pebble-customer.example.com",
    name: "Dana Reyes",
    subject: "Share a streak with a friend: now in Pebble 1.2.0",
    text: "Hi Dana Reyes,\n\nYou asked for this *|FNAME|*.\n",
    html: "<p>Hi Dana Reyes,</p>\n<p>You asked for this *|FNAME|*.</p>\n",
  };
  const on = () => settings({ requesters: true });

  it("saves a draft campaign narrowed to the person's address, and never sends", async () => {
    const { requests, fetch } = recorder({
      [CREATE]: fixture("campaign-created"),
      [CONTENT]: fixture("content-set"),
    });
    const { ctx, lines } = context(fetch);
    const made = await target.requesterDrafts?.(ctx, { drafts: [person], existing: {} }, on());
    expect(made).toEqual({ links: [], ids: { [person.key]: CAMPAIGN } });
    expect(calls(requests)).toEqual([CREATE, CONTENT]);
    expect(requests[0]?.body).toEqual({
      type: "regular",
      recipients: {
        list_id: LIST,
        segment_opts: {
          match: "all",
          conditions: [
            { condition_type: "EmailAddress", field: "EMAIL", op: "is", value: person.to },
          ],
        },
      },
      settings: {
        subject_line: person.subject,
        title: person.subject,
        from_name: "Pebble",
        reply_to: "news@pebble.example.com",
      },
    });
    expect(String(requests[1]?.body?.html)).not.toContain("|");
    expect(requests.some((r) => r.url.pathname.includes("/actions/"))).toBe(false);
    for (const sent of requests) checkRequest(sent);
    expect(lines.join("\n")).not.toContain(person.to);
  });

  it("updates a draft on a re-run, and leaves one that is no longer a draft", async () => {
    const draft = recorder({
      [READ]: fixture("campaign-draft"),
      [UPDATE]: fixture("campaign-updated"),
      [CONTENT]: fixture("content-set"),
    });
    await target.requesterDrafts?.(
      context(draft.fetch).ctx,
      { drafts: [person], existing: { [person.key]: CAMPAIGN } },
      on(),
    );
    expect(calls(draft.requests)).toEqual([READ, UPDATE, CONTENT]);
    expect(draft.requests[1]?.body).not.toHaveProperty("type");

    const sent = recorder({ [READ]: fixture("campaign-sent") });
    const run = context(sent.fetch);
    const kept = await target.requesterDrafts?.(
      run.ctx,
      { drafts: [person], existing: { [person.key]: CAMPAIGN } },
      on(),
    );
    expect(calls(sent.requests)).toEqual([READ]);
    expect(kept?.ids).toEqual({ [person.key]: CAMPAIGN });
    expect(run.lines.join("\n")).toMatch(/no longer a draft/);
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
    const { requests, fetch } = recorder({
      [CREATE]: fixture("campaign-created"),
      [CONTENT]: fixture("content-set"),
    });
    const { ctx, lines } = context(fetch);
    await target.publish(ctx, { dir, ...handle }, settings(extra));
    return { html: String(requests[1]?.body?.html), lines, requests };
  };

  it("none: no image, and the warning names both settings", async () => {
    const { html, lines } = await send({});
    expect(html).not.toContain("<img");
    const warning = lines.find((line) => line.includes("gets no header image")) ?? "";
    expect(warning).toContain("outputs.images.public");
    expect(warning).toContain("image_base_url");
  });

  it("release and site: the address the host handed over heads the draft", async () => {
    for (const images of [fromRelease, fromSite]) {
      const { html, lines, requests } = await send({ images });
      expect(html.startsWith(`<p><img src="${images.urls[HEADER]}"`)).toBe(true);
      expect(lines.some((line) => line.includes("no header image"))).toBe(false);
      expect(calls(requests)).toEqual([CREATE, CONTENT]);
    }
  });

  it("an explicit image_base_url wins", async () => {
    const { html } = await send(
      { images: fromSite },
      { image_base_url: "https://cdn.pebble.example.com/1.2.0" },
    );
    expect(html.startsWith(`<p><img src="https://cdn.pebble.example.com/1.2.0/${HEADER}"`)).toBe(
      true,
    );
  });

  it("no address: no image, and the reason is said", async () => {
    const why = "The Release is still a draft, and a draft's assets have no public address.";
    const { html, lines } = await send({ images: { from: "release", urls: {}, missing: why } });
    expect(html).not.toContain("<img");
    expect(lines).toContain(`mailchimp: the campaign gets no header image. ${why}`);
  });
});
