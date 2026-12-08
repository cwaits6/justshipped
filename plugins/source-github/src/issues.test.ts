// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { CollectedChange, type Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { githubSource } from "./index";
import { resolveTickets, ticketRefs } from "./issues";

const TOKEN = "pebble-test-token-value";
const ENV = { GITHUB_TOKEN: TOKEN };

const FIXTURES: Record<string, string> = {
  "/repos/example/pebble/issues/31": "issue-31",
  "/repos/example/pebble/issues/31/reactions": "issue-31-reactions",
  "/repos/example/pebble/issues/12": "issue-12-pull",
  "/repos/example/pebble-docs/issues/4": "issue-docs-4",
};

interface Run {
  ctx: Ctx;
  requests: {
    url: URL;
    method: string | undefined;
    headers: Headers;
    redirect?: RequestInit["redirect"];
  }[];
  logged: string[];
}

function replay(env: Record<string, string> = ENV, respond?: () => Response): Run {
  const requests: Run["requests"] = [];
  const logged: string[] = [];
  const log = (message: string) => void logged.push(message);
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== "https://api.github.com") throw new Error(`Unexpected ${url.origin}`);
    const request: Run["requests"][number] = {
      url,
      method: init?.method,
      headers: new Headers(init?.headers),
    };
    if (init?.redirect !== undefined) request.redirect = init.redirect;
    requests.push(request);
    if (respond !== undefined) return respond();
    const fixture = FIXTURES[url.pathname];
    if (fixture === undefined) return new Response('{"message":"Not Found"}', { status: 404 });
    return new Response(
      readFileSync(new URL(`./__fixtures__/${fixture}.json`, import.meta.url), "utf8"),
    );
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
  githubSource.settings.parse({ repo: "example/pebble", ...input });
const DEFAULTS = settings();

describe("issue settings", () => {
  it("defaults to the configured repo only and a cap of 50", () => {
    expect(DEFAULTS).toMatchObject({ issue_repos: [], max_tickets: 50 });
    expect(() => settings({ issue_repos: ["not a repo"] })).toThrow();
    expect(() => settings({ max_tickets: 0 })).toThrow();
  });
});

describe("ticketRefs", () => {
  const change = (fields: { id?: string; title: string; body?: string; prNumbers?: number[] }) => ({
    id: fields.id ?? "commit:abc",
    title: fields.title,
    body: fields.body,
    hints: { prNumbers: fields.prNumbers ?? [], ticketRefs: [] },
  });

  it("finds #12, fixes #12 and owner/repo#12 for the configured repositories", () => {
    const refs = ticketRefs(
      change({
        id: "pr:github:40",
        title: "fix: keep streaks across time zones (#40)",
        body: "Fixes #31, see example/pebble-docs#4 and Example/Pebble#33. Not other/repo#9.",
      }),
      settings({ issue_repos: ["example/pebble-docs"] }),
    );
    expect(refs).toEqual(["example/pebble#31", "example/pebble-docs#4", "example/pebble#33"]);
  });

  it("leaves out the change's own pull request numbers and look-alikes", () => {
    const refs = ticketRefs(
      change({
        title: "feat: streaks (#12)",
        body: "Merge pull request #12. x#5 &#39; #0 #7a path/to#8 ##9 C#10",
        prNumbers: [12],
      }),
      DEFAULTS,
    );
    expect(refs).toEqual([]);
  });

  it("asks nothing of a repository that is not listed", () => {
    expect(ticketRefs(change({ title: "see example/pebble-docs#4" }), DEFAULTS)).toEqual([]);
  });
});

describe("resolveTickets", () => {
  it("turns issues into changes and skips pull requests and unknown numbers", async () => {
    const run = replay();
    const changes = await resolveTickets(
      run.ctx,
      [
        { ref: "example/pebble#31", changeId: "pr:github:40" },
        { ref: "example/pebble#12", changeId: "pr:github:40" },
        { ref: "example/pebble#999", changeId: "pr:github:40" },
        { ref: "example/pebble-docs#4", changeId: "commit:abc" },
        { ref: "example/pebble#31", changeId: "commit:abc" },
      ],
      settings({ issue_repos: ["example/pebble-docs"] }),
    );
    expect(changes).toEqual([
      {
        id: "ticket:github:31",
        source: "github",
        title: "Streak resets when the phone changes time zone",
        body: "My streak went back to zero after a flight.\n\nExpected it to stay.",
        url: "https://github.com/example/pebble/issues/31",
        labels: ["bug"],
        paths: [],
        breaking: false,
        linked: ["pr:github:40", "commit:abc"],
        hints: { prNumbers: [], ticketRefs: [] },
      },
      {
        id: "ticket:github:example/pebble-docs#4",
        source: "github",
        title: "Explain how streaks are counted",
        url: "https://github.com/example/pebble-docs/issues/4",
        labels: ["docs", "confidential"],
        paths: [],
        breaking: false,
        linked: ["commit:abc"],
        hints: { prNumbers: [], ticketRefs: [] },
      },
    ]);
    for (const change of changes) expect(CollectedChange.parse(change)).toEqual(change);
    for (const request of run.requests) {
      expect(request.method).toBe("GET");
      expect(request.redirect).toBe("manual");
      expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    }
  });

  it("never asks a repository that is not configured", async () => {
    const run = replay();
    await resolveTickets(
      run.ctx,
      [
        { ref: "other/repo#1", changeId: "commit:abc" },
        { ref: "example/pebble#../1", changeId: "commit:abc" },
        { ref: "example/pebble-docs#4", changeId: "commit:abc" },
      ],
      DEFAULTS,
    );
    expect(run.requests).toHaveLength(0);
  });

  it("looks up at most max_tickets issues and says so", async () => {
    const run = replay();
    const refs = [31, 32, 33].map((n) => ({ ref: `example/pebble#${n}`, changeId: "commit:a" }));
    await resolveTickets(run.ctx, refs, settings({ max_tickets: 2 }));
    expect(run.requests).toHaveLength(2);
    expect(run.logged.join("\n")).toMatch(/3 issues are referenced; only the first 2/);
  });

  it("warns with the variable name only and continues when the token is missing", async () => {
    const run = replay({});
    await expect(
      resolveTickets(run.ctx, [{ ref: "example/pebble#31", changeId: "commit:a" }], DEFAULTS),
    ).resolves.toEqual([]);
    expect(run.requests).toHaveLength(0);
    expect(run.logged).toEqual([
      "GitHub issues are not looked up: set the GITHUB_TOKEN environment variable.",
    ]);
  });

  it("treats a moved or deleted issue as unknown and keeps the token out of errors", async () => {
    const refs = [{ ref: "example/pebble#31", changeId: "commit:a" }];
    const moved = replay(ENV, () => new Response(null, { status: 301 }));
    await expect(resolveTickets(moved.ctx, refs, DEFAULTS)).resolves.toEqual([]);
    const gone = replay(ENV, () => new Response("{}", { status: 410 }));
    await expect(resolveTickets(gone.ctx, refs, DEFAULTS)).resolves.toEqual([]);

    const body = `{"message":"Bad credentials ${TOKEN}"}`;
    const messages: string[] = [];
    for (const status of [401, 500]) {
      const run = replay(ENV, () => new Response(body, { status }));
      await resolveTickets(run.ctx, refs, DEFAULTS).catch((error: unknown) => {
        messages.push(String(error));
      });
    }
    const shape = replay(ENV, () => new Response("not json"));
    await resolveTickets(shape.ctx, refs, DEFAULTS).catch((error: unknown) => {
      messages.push(String(error));
    });
    expect(messages).toHaveLength(3);
    expect(messages[0]).toMatch(/HTTP 401.*GITHUB_TOKEN/);
    expect(messages[2]).toMatch(/unexpected shape/);
    expect(messages.join("\n")).not.toContain(TOKEN);
    expect(messages.join("\n")).not.toContain("Bad credentials");
  });
});

describe("requesters", () => {
  const refs = [
    { ref: "example/pebble#31", changeId: "pr:github:40" },
    { ref: "example/pebble#12", changeId: "pr:github:41" },
  ];

  it("reports the reporter and the people who reacted, as handles, without bots", async () => {
    const run = replay();
    const changes = await resolveTickets(run.ctx, refs, DEFAULTS, { requesters: true });
    expect(changes.map((change) => [change.id, change.requesters])).toEqual([
      ["ticket:github:31", [{ handle: "pebble-user" }, { handle: "streak-keeper" }]],
    ]);
    // Reactions are read for the issue only, not for a number that is a pull request.
    const paths = run.requests.map((request) => request.url.pathname);
    expect(paths).toContain("/repos/example/pebble/issues/31/reactions");
    expect(paths).not.toContain("/repos/example/pebble/issues/12/reactions");
    const reactions = run.requests.find((r) => r.url.pathname.endsWith("/reactions"));
    expect(reactions?.method).toBe("GET");
    expect(reactions?.redirect).toBe("manual");
    // GitHub never gives an email here.
    expect(JSON.stringify(changes)).not.toContain("email");
    for (const change of changes) expect(CollectedChange.parse(change)).toEqual(change);
  });

  it("falls back to the issue author and warns once when reactions cannot be read", async () => {
    const run = replay();
    const inner = run.ctx.fetch;
    run.ctx.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
      String(input).endsWith("/reactions?per_page=100")
        ? new Response('{"message":"Server Error"}', { status: 503 })
        : inner(input, init)) as typeof globalThis.fetch;
    const twice = [...refs, { ref: "example/pebble#31", changeId: "pr:github:42" }];
    const changes = await resolveTickets(run.ctx, twice, DEFAULTS, { requesters: true });
    expect(changes.map((change) => [change.id, change.requesters])).toEqual([
      ["ticket:github:31", [{ handle: "pebble-user" }]],
    ]);
    const warnings = run.logged.filter((line) => /reactions could not be read/.test(line));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/HTTP 503/);
    const logs = run.logged.join("\n");
    expect(logs).not.toContain(TOKEN);
    expect(logs).not.toContain("pebble-user");
    expect(logs).not.toContain("Server Error");
  });

  it("stops when the run is cancelled while reading reactions", async () => {
    const run = replay();
    const controller = new AbortController();
    run.ctx.signal = controller.signal;
    const inner = run.ctx.fetch;
    run.ctx.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes("/reactions")) {
        controller.abort();
        throw new DOMException("The operation was aborted.", "AbortError");
      }
      return inner(input, init);
    }) as typeof globalThis.fetch;
    await expect(resolveTickets(run.ctx, refs, DEFAULTS, { requesters: true })).rejects.toThrow(
      /aborted/,
    );
  });

  it("reads no reactions and keeps no one when requesters are off", async () => {
    const run = replay();
    const changes = await resolveTickets(run.ctx, refs, DEFAULTS);
    expect(run.requests.some((request) => request.url.pathname.endsWith("/reactions"))).toBe(false);
    expect(changes.every((change) => change.requesters === undefined)).toBe(true);
  });
});
