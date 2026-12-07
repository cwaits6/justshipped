// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { CollectedChange, type Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { resolveTickets, sentrySource, ticketRefs } from "./index";

// Invented organization and token: pebble-example does not belong to anyone.
const HOST = "https://sentry.io";
const TOKEN = "pebble-sentry-test-token-value";
const ENV = { SENTRY_AUTH_TOKEN: TOKEN };

interface Recorded {
  url: URL;
  method: string | undefined;
  headers: Headers;
  redirect: RequestInit["redirect"] | undefined;
}

interface Run {
  ctx: Ctx;
  requests: Recorded[];
  logged: string[];
}

const SHORT_ID_PATH = /^\/api\/0\/organizations\/pebble-example\/shortids\/([^/]+)\/$/;
const ISSUE_PATH = /^\/api\/0\/organizations\/pebble-example\/issues\/(\d+)\/$/;

/** Replays `__fixtures__/shortid-<ID>.json` and `issue-<id>.json`; anything else answers 404. */
function replay(env: Record<string, string> = ENV, respond?: (url: URL) => Response): Run {
  const requests: Recorded[] = [];
  const logged: string[] = [];
  const log = (message: string) => void logged.push(message);
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== HOST) throw new Error(`Unexpected request to ${url.origin}`);
    requests.push({
      url,
      method: init?.method,
      headers: new Headers(init?.headers),
      redirect: init?.redirect,
    });
    if (respond !== undefined) return respond(url);
    const shortId = SHORT_ID_PATH.exec(url.pathname)?.[1];
    const id = ISSUE_PATH.exec(url.pathname)?.[1];
    const name =
      shortId !== undefined
        ? `shortid-${decodeURIComponent(shortId)}`
        : id !== undefined
          ? `issue-${id}`
          : "missing";
    try {
      return new Response(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url)), {
        headers: { "Content-Type": "application/json" },
      });
    } catch {
      return new Response(
        readFileSync(new URL("./__fixtures__/not-found.json", import.meta.url), "utf8"),
        { status: 404, headers: { "Content-Type": "application/json" } },
      );
    }
  }) as typeof globalThis.fetch;
  const ctx: Ctx = {
    logger: { debug: log, info: log, warn: log, error: log },
    fetch,
    env: (name) => env[name],
    cwd: "/",
    signal: new AbortController().signal,
  };
  return { ctx, requests, logged };
}

const settings = (input: object = {}) =>
  sentrySource.settings.parse({ org: "pebble-example", projects: "pebble", ...input });
const PEBBLE = settings();

describe("sentrySource settings", () => {
  it("is the sentry source and collects nothing on its own", async () => {
    const run = replay();
    expect(sentrySource.id).toBe("sentry");
    await expect(
      sentrySource.collect(run.ctx, { from: null, to: "v1.1.0" }, PEBBLE),
    ).resolves.toEqual([]);
    expect(run.requests).toHaveLength(0);
  });

  it("defaults the host, token variable, threshold and cap", () => {
    expect(settings({ org: "Pebble-Example", projects: ["pebble", "Pebble-iOS"] })).toEqual({
      host: HOST,
      org: "pebble-example",
      projects: ["pebble", "pebble-ios"],
      token_env: "SENTRY_AUTH_TOKEN",
      min_users: 10,
      max_tickets: 50,
    });
    expect(() => settings({ projects: [] })).toThrow();
    expect(() => settings({ projects: "pe/bble" })).toThrow();
    expect(() => settings({ org: "../x" })).toThrow();
  });

  it("accepts only an https host with no path, query or credentials", () => {
    expect(settings({ host: "https://de.sentry.io/" }).host).toBe("https://de.sentry.io");
    for (const host of [
      "http://sentry.io",
      "https://sentry.io/api",
      "https://sentry.io?x=1",
      "https://user:pass@sentry.io",
      "not a url",
    ]) {
      expect(() => settings({ host })).toThrow();
    }
  });

  it("claims its projects' short id prefixes", () => {
    expect(sentrySource.ticketKeys(settings({ projects: ["pebble", "pebble-ios"] }))).toEqual([
      "PEBBLE",
      "PEBBLE-IOS",
    ]);
  });
});

describe("ticketRefs", () => {
  const refs = (title: string, body = "", input: object = {}) =>
    ticketRefs({ title, body }, settings(input));

  it("finds short ids of the configured projects only", () => {
    expect(refs("fix(streaks): no crash on empty days", "Fixes PEBBLE-1Z and PEBBLE-2A")).toEqual([
      "PEBBLE-1Z",
      "PEBBLE-2A",
    ]);
    expect(refs("Fixes BACKEND-7, UTF-8 and ISO-8601")).toEqual([]);
    expect(refs("PEBBLE-IOS-3B", "", { projects: ["pebble", "pebble-ios"] })).toEqual([
      "PEBBLE-IOS-3B",
    ]);
  });

  it("reads lower-case short ids in branch names only when they have a digit", () => {
    expect(refs("Merge branch 'cody/pebble-1z-streaks'")).toEqual(["PEBBLE-1Z"]);
    expect(refs("Merge branch 'pebble-app'")).toEqual([]);
    expect(refs("Fixes PEBBLE-APP")).toEqual(["PEBBLE-APP"]);
  });

  it("finds issue links on the configured host for the configured organization", () => {
    expect(
      refs(
        "fix: streaks",
        [
          "https://pebble-example.sentry.io/issues/4501/?project=11",
          "https://sentry.io/organizations/pebble-example/issues/4502/.",
          "https://sentry.io/organizations/someone-else/issues/1/",
          "https://other-org.sentry.io/issues/2/",
          "https://sentry.example.com/issues/3/",
          "http://pebble-example.sentry.io/issues/5/",
        ].join("\n"),
      ),
    ).toEqual(["issue:4501", "issue:4502"]);
  });

  it("trims trailing punctuation off a link in linear time", () => {
    const link = `https://pebble-example.sentry.io/issues/4501/${".".repeat(100_000)}x`;
    const start = performance.now();
    refs("x", link);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(refs("x", "See https://pebble-example.sentry.io/issues/4501/?!.")).toEqual([
      "issue:4501",
    ]);
  });

  it("accepts the organization's sentry.io links when the host is a region", () => {
    expect(
      refs("x", "https://pebble-example.sentry.io/issues/4501/", { host: "https://de.sentry.io" }),
    ).toEqual(["issue:4501"]);
  });
});

describe("resolveTickets", () => {
  it("keeps counts, dates, level, short id and link only: nothing Sentry wrote about the error", async () => {
    const run = replay();
    const changes = await resolveTickets(
      run.ctx,
      [
        { ref: "PEBBLE-1Z", changeId: "pr:github:14" },
        { ref: "issue:4501", changeId: "commit:abc" },
        { ref: "pebble-1z", changeId: "commit:def" },
      ],
      PEBBLE,
    );

    expect(changes).toEqual([
      {
        id: "ticket:sentry:PEBBLE-1Z",
        source: "sentry",
        title: "Crash report PEBBLE-1Z",
        url: "https://pebble-example.sentry.io/issues/4501/",
        labels: [],
        paths: [],
        type: "fix",
        breaking: false,
        linked: ["pr:github:14", "commit:def", "commit:abc"],
        hints: { prNumbers: [], ticketRefs: [] },
        impact: {
          users: 1234,
          events: 5873,
          since: "2026-10-02",
          lastSeen: "2026-11-28",
          level: "fatal",
        },
      },
    ]);
    expect(() => CollectedChange.parse(changes[0])).not.toThrow();
    // The fixture's title, message, culprit, assignee, tags and activity hold an email address,
    // a file name and an IP address; none of it is kept, logged or reaches the bundle.
    const kept = JSON.stringify([changes, run.logged]);
    for (const secret of [
      "sam.rivera",
      "@pebble.example.com",
      "pat@",
      "renderStreak",
      "today.ts",
      "TypeError",
      "203.0.113.9",
      "user.email",
      "Pat Example",
    ]) {
      expect(kept).not.toContain(secret);
    }
  });

  it("sends read-only GETs with the token as a bearer and refuses redirects", async () => {
    const run = replay();
    await resolveTickets(
      run.ctx,
      [
        { ref: "PEBBLE-1Z", changeId: "pr:github:14" },
        { ref: "issue:4501", changeId: "commit:abc" },
      ],
      PEBBLE,
    );
    expect(run.requests.map((r) => r.url.pathname)).toEqual([
      "/api/0/organizations/pebble-example/shortids/PEBBLE-1Z/",
      "/api/0/organizations/pebble-example/issues/4501/",
    ]);
    for (const request of run.requests) {
      expect(request.method).toBe("GET");
      expect(request.redirect).toBe("manual");
      expect(request.url.search).toBe("");
      expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    }
  });

  it("adds no impact for an issue under min_users, but still links it", async () => {
    const run = replay();
    const [change] = await resolveTickets(
      run.ctx,
      [{ ref: "PEBBLE-2A", changeId: "pr:github:15" }],
      PEBBLE,
    );
    expect(change?.title).toBe("Error report PEBBLE-2A");
    expect(change?.linked).toEqual(["pr:github:15"]);
    expect(change).not.toHaveProperty("impact");
    expect(JSON.stringify(change)).not.toContain("pebble-test-not-a-real-token");

    const low = await resolveTickets(
      replay().ctx,
      [{ ref: "PEBBLE-2A", changeId: "pr:github:15" }],
      settings({ min_users: 3 }),
    );
    expect(low[0]?.impact).toMatchObject({ users: 3, events: 9 });
  });

  it("drops an issue from another project and one Sentry does not have", async () => {
    const run = replay();
    const changes = await resolveTickets(
      run.ctx,
      [
        { ref: "issue:9001", changeId: "pr:github:1" },
        { ref: "PEBBLE-ZZ", changeId: "pr:github:2" },
        { ref: "BACKEND-7", changeId: "pr:github:3" },
      ],
      PEBBLE,
    );
    expect(changes).toEqual([]);
    // BACKEND-7 is not a configured project's, so it is never asked for.
    expect(run.requests).toHaveLength(2);
  });

  it("warns once and looks nothing up without a token", async () => {
    const run = replay({});
    const changes = await resolveTickets(
      run.ctx,
      [
        { ref: "PEBBLE-1Z", changeId: "pr:github:14" },
        { ref: "PEBBLE-2A", changeId: "pr:github:15" },
      ],
      PEBBLE,
    );
    expect(changes).toEqual([]);
    expect(run.requests).toHaveLength(0);
    expect(run.logged).toEqual([
      "Sentry issues are not looked up: set the SENTRY_AUTH_TOKEN environment variable.",
    ]);
  });

  it("looks up at most max_tickets issues and warns about the rest", async () => {
    const run = replay();
    await resolveTickets(
      run.ctx,
      [
        { ref: "PEBBLE-1Z", changeId: "a" },
        { ref: "PEBBLE-2A", changeId: "b" },
        { ref: "PEBBLE-3B", changeId: "c" },
      ],
      settings({ max_tickets: 2 }),
    );
    expect(run.requests).toHaveLength(2);
    expect(run.logged[0]).toBe(
      "Sentry: 3 issues are referenced; only the first 2 are looked up (max_tickets).",
    );
  });

  it("warns once on a failed lookup, naming only the status, variable and host, and goes on", async () => {
    for (const [status, expected] of [
      [401, "Sentry request failed with HTTP 401. Check the token in the SENTRY_AUTH_TOKEN"],
      [429, "Sentry rate limit reached (HTTP 429)"],
      [302, "Sentry answered with a redirect (HTTP 302), which is not followed. Set host"],
      [500, "Sentry request failed with HTTP 500."],
    ] as const) {
      const run = replay(
        ENV,
        () =>
          new Response(JSON.stringify({ detail: `bad ${TOKEN} sam.rivera@pebble.example.com` }), {
            status,
          }),
      );
      const changes = await resolveTickets(
        run.ctx,
        [
          { ref: "PEBBLE-1Z", changeId: "a" },
          { ref: "PEBBLE-2A", changeId: "b" },
        ],
        PEBBLE,
      );
      expect(changes).toEqual([]);
      expect(run.logged.filter((line) => line.includes("were not read"))).toHaveLength(1);
      const [warning = ""] = run.logged;
      expect(warning).toContain(
        "Sentry: 2 of 2 referenced issues were not read from https://sentry.io, so their impact is left out.",
      );
      expect(warning).toContain(expected);
      expect(warning).not.toContain(TOKEN);
      expect(warning).not.toContain("sam.rivera");
    }
  });

  it("keeps the issues it could read when another lookup fails", async () => {
    const run = replay(ENV, (url) =>
      url.pathname.includes("PEBBLE-1Z")
        ? new Response(
            readFileSync(new URL("./__fixtures__/shortid-PEBBLE-1Z.json", import.meta.url)),
          )
        : new Response("{}", { status: 500 }),
    );
    const changes = await resolveTickets(
      run.ctx,
      [
        { ref: "PEBBLE-1Z", changeId: "a" },
        { ref: "PEBBLE-2A", changeId: "b" },
      ],
      PEBBLE,
    );
    expect(changes.map((change) => [change.id, change.impact?.users])).toEqual([
      ["ticket:sentry:PEBBLE-1Z", 1234],
    ]);
    expect(run.logged[0]).toContain("Sentry: 1 of 2 referenced issues were not read");
  });

  it("goes on without the issue when a reply has an unexpected shape, never repeating it", async () => {
    const run = replay(
      ENV,
      () => new Response(JSON.stringify({ group: { title: "sam.rivera@pebble.example.com" } })),
    );
    await expect(
      resolveTickets(run.ctx, [{ ref: "PEBBLE-1Z", changeId: "a" }], PEBBLE),
    ).resolves.toEqual([]);
    expect(run.logged[0]).toContain("Sentry returned a response in an unexpected shape.");
    expect(run.logged.join("\n")).not.toContain("sam.rivera");
  });

  it("still stops when the run is cancelled", async () => {
    const controller = new AbortController();
    const run = replay(ENV, () => {
      controller.abort();
      throw new DOMException("The operation was aborted.", "AbortError");
    });
    const ctx = { ...run.ctx, signal: controller.signal };
    await expect(
      resolveTickets(ctx, [{ ref: "PEBBLE-1Z", changeId: "a" }], PEBBLE),
    ).rejects.toThrow("aborted");
  });

  it("builds its own link when the permalink points elsewhere", async () => {
    const fixture = JSON.parse(
      readFileSync(new URL("./__fixtures__/issue-4501.json", import.meta.url), "utf8"),
    );
    const run = replay(
      ENV,
      () => new Response(JSON.stringify({ ...fixture, permalink: "https://evil.example/x" })),
    );
    const [change] = await resolveTickets(run.ctx, [{ ref: "issue:4501", changeId: "a" }], PEBBLE);
    expect(change?.url).toBe("https://sentry.io/organizations/pebble-example/issues/4501/");
  });
});
