// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { CollectedChange, type Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { resolveTickets, shortcutSource, ticketRefs } from "./index";

const TOKEN = "pebble-shortcut-test-token-value";
const ENV = { SHORTCUT_API_TOKEN: TOKEN };
const API = "https://api.app.shortcut.com";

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

/** Replays `__fixtures__/story-<id>.json`; a story with no fixture answers 404. */
function replay(env: Record<string, string> = ENV, respond?: () => Response): Run {
  const requests: Recorded[] = [];
  const logged: string[] = [];
  const log = (message: string) => void logged.push(message);
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== API) throw new Error(`Unexpected request to ${url.origin}`);
    requests.push({
      url,
      method: init?.method,
      headers: new Headers(init?.headers),
      redirect: init?.redirect,
    });
    if (respond !== undefined) return respond();
    const id = url.pathname.replace("/api/v3/stories/", "");
    try {
      return new Response(
        readFileSync(new URL(`./__fixtures__/story-${id}.json`, import.meta.url), "utf8"),
        { headers: { "Content-Type": "application/json" } },
      );
    } catch {
      return new Response(
        readFileSync(new URL("./__fixtures__/not-found.json", import.meta.url), "utf8"),
        { status: 404 },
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

const settings = (input: object = {}) => shortcutSource.settings.parse(input);
const DEFAULTS = settings();

describe("shortcutSource", () => {
  it("is the shortcut source, collects nothing on its own and claims the SC key", async () => {
    const run = replay();
    expect(shortcutSource.id).toBe("shortcut");
    await expect(
      shortcutSource.collect(run.ctx, { from: null, to: "v1.1.0" }, DEFAULTS),
    ).resolves.toEqual([]);
    expect(shortcutSource.ticketKeys()).toEqual(["SC"]);
    expect(DEFAULTS).toEqual({ token_env: "SHORTCUT_API_TOKEN", max_tickets: 50 });
    expect(() => settings({ workspace: "../x" })).toThrow();
  });
});

describe("ticketRefs", () => {
  const change = (title: string, body?: string) => ({ title, body });

  it("finds sc-123, [sc-123] and story links, in order and without repeats", () => {
    expect(
      ticketRefs(
        change(
          "feat: streak badge [sc-123]",
          "Also SC-124, see https://app.shortcut.com/pebble/story/125/badge and sc-123.",
        ),
        DEFAULTS,
      ),
    ).toEqual(["sc-123", "sc-124", "sc-125"]);
    expect(ticketRefs(change("Merge branch 'cody/sc-126/streaks'"), DEFAULTS)).toEqual(["sc-126"]);
  });

  it("does not match look-alikes", () => {
    expect(
      ticketRefs(
        change("fix: disc-12, sc-x, sc-0, xsc-5, sc-5a", "https://evil-app.shortcut.com/a/story/9"),
        DEFAULTS,
      ),
    ).toEqual([]);
  });

  it("counts story links only from the configured workspace", () => {
    const text = change(
      "x",
      "https://app.shortcut.com/other/story/7 https://app.shortcut.com/pebble/story/8",
    );
    expect(ticketRefs(text, settings({ workspace: "pebble" }))).toEqual(["sc-8"]);
    expect(ticketRefs(text, DEFAULTS)).toEqual(["sc-7", "sc-8"]);
  });
});

describe("resolveTickets", () => {
  it("turns each story into a change linked to the changes that referenced it", async () => {
    const run = replay();
    const changes = await resolveTickets(
      run.ctx,
      [
        { ref: "sc-123", changeId: "pr:github:14" },
        { ref: "sc-124", changeId: "commit:abc" },
        { ref: "SC-123", changeId: "commit:def" },
        { ref: "sc-999", changeId: "commit:def" },
      ],
      DEFAULTS,
    );
    expect(changes).toEqual([
      {
        id: "ticket:shortcut:sc-123",
        source: "shortcut",
        title: "Show the current streak on the home screen",
        body: "People open Pebble to see how long their streak is.\n\nShow it at the top of the home screen.",
        url: "https://app.shortcut.com/pebble/story/123/show-the-current-streak-on-the-home-screen",
        labels: ["release:public"],
        paths: [],
        breaking: false,
        type: "feat",
        linked: ["pr:github:14", "commit:def"],
        hints: { prNumbers: [], ticketRefs: [] },
      },
      {
        id: "ticket:shortcut:sc-124",
        source: "shortcut",
        title: "Reminders fire an hour late after a clock change",
        url: "https://app.shortcut.com/pebble/story/124/reminders-fire-an-hour-late",
        labels: [],
        paths: [],
        breaking: false,
        type: "fix",
        linked: ["commit:abc"],
        hints: { prNumbers: [], ticketRefs: [] },
      },
    ]);
    for (const change of changes) expect(CollectedChange.parse(change)).toEqual(change);
    expect(run.requests.map((request) => request.url.pathname)).toEqual([
      "/api/v3/stories/123",
      "/api/v3/stories/124",
      "/api/v3/stories/999",
    ]);
    for (const request of run.requests) {
      expect(request.method).toBe("GET");
      expect(request.redirect).toBe("manual");
      expect(request.headers.get("shortcut-token")).toBe(TOKEN);
    }
  });

  it("ignores references that are not story numbers", async () => {
    const run = replay();
    await resolveTickets(
      run.ctx,
      [
        { ref: "sc-0", changeId: "commit:abc" },
        { ref: "sc-12/../1", changeId: "commit:abc" },
        { ref: "PEB-1", changeId: "commit:abc" },
      ],
      DEFAULTS,
    );
    expect(run.requests).toHaveLength(0);
  });

  it("looks up at most max_tickets stories and says so", async () => {
    const run = replay();
    const refs = [123, 124, 125].map((id) => ({ ref: `sc-${id}`, changeId: "commit:abc" }));
    const changes = await resolveTickets(run.ctx, refs, settings({ max_tickets: 1 }));
    expect(run.requests).toHaveLength(1);
    expect(changes.map((change) => change.id)).toEqual(["ticket:shortcut:sc-123"]);
    expect(run.logged.join("\n")).toMatch(/3 stories are referenced; only the first 1/);
  });

  it("warns with the variable name only and continues when the token is missing", async () => {
    const run = replay({});
    await expect(
      resolveTickets(run.ctx, [{ ref: "sc-123", changeId: "commit:abc" }], DEFAULTS),
    ).resolves.toEqual([]);
    expect(run.requests).toHaveLength(0);
    expect(run.logged).toEqual([
      "Shortcut stories are not looked up: set the SHORTCUT_API_TOKEN environment variable.",
    ]);
  });

  it("keeps the token and response bodies out of logs and errors", async () => {
    const refs = [{ ref: "sc-123", changeId: "commit:abc" }];
    const secretBody = `{"message":"token ${TOKEN} rejected"}`;
    const runs = [
      replay(),
      replay(ENV, () => new Response(secretBody, { status: 401 })),
      replay(ENV, () => new Response(secretBody, { status: 429 })),
      replay(ENV, () => new Response(secretBody, { status: 503 })),
      replay(ENV, () => new Response("not json")),
    ];
    const messages: string[] = [];
    for (const run of runs) {
      await resolveTickets(run.ctx, refs, DEFAULTS).catch((error: unknown) => {
        messages.push(String(error));
      });
      messages.push(...run.logged);
    }
    expect(messages).toHaveLength(5);
    expect(messages[1]).toMatch(/HTTP 401.*SHORTCUT_API_TOKEN/);
    expect(messages[2]).toMatch(/rate limit/);
    expect(messages[3]).toMatch(/HTTP 503\.$/);
    expect(messages[4]).toMatch(/unexpected shape/);
    expect(messages.join("\n")).not.toContain(TOKEN);
    expect(messages.join("\n")).not.toContain("rejected");
  });
});
