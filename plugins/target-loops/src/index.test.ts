// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishTargets, TargetError, writeBundle } from "@justshipped/core";
import { Config, type Ctx, PartlyPublishedError, type ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLoopsTarget, LOOPS_API } from "./index";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));

const CAMPAIGN = "clc4m6n8p0q2r4s6t8u0v2x4";
const MESSAGE = "cle5f7g9h1i3j5k7l9m1n3p5";
const EMAIL =
  "## Pebble 1.2.0\n\n- **Streak reminders**: a nudge before a streak ends.\n- **Dark mode**: easier at night.\n\nBug fixes and performance improvements.\n\n[Read more](<https://pebble.example.com/releases/1.2.0>)\n";
const LMX =
  '<H2>Pebble 1.2.0</H2>\n<UnorderedList><ListItem><Strong>Streak reminders</Strong>: a nudge before a streak ends.</ListItem><ListItem><Strong>Dark mode</Strong>: easier at night.</ListItem></UnorderedList>\n<Paragraph>Bug fixes and performance improvements.</Paragraph>\n<Paragraph><Link href="https://pebble.example.com/releases/1.2.0">Read more</Link></Paragraph>';
const target = createLoopsTarget();
const settings = (extra: Record<string, unknown> = {}) => target.settings.parse(extra);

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
  const vars: Record<string, string | undefined> = { LOOPS_API_KEY: KEY, ...env };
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

const CREATE = "POST /api/v1/campaigns";
const READ = `GET /api/v1/campaigns/${CAMPAIGN}`;
const READ_MESSAGE = `GET /api/v1/email-messages/${MESSAGE}`;
const WRITE_MESSAGE = `POST /api/v1/email-messages/${MESSAGE}`;
const calls = (requests: Sent[]) => requests.map((r) => `${r.method} ${r.url.pathname}`);
const LINK = { label: "Loops draft campaign", url: `${LOOPS_API}/campaigns/${CAMPAIGN}` };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-loops-"));
  await bundle();
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function checkRequest(sent: Sent): void {
  expect(sent.url.origin).toBe(LOOPS_API);
  expect(sent.url.search).toBe("");
  expect(sent.redirect).toBe("error");
  expect(sent.headers.get("authorization")).toBe(`Bearer ${KEY}`);
}

describe("loops target", () => {
  it("creates a draft campaign and writes its email as LMX, and never sends, schedules or previews it", async () => {
    const { requests, fetch } = recorder({
      [CREATE]: fixture("campaign-created"),
      [WRITE_MESSAGE]: fixture("email-message-updated"),
    });
    const { ctx, lines } = context(fetch);
    const result = await target.publish(
      ctx,
      { dir },
      settings({
        mailing_list_id: "clm2k8j4h6g0f8d6s4a2b0z8",
        from_name: "Pebble",
        from_email: "news",
        reply_to: "help@pebble.example.com",
      }),
    );
    expect(calls(requests)).toEqual([CREATE, WRITE_MESSAGE]);
    for (const sent of requests) checkRequest(sent);
    expect(requests[0]?.body).toEqual({
      name: "Pebble 1.2.0",
      mailingListId: "clm2k8j4h6g0f8d6s4a2b0z8",
    });
    expect(requests[1]?.body).toEqual({
      expectedRevisionId: "clrev1s10n2i3d4e5f6g7h8",
      subject: "Pebble 1.2.0",
      fromName: "Pebble",
      fromEmail: "news",
      replyToEmail: "help@pebble.example.com",
      lmx: LMX,
    });
    expect(result).toEqual({ links: [LINK], ids: { campaign: CAMPAIGN } });
    expect(lines.join("\n")).not.toContain(KEY);
  });

  it("updates its own draft's email on a re-run, with the revision it read", async () => {
    const { requests, fetch } = recorder({
      [READ]: fixture("campaign-draft"),
      [READ_MESSAGE]: fixture("email-message"),
      [WRITE_MESSAGE]: fixture("email-message-updated"),
    });
    const { ctx } = context(fetch);
    const result = await target.publish(
      ctx,
      { dir },
      settings({ existing: { campaign: CAMPAIGN } }),
    );
    expect(calls(requests)).toEqual([READ, READ_MESSAGE, WRITE_MESSAGE]);
    for (const sent of requests) checkRequest(sent);
    expect(requests[2]?.body).toEqual({
      expectedRevisionId: "clrev2a7b8c9d0e1f2g3h4i5",
      subject: "Pebble 1.2.0",
      lmx: LMX,
    });
    expect(result).toEqual({ links: [LINK], ids: { campaign: CAMPAIGN } });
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
      [WRITE_MESSAGE]: fixture("email-message-updated"),
    });
    const { ctx, lines } = context(fetch);
    await target.publish(ctx, { dir }, settings({ existing: { campaign: CAMPAIGN } }));
    expect(calls(requests)).toEqual([READ, CREATE, WRITE_MESSAGE]);
    expect(lines.some((line) => line.includes("is gone"))).toBe(true);
  });

  it("explains a conflict without the key or the body", async () => {
    const { fetch } = recorder({
      [READ]: fixture("campaign-draft"),
      [READ_MESSAGE]: fixture("email-message"),
      [WRITE_MESSAGE]: { httpStatus: 409, body: fixture("error-conflict") },
    });
    const { ctx } = context(fetch);
    const error = await target
      .publish(ctx, { dir }, settings({ existing: { campaign: CAMPAIGN } }))
      .catch((e: Error) => e);
    expect((error as Error).message).toBe(
      `Loops POST /api/v1/email-messages/${MESSAGE} answered 409: the campaign is no longer a draft, or was edited in Loops meanwhile; run again`,
    );
    expect((error as Error).message).not.toContain(KEY);
    expect((error as Error).message).not.toContain("draft status");
  });

  it("warns that a header image is not sent, as Loops takes only images it hosts", async () => {
    await bundle(EMAIL, ["images/feature-card-newsletter.png"]);
    const { requests, fetch } = recorder({
      [CREATE]: fixture("campaign-created"),
      [WRITE_MESSAGE]: fixture("email-message-updated"),
    });
    const { ctx, lines } = context(fetch);
    await target.publish(ctx, { dir }, settings());
    expect(String(requests[1]?.body?.lmx)).not.toContain("<Image");
    expect(lines.some((line) => line.includes("images it hosts"))).toBe(true);
  });

  it("keeps and names a new draft whose email failed", async () => {
    const { requests, fetch } = recorder({
      [CREATE]: fixture("campaign-created"),
      [WRITE_MESSAGE]: { httpStatus: 422, body: { message: "bad lmx" } },
    });
    const error = await target.publish(context(fetch).ctx, { dir }, settings()).catch((e) => e);
    expect(error).toBeInstanceOf(PartlyPublishedError);
    expect((error as Error).message).toContain(`draft campaign ${CAMPAIGN} (${LINK.url})`);
    expect((error as Error).message).toContain(`existing.campaign: ${CAMPAIGN}`);
    expect((error as Error).message).not.toContain(KEY);
    expect((error as Error).message).not.toContain("bad lmx");
    expect((error as PartlyPublishedError).made).toEqual({
      links: [LINK],
      ids: { campaign: CAMPAIGN },
    });
    expect(calls(requests)).toEqual([CREATE, WRITE_MESSAGE]);
  });

  it("through publish, records the draft whose email failed, so the next run updates it", async () => {
    const run = (fetch: typeof globalThis.fetch) =>
      publishTargets({
        dir,
        config: Config.parse({ targets: [{ plugin: "loops" }] }),
        configFile: "justshipped.config.yaml",
        targets: [target],
        plan: false,
        ctx: context(fetch).ctx,
        now: () => new Date("2026-12-05T12:00:00.000Z"),
      });
    const first = recorder({
      [CREATE]: fixture("campaign-created"),
      [WRITE_MESSAGE]: { httpStatus: 500, body: {} },
    });
    await expect(run(first.fetch)).rejects.toBeInstanceOf(TargetError);
    const published = JSON.parse(await readFile(join(dir, "published.json"), "utf8"));
    expect(published.targets.loops.ids).toEqual({ campaign: CAMPAIGN });

    const second = recorder({
      [READ]: fixture("campaign-draft"),
      [READ_MESSAGE]: fixture("email-message"),
      [WRITE_MESSAGE]: fixture("email-message-updated"),
    });
    await run(second.fetch);
    expect(calls(second.requests)).toEqual([READ, READ_MESSAGE, WRITE_MESSAGE]);
  });

  it("asks for the key by its variable's name", async () => {
    const { requests, fetch } = recorder({});
    const { ctx } = context(fetch, { LOOPS_API_KEY: undefined });
    await expect(target.publish(ctx, { dir }, settings())).rejects.toThrow(
      "Loops: set the LOOPS_API_KEY environment variable",
    );
    expect(requests).toEqual([]);
  });

  it("plans without sending anything", async () => {
    const { requests, fetch } = recorder({});
    const { ctx } = context(fetch);
    const plan = await target.plan(ctx, { dir }, settings());
    expect(requests).toEqual([]);
    expect(plan.actions).toEqual(['create a draft campaign "Pebble 1.2.0"']);
  });

  it("checks its settings", () => {
    const parse = (extra: Record<string, unknown>) => target.settings.safeParse(extra);
    expect(parse({}).success).toBe(true);
    expect(parse({ from_email: "news@pebble.example.com" }).success).toBe(false);
    expect(parse({ mailing_list_id: "../x" }).success).toBe(false);
    expect(parse({ existing: { campaign: "x/../../send" } }).success).toBe(false);
    expect(parse({ subject: "a\nb" }).success).toBe(false);
  });
});

describe("drafts to the people who asked", () => {
  const person = {
    key: "k1a2b3c4d5e6",
    to: "dana@pebble-customer.example.com",
    name: "Dana Reyes",
    subject: "Share a streak with a friend: now in Pebble 1.2.0",
    text: "Hi Dana Reyes,\n\nYou asked for this {{firstName}}.\n",
    html: "<p>Hi Dana Reyes,</p>\n<p>You asked for this {{firstName}}.</p>\n",
  };
  const on = () => settings({ requesters: true });

  it("makes a draft campaign filtered to the person's address, and never sends", async () => {
    const { requests, fetch } = recorder({
      [CREATE]: fixture("campaign-created"),
      [WRITE_MESSAGE]: fixture("email-message-updated"),
    });
    const { ctx, lines } = context(fetch);
    const made = await target.requesterDrafts?.(ctx, { drafts: [person], existing: {} }, on());
    expect(made).toEqual({ links: [], ids: { [person.key]: CAMPAIGN } });
    expect(calls(requests)).toEqual([CREATE, WRITE_MESSAGE]);
    expect(requests[0]?.body).toEqual({
      name: person.subject,
      audienceFilter: {
        match: "all",
        conditions: [{ type: "property", key: "email", operator: "equals", value: person.to }],
      },
    });
    expect(requests[0]?.body).not.toHaveProperty("scheduling");
    expect(String(requests[1]?.body?.lmx)).not.toMatch(/\{\{/);
    for (const sent of requests) checkRequest(sent);
    expect(lines.join("\n")).not.toContain(person.to);
  });

  it("writes only the email again on a re-run, and leaves one that is no longer a draft", async () => {
    const draft = recorder({
      [READ]: fixture("campaign-draft"),
      [READ_MESSAGE]: fixture("email-message"),
      [WRITE_MESSAGE]: fixture("email-message-updated"),
    });
    await target.requesterDrafts?.(
      context(draft.fetch).ctx,
      { drafts: [person], existing: { [person.key]: CAMPAIGN } },
      on(),
    );
    // Never the campaign update endpoint.
    expect(calls(draft.requests)).toEqual([READ, READ_MESSAGE, WRITE_MESSAGE]);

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
