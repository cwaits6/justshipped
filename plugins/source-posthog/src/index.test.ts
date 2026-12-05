// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import type { Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { COUNT_QUERY, posthogSource, usage } from "./index";

// An invented key: not shaped like any real PostHog key.
const KEY = "pebble-posthog-test-key-value";
const HOST = "https://us.posthog.com";
const ENV = { POSTHOG_PERSONAL_API_KEY: KEY };
const WINDOW = { from: "2026-11-01T00:00:00.000Z", to: "2026-12-01T12:30:00.000Z" };

interface Recorded {
  url: URL;
  method: string | undefined;
  headers: Headers;
  redirect: RequestInit["redirect"] | undefined;
  body: unknown;
}

interface Run {
  ctx: Ctx;
  requests: Recorded[];
  logged: string[];
}

/** Replays `__fixtures__/<event>.json` for each query; an event with no fixture answers 500. */
function replay(
  env: Record<string, string> = ENV,
  respond?: (event: string) => Response,
  host = HOST,
): Run {
  const requests: Recorded[] = [];
  const logged: string[] = [];
  const log = (message: string) => void logged.push(message);
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== host) throw new Error(`Unexpected request to ${url.origin}`);
    const body = JSON.parse(String(init?.body));
    requests.push({
      url,
      method: init?.method,
      headers: new Headers(init?.headers),
      redirect: init?.redirect,
      body,
    });
    const event = String(body.query.values.event);
    if (respond !== undefined) return respond(event);
    try {
      return new Response(
        readFileSync(new URL(`./__fixtures__/${event}.json`, import.meta.url), "utf8"),
        { headers: { "Content-Type": "application/json" } },
      );
    } catch {
      return new Response("{}", { status: 500 });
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
  posthogSource.settings.parse({ project_id: 4242, ...input });

describe("posthogSource settings", () => {
  it("is the posthog source and collects nothing on its own", async () => {
    const run = replay();
    expect(posthogSource.id).toBe("posthog");
    await expect(
      posthogSource.collect(run.ctx, { from: null, to: "v1.1.0" }, settings()),
    ).resolves.toEqual([]);
    expect(run.requests).toHaveLength(0);
  });

  it("defaults to PostHog Cloud US and the personal API key variable", () => {
    expect(settings()).toEqual({
      host: HOST,
      project_id: "4242",
      token_env: "POSTHOG_PERSONAL_API_KEY",
      max_queries: 20,
    });
    expect(settings({ host: "https://eu.posthog.com/", project_id: "17" })).toMatchObject({
      host: "https://eu.posthog.com",
      project_id: "17",
    });
    expect(settings({ host: "https://posthog.pebble.example.com" }).host).toBe(
      "https://posthog.pebble.example.com",
    );
  });

  it("refuses a host that is not a bare https address, and a project id that is not a number", () => {
    for (const host of [
      "http://us.posthog.com",
      "https://us.posthog.com/api",
      "https://us.posthog.com?x=1",
      "https://user:pass@us.posthog.com",
      "not a url",
    ]) {
      expect(posthogSource.settings.safeParse({ host, project_id: 1 }).success, host).toBe(false);
    }
    for (const project_id of ["abc", "1/../2", -3, 0]) {
      expect(posthogSource.settings.safeParse({ project_id }).success, String(project_id)).toBe(
        false,
      );
    }
    expect(posthogSource.settings.safeParse({}).success).toBe(false);
  });
});

describe("usage", () => {
  it("sends one read-only aggregate query per event, built from the config's names only", async () => {
    const run = replay();
    const counts = await usage(
      run.ctx,
      { events: ["streak_level_up", "reminder_snoozed", "streak_level_up"], ...WINDOW },
      settings(),
    );
    expect(counts).toEqual([
      { event: "streak_level_up", events: 48210, users: 1312 },
      { event: "reminder_snoozed", events: 902, users: 57 },
    ]);
    expect(run.requests).toHaveLength(2);
    for (const request of run.requests) {
      expect(request.url.href).toBe(`${HOST}/api/projects/4242/query/`);
      expect(request.method).toBe("POST");
      expect(request.redirect).toBe("manual");
      expect(request.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    }
    // The query text is the same constant every time; the names and dates are values.
    expect(run.requests.map((request) => request.body)).toEqual([
      {
        name: "justshipped feature usage",
        query: {
          kind: "HogQLQuery",
          query: COUNT_QUERY,
          values: {
            event: "streak_level_up",
            since: "2026-11-01 00:00:00",
            until: "2026-12-01 12:30:00",
          },
        },
      },
      {
        name: "justshipped feature usage",
        query: {
          kind: "HogQLQuery",
          query: COUNT_QUERY,
          values: {
            event: "reminder_snoozed",
            since: "2026-11-01 00:00:00",
            until: "2026-12-01 12:30:00",
          },
        },
      },
    ]);
  });

  it("asks only for counts and keeps only the two numbers of a reply", async () => {
    expect(COUNT_QUERY).toMatch(
      /^SELECT count\(\) AS events, count\(DISTINCT person_id\) AS users FROM events WHERE /,
    );
    expect(COUNT_QUERY).not.toMatch(/properties|distinct_id|email|\$ip|url|person\./i);
    // The recorded reply carries a distinct id and an email it should never have had.
    const run = replay();
    const counts = await usage(run.ctx, { events: ["reminder_snoozed"], ...WINDOW }, settings());
    expect(counts).toEqual([{ event: "reminder_snoozed", events: 902, users: 57 }]);
    const text = JSON.stringify(counts) + run.logged.join("\n");
    expect(text).not.toContain("pebble-person-0001");
    expect(text).not.toContain("@");
  });

  it("never sends an event name that is not a plain name", async () => {
    const run = replay();
    const counts = await usage(
      run.ctx,
      { events: ["x' OR 1=1 --", "a}{b", "line\nbreak", ""], ...WINDOW },
      settings(),
    );
    expect(counts).toEqual([]);
    expect(run.requests).toHaveLength(0);
  });

  it("warns once and counts nothing without a key", async () => {
    const run = replay({});
    await expect(
      usage(run.ctx, { events: ["streak_level_up", "reminder_snoozed"], ...WINDOW }, settings()),
    ).resolves.toEqual([]);
    expect(run.requests).toHaveLength(0);
    expect(run.logged).toEqual([
      "PostHog usage is not counted: set the POSTHOG_PERSONAL_API_KEY environment variable.",
    ]);
  });

  it("reads the key from the configured variable", async () => {
    const run = replay({ PEBBLE_POSTHOG: KEY });
    await usage(
      run.ctx,
      { events: ["streak_level_up"], ...WINDOW },
      settings({ token_env: "PEBBLE_POSTHOG" }),
    );
    expect(run.requests).toHaveLength(1);
  });

  it("caps the queries in a run and warns about the rest", async () => {
    const run = replay(ENV, () => Response.json({ results: [[1, 1]] }));
    const counts = await usage(
      run.ctx,
      { events: ["a", "b", "c"], ...WINDOW },
      settings({ max_queries: 2 }),
    );
    expect(counts.map((count) => count.event)).toEqual(["a", "b"]);
    expect(run.requests).toHaveLength(2);
    expect(run.logged).toContain(
      "PostHog: 3 events are mapped to features; only the first 2 are counted (max_queries).",
    );
  });

  it("does not follow a redirect", async () => {
    const run = replay(
      ENV,
      () =>
        new Response(null, {
          status: 302,
          headers: { Location: "https://elsewhere.example.com/" },
        }),
    );
    await expect(
      usage(run.ctx, { events: ["streak_level_up"], ...WINDOW }, settings()),
    ).rejects.toThrow("PostHog answered with a redirect (HTTP 302), which is not followed.");
    expect(run.requests).toHaveLength(1);
  });

  it("names the status and the variable in errors, never the key or the reply", async () => {
    const unauthorized = readFileSync(
      new URL("./__fixtures__/unauthorized.json", import.meta.url),
      "utf8",
    );
    const run = replay(ENV, () => new Response(unauthorized, { status: 401 }));
    const error = (await usage(
      run.ctx,
      { events: ["streak_level_up"], ...WINDOW },
      settings(),
    ).catch((caught: unknown) => caught)) as Error;
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toBe(
      "PostHog request failed with HTTP 401. Check the POSTHOG_PERSONAL_API_KEY environment variable: a personal API key with the Query Read scope for this project.",
    );
    expect(error?.message).not.toContain(KEY);
    expect(error?.message).not.toContain("Incorrect");

    const limited = replay(ENV, () => new Response("{}", { status: 429 }));
    await expect(
      usage(limited.ctx, { events: ["streak_level_up"], ...WINDOW }, settings()),
    ).rejects.toThrow("HTTP 429");
    const missing = replay(ENV, () => new Response("{}", { status: 404 }));
    await expect(
      usage(missing.ctx, { events: ["streak_level_up"], ...WINDOW }, settings()),
    ).rejects.toThrow("Check the project_id setting.");
  });

  it("refuses a reply without two counts", async () => {
    for (const reply of [{}, { results: [] }, { results: [["many", 1]] }, { results: [[-1, 2]] }]) {
      const run = replay(ENV, () => Response.json(reply));
      await expect(
        usage(run.ctx, { events: ["streak_level_up"], ...WINDOW }, settings()),
        JSON.stringify(reply),
      ).rejects.toThrow("PostHog returned a response in an unexpected shape.");
    }
  });

  it("refuses a window that is not two date-times", async () => {
    const run = replay();
    await expect(
      usage(run.ctx, { events: ["streak_level_up"], from: "last week", to: WINDOW.to }, settings()),
    ).rejects.toThrow("window");
    expect(run.requests).toHaveLength(0);
  });

  it("sends the key to a self-hosted PostHog only", async () => {
    const host = "https://posthog.pebble.example.com";
    const run = replay(ENV, () => Response.json({ results: [[3, 2]] }), host);
    await usage(run.ctx, { events: ["streak_level_up"], ...WINDOW }, settings({ host }));
    expect(run.requests[0]?.url.origin).toBe(host);
  });
});
