// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { CollectedChange, type Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { BATCH_SIZE, NEEDS_BATCH_SIZE, NEEDS_PER_ISSUE } from "./api";
import { linearSource, resolveTickets } from "./index";

const TOKEN = "lin_api_pebbletesttokenvalue";

interface Recorded {
  url: string;
  method: string | undefined;
  headers: Headers;
  body: { query: string; variables: { filter: { or: unknown[] }; first: number } };
}

interface Run {
  ctx: Ctx;
  requests: Recorded[];
  logged: string[];
}

/** Replays a recorded response for the Linear API. Any other URL rejects. */
function replay(
  fixture: string | (() => Response),
  env: Record<string, string> = { LINEAR_API_KEY: TOKEN },
): Run {
  const requests: Recorded[] = [];
  const logged: string[] = [];
  const log = (message: string) => void logged.push(message);
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url !== "https://api.linear.app/graphql") throw new Error(`Unexpected request to ${url}`);
    requests.push({
      url,
      method: init?.method,
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    });
    if (typeof fixture !== "string") return fixture();
    return new Response(
      readFileSync(new URL(`./__fixtures__/${fixture}.json`, import.meta.url), "utf8"),
      { headers: { "Content-Type": "application/json" } },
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

const settings = (input: unknown) => linearSource.settings.parse(input);
const PEB = settings({ team: "PEB" });

describe("linearSource", () => {
  it("is the linear source and collects nothing on its own", async () => {
    const run = replay("issues");
    expect(linearSource.id).toBe("linear");
    expect(linearSource.kind).toBe("source");
    await expect(linearSource.collect(run.ctx, { from: null, to: "v1.1.0" }, PEB)).resolves.toEqual(
      [],
    );
    expect(run.requests).toHaveLength(0);
  });

  it("accepts one team key or a list and defaults the token variable", () => {
    expect(settings({ team: "peb" })).toEqual({ team: "PEB", token_env: "LINEAR_API_KEY" });
    expect(settings({ team: ["PEB", "web"] }).team).toEqual(["PEB", "WEB"]);
    expect(() => settings({ team: "P.*" })).toThrow();
    expect(() => settings({ team: [] })).toThrow();
  });
});

describe("resolveTickets", () => {
  it("turns each ticket into a change linked to the changes that referenced it", async () => {
    const run = replay("issues");
    const changes = await resolveTickets(
      run.ctx,
      [
        { ref: "PEB-88", changeId: "pr:github:14" },
        { ref: "PEB-91", changeId: "commit:abc" },
        { ref: "peb-88", changeId: "commit:def" },
        { ref: "PEB-88", changeId: "pr:github:14" },
        { ref: "PEB-102", changeId: "pr:github:15" },
      ],
      PEB,
    );

    expect(changes).toEqual([
      {
        id: "ticket:linear:PEB-88",
        source: "linear",
        title: "Show the current streak on the home screen",
        body: "People open Pebble to see how long their streak is.\n\nShow it at the top of the home screen, next to today's habits.",
        url: "https://linear.app/pebble/issue/PEB-88/show-the-current-streak-on-the-home-screen",
        labels: ["feature", "release:public"],
        paths: [],
        breaking: false,
        linked: ["pr:github:14", "commit:def"],
        hints: { prNumbers: [], ticketRefs: [] },
      },
      {
        id: "ticket:linear:PEB-91",
        source: "linear",
        title: "Reminders fire an hour late after a clock change",
        url: "https://linear.app/pebble/issue/PEB-91/reminders-fire-an-hour-late-after-a-clock-change",
        labels: ["bug"],
        paths: [],
        breaking: false,
        linked: ["commit:abc"],
        hints: { prNumbers: [], ticketRefs: [] },
      },
      {
        id: "ticket:linear:PEB-102",
        source: "linear",
        title: "Export habits as CSV",
        url: "https://linear.app/pebble/issue/PEB-102/export-habits-as-csv",
        labels: [],
        paths: [],
        breaking: false,
        linked: ["pr:github:15"],
        hints: { prNumbers: [], ticketRefs: [] },
      },
    ]);
    for (const change of changes) expect(CollectedChange.parse(change)).toEqual(change);
  });

  it("looks up many identifiers in one request", async () => {
    const run = replay("two-teams");
    const changes = await resolveTickets(
      run.ctx,
      [
        { ref: "PEB-88", changeId: "pr:github:14" },
        { ref: "WEB-7", changeId: "pr:github:14" },
        { ref: "WEB-12", changeId: "pr:github:16" },
        { ref: "PEB-88", changeId: "pr:github:16" },
      ],
      settings({ team: ["PEB", "WEB"] }),
    );

    expect(run.requests).toHaveLength(1);
    const [request] = run.requests;
    expect(request?.method).toBe("POST");
    expect(request?.body.variables).toEqual({
      filter: {
        or: [
          { team: { key: { eq: "PEB" } }, number: { in: [88] } },
          { team: { key: { eq: "WEB" } }, number: { in: [7, 12] } },
        ],
      },
      first: 3,
    });
    // Identifiers travel as variables, never inside the query text.
    expect(request?.body.query).not.toMatch(/PEB|WEB|88/);
    expect(changes.map((change) => change.id)).toEqual([
      "ticket:linear:PEB-88",
      "ticket:linear:WEB-7",
      "ticket:linear:WEB-12",
    ]);
    expect(changes[0]?.linked).toEqual(["pr:github:14", "pr:github:16"]);
  });

  it("splits a large lookup so each request stays inside Linear's complexity limit", async () => {
    const run = replay("only-88");
    const refs = Array.from({ length: BATCH_SIZE + 1 }, (_, index) => ({
      ref: `PEB-${index + 1}`,
      changeId: "commit:abc",
    }));
    await resolveTickets(run.ctx, refs, PEB);

    expect(run.requests.map((request) => request.body.variables.first)).toEqual([BATCH_SIZE, 1]);
    const labels = /labels\(first: (\d+)\)/.exec(run.requests[0]?.body.query ?? "");
    // Linear's cost rules: 1 point per object, 0.1 per field, connections multiply their children.
    const perIssue = 1 + 4 * 0.1 + Number(labels?.[1]) * 1.1;
    expect(BATCH_SIZE * perIssue).toBeLessThan(10_000);
  });

  it("skips ticket numbers Linear cannot hold instead of failing the lookup", async () => {
    const run = replay("only-88");
    const changes = await resolveTickets(
      run.ctx,
      [
        { ref: "PEB-2147483648", changeId: "commit:abc" },
        { ref: "PEB-99999999999999999999", changeId: "commit:abc" },
        { ref: "PEB-88", changeId: "commit:abc" },
      ],
      PEB,
    );
    expect(run.requests[0]?.body.variables.filter.or).toEqual([
      { team: { key: { eq: "PEB" } }, number: { in: [88] } },
    ]);
    expect(changes.map((change) => change.id)).toEqual(["ticket:linear:PEB-88"]);
  });

  it("ignores identifiers Linear does not have, and tickets nobody asked for", async () => {
    const run = replay("only-88");
    const changes = await resolveTickets(
      run.ctx,
      [
        { ref: "PEB-999", changeId: "commit:abc" },
        { ref: "PEB-88", changeId: "commit:abc" },
      ],
      PEB,
    );
    expect(changes.map((change) => change.id)).toEqual(["ticket:linear:PEB-88"]);
    expect(run.requests).toHaveLength(1);
  });

  it("never asks about references outside the configured teams", async () => {
    const run = replay("only-88");
    await resolveTickets(
      run.ctx,
      [
        { ref: "UTF-8", changeId: "commit:abc" },
        { ref: "OPS-3", changeId: "commit:abc" },
        { ref: "PEB-88", changeId: "commit:abc" },
        { ref: "PEB-88; drop", changeId: "commit:abc" },
      ],
      PEB,
    );
    expect(run.requests[0]?.body.variables.filter.or).toEqual([
      { team: { key: { eq: "PEB" } }, number: { in: [88] } },
    ]);
  });

  it("makes no request and needs no token when nothing matches", async () => {
    const run = replay("issues", {});
    const refs = [
      { ref: "UTF-8", changeId: "commit:abc" },
      { ref: "ISO-8601", changeId: "commit:abc" },
    ];
    await expect(resolveTickets(run.ctx, refs, PEB)).resolves.toEqual([]);
    await expect(resolveTickets(run.ctx, [], PEB)).resolves.toEqual([]);
    expect(run.requests).toHaveLength(0);
  });

  it("sends a personal API key as-is and any other token as a bearer token", async () => {
    const refs = [{ ref: "PEB-88", changeId: "commit:abc" }];
    const key = replay("only-88");
    await resolveTickets(key.ctx, refs, PEB);
    expect(key.requests[0]?.headers.get("authorization")).toBe(TOKEN);

    const oauth = replay("only-88", { PEBBLE_LINEAR: "pebble-oauth-token" });
    await resolveTickets(oauth.ctx, refs, settings({ team: "PEB", token_env: "PEBBLE_LINEAR" }));
    expect(oauth.requests[0]?.headers.get("authorization")).toBe("Bearer pebble-oauth-token");
  });

  it("names the env var, not the token, when the token is missing", async () => {
    const run = replay("issues", {});
    await expect(
      resolveTickets(run.ctx, [{ ref: "PEB-88", changeId: "commit:abc" }], PEB),
    ).rejects.toThrow(/LINEAR_API_KEY/);
    expect(run.requests).toHaveLength(0);
  });

  it("keeps the token out of logs and errors", async () => {
    const refs = [{ ref: "PEB-88", changeId: "commit:abc" }];
    const runs = [
      replay("only-88"),
      replay(() => new Response("Unauthorized", { status: 401 })),
      replay(() => new Response("", { status: 429 })),
      replay("graphql-error"),
      replay(() => new Response("not json")),
    ];
    const messages: string[] = [];
    for (const run of runs) {
      await resolveTickets(run.ctx, refs, PEB).catch((error: unknown) => {
        messages.push(String(error));
      });
      messages.push(...run.logged);
      expect(JSON.stringify(run.requests.map((request) => request.body))).not.toContain(TOKEN);
    }
    expect(messages).toHaveLength(5);
    expect(messages[1]).toMatch(/HTTP 401.*LINEAR_API_KEY/);
    expect(messages[2]).toMatch(/rate limit/);
    expect(messages[3]).toMatch(/1 GraphQL errors/);
    expect(messages.join("\n")).not.toContain(TOKEN);
  });

  it("reports the customers who requested a ticket by name only, when asked", async () => {
    const run = replay("customer-needs");
    const refs = [
      { ref: "PEB-12", changeId: "pr:github:20" },
      { ref: "PEB-13", changeId: "pr:github:21" },
    ];
    const changes = await resolveTickets(run.ctx, refs, PEB, { requesters: true });
    expect(run.requests[0]?.body.query).toMatch(
      /needs\(first: 20\) \{ nodes \{ customer \{ name \} \} \}/,
    );
    // The request's own text, the customer's words, is never asked for.
    expect(run.requests[0]?.body.query).not.toMatch(/body/);
    // Repeats and a request with no customer are left out; a ticket nobody named is not returned.
    expect(changes.map((change) => [change.id, change.requesters])).toEqual([
      ["ticket:linear:PEB-12", [{ name: "Acme Gyms" }]],
      ["ticket:linear:PEB-13", [{ name: "Birch Studio" }]],
    ]);
    for (const change of changes) expect(CollectedChange.parse(change)).toEqual(change);
  });

  it("asks for no customers and keeps none when requesters are off", async () => {
    for (const options of [undefined, { requesters: false }]) {
      const run = replay("customer-needs");
      const changes = await resolveTickets(
        run.ctx,
        [{ ref: "PEB-12", changeId: "pr:github:20" }],
        PEB,
        options,
      );
      expect(run.requests[0]?.body.query).not.toMatch(/needs|customer/);
      expect(changes[0]?.requesters).toBeUndefined();
    }
  });

  it("keeps a lookup with customer requests inside Linear's complexity limit", async () => {
    const run = replay("only-88");
    const refs = Array.from({ length: NEEDS_BATCH_SIZE + 1 }, (_, index) => ({
      ref: `PEB-${index + 1}`,
      changeId: "commit:abc",
    }));
    await resolveTickets(run.ctx, refs, PEB, { requesters: true });
    expect(run.requests.map((request) => request.body.variables.first)).toEqual([
      NEEDS_BATCH_SIZE,
      1,
    ]);
    const perIssue = 1 + 4 * 0.1 + 50 * 1.1 + NEEDS_PER_ISSUE * 2.1;
    expect(NEEDS_BATCH_SIZE * perIssue).toBeLessThan(10_000);
  });
});
