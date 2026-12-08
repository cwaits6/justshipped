// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { CollectedChange, type Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { adfToText, MAX_TEXT } from "./adf";
import { jiraSource, resolveTickets } from "./index";

// Invented site and credentials: pebble-example.atlassian.net does not belong to anyone.
const HOST = "https://pebble-example.atlassian.net";
const EMAIL = "release-bot@pebble.example.com";
const TOKEN = "pebble-jira-test-token-value";
const ENV = { JIRA_EMAIL: EMAIL, JIRA_API_TOKEN: TOKEN };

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

/** Replays `__fixtures__/<KEY>.json` for each issue; a key with no fixture answers 404. */
function replay(env: Record<string, string> = ENV, respond?: (key: string) => Response): Run {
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
    const key = decodeURIComponent(url.pathname.replace("/rest/api/3/issue/", ""));
    if (respond !== undefined) return respond(key);
    try {
      return new Response(
        readFileSync(new URL(`./__fixtures__/${key}.json`, import.meta.url), "utf8"),
        { headers: { "Content-Type": "application/json" } },
      );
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

const settings = (input: object) => jiraSource.settings.parse({ host: HOST, ...input });
const PEB = settings({ project: "PEB" });

describe("jiraSource settings", () => {
  it("is the jira source and collects nothing on its own", async () => {
    const run = replay();
    expect(jiraSource.id).toBe("jira");
    await expect(jiraSource.collect(run.ctx, { from: null, to: "v1.1.0" }, PEB)).resolves.toEqual(
      [],
    );
    expect(run.requests).toHaveLength(0);
  });

  it("takes one project key or a list and defaults the variables", () => {
    expect(settings({ project: "peb" })).toEqual({
      host: HOST,
      project: "PEB",
      email_env: "JIRA_EMAIL",
      token_env: "JIRA_API_TOKEN",
      max_tickets: 50,
    });
    expect(settings({ project: ["PEB", "web"] }).project).toEqual(["PEB", "WEB"]);
    expect(() => settings({ project: "P.*" })).toThrow();
    expect(() => settings({ project: [] })).toThrow();
  });

  it("accepts only an https site with no path, query or credentials", () => {
    expect(settings({ project: "PEB", host: `${HOST}/` }).host).toBe(HOST);
    for (const host of [
      "http://pebble-example.atlassian.net",
      `${HOST}/jira`,
      `${HOST}?x=1`,
      `${HOST}#`,
      "https://user:pass@pebble-example.atlassian.net",
      "not a url",
    ]) {
      expect(() => settings({ project: "PEB", host })).toThrow();
    }
  });
});

describe("resolveTickets", () => {
  it("turns each issue into a change linked to the changes that referenced it", async () => {
    const run = replay();
    const changes = await resolveTickets(
      run.ctx,
      [
        { ref: "PEB-123", changeId: "pr:github:14" },
        { ref: "PEB-124", changeId: "commit:abc" },
        { ref: "peb-123", changeId: "commit:def" },
        { ref: "PEB-123", changeId: "pr:github:14" },
      ],
      PEB,
    );

    expect(changes).toEqual([
      {
        id: "ticket:jira:PEB-123",
        source: "jira",
        title: "Show the current streak on the home screen",
        body: "People open Pebble to see how long their streak is.\n\nDone when\n\n- The streak shows at the top\n- Asked for by @Pat\n  see https://pebble.example.com/streaks",
        url: `${HOST}/browse/PEB-123`,
        labels: ["release:public", "streaks"],
        paths: [],
        breaking: false,
        type: "feat",
        linked: ["pr:github:14", "commit:def"],
        hints: { prNumbers: [], ticketRefs: [] },
      },
      {
        id: "ticket:jira:PEB-124",
        source: "jira",
        title: "Reminders fire an hour late after a clock change",
        url: `${HOST}/browse/PEB-124`,
        labels: [],
        paths: [],
        breaking: false,
        type: "fix",
        linked: ["commit:abc"],
        hints: { prNumbers: [], ticketRefs: [] },
      },
    ]);
    for (const change of changes) expect(CollectedChange.parse(change)).toEqual(change);
  });

  it("reads each issue with one GET and Basic credentials, never following a redirect", async () => {
    const run = replay();
    await resolveTickets(run.ctx, [{ ref: "PEB-123", changeId: "commit:abc" }], PEB);
    expect(run.requests).toHaveLength(1);
    const [request] = run.requests;
    expect(request?.method).toBe("GET");
    expect(request?.redirect).toBe("manual");
    expect(request?.url.pathname).toBe("/rest/api/3/issue/PEB-123");
    expect(request?.url.searchParams.get("fields")).toBe("summary,description,labels,issuetype");
    expect(request?.headers.get("authorization")).toBe(`Basic ${btoa(`${EMAIL}:${TOKEN}`)}`);
  });

  it("ignores keys Jira does not have, and a moved issue's redirect", async () => {
    const run = replay(ENV, (key) =>
      key === "PEB-7"
        ? new Response(null, { status: 301, headers: { Location: `${HOST}/rest/api/3/issue/1` } })
        : key === "PEB-123"
          ? new Response(
              readFileSync(new URL("./__fixtures__/PEB-123.json", import.meta.url), "utf8"),
            )
          : new Response("{}", { status: 404 }),
    );
    const changes = await resolveTickets(
      run.ctx,
      [
        { ref: "PEB-999", changeId: "commit:abc" },
        { ref: "PEB-7", changeId: "commit:abc" },
        { ref: "PEB-123", changeId: "commit:abc" },
      ],
      PEB,
    );
    expect(changes.map((change) => change.id)).toEqual(["ticket:jira:PEB-123"]);
  });

  it("never asks about references outside the configured projects", async () => {
    const run = replay();
    await resolveTickets(
      run.ctx,
      [
        { ref: "UTF-8", changeId: "commit:abc" },
        { ref: "OPS-3", changeId: "commit:abc" },
        { ref: "PEB-0", changeId: "commit:abc" },
        { ref: "PEB-123; drop", changeId: "commit:abc" },
        { ref: "../PEB-123", changeId: "commit:abc" },
        { ref: "PEB-123", changeId: "commit:abc" },
      ],
      PEB,
    );
    expect(run.requests.map((request) => request.url.pathname)).toEqual([
      "/rest/api/3/issue/PEB-123",
    ]);
  });

  it("looks up at most max_tickets issues and says so", async () => {
    const run = replay();
    const refs = Array.from({ length: 5 }, (_, index) => ({
      ref: `PEB-${index + 120}`,
      changeId: "commit:abc",
    }));
    const changes = await resolveTickets(
      run.ctx,
      refs,
      settings({ project: "PEB", max_tickets: 4 }),
    );
    expect(run.requests).toHaveLength(4);
    expect(changes.map((change) => change.id)).toEqual(["ticket:jira:PEB-123"]);
    expect(run.logged.join("\n")).toMatch(/5 tickets are referenced; only the first 4/);
  });

  it("makes no request and needs no credentials when nothing matches", async () => {
    const run = replay({});
    await expect(
      resolveTickets(run.ctx, [{ ref: "UTF-8", changeId: "commit:abc" }], PEB),
    ).resolves.toEqual([]);
    expect(run.requests).toHaveLength(0);
    expect(run.logged).toEqual([]);
  });

  it("warns with the variable names only and continues when a credential is missing", async () => {
    const run = replay({ JIRA_EMAIL: EMAIL });
    await expect(
      resolveTickets(run.ctx, [{ ref: "PEB-123", changeId: "commit:abc" }], PEB),
    ).resolves.toEqual([]);
    expect(run.requests).toHaveLength(0);
    expect(run.logged).toEqual([
      "Jira tickets are not looked up: set the JIRA_API_TOKEN environment variable.",
    ]);

    const none = replay({});
    await resolveTickets(none.ctx, [{ ref: "PEB-123", changeId: "commit:abc" }], PEB);
    expect(none.logged).toEqual([
      "Jira tickets are not looked up: set the JIRA_EMAIL and JIRA_API_TOKEN environment variables.",
    ]);
  });

  it("keeps the credentials and response bodies out of logs and errors", async () => {
    const refs = [{ ref: "PEB-123", changeId: "commit:abc" }];
    const secretBody = `{"errorMessages":["token ${TOKEN} rejected"]}`;
    const runs = [
      replay(),
      replay(ENV, () => new Response(secretBody, { status: 401 })),
      replay(ENV, () => new Response(secretBody, { status: 429 })),
      replay(ENV, () => new Response(secretBody, { status: 500 })),
      replay(ENV, () => new Response("not json")),
    ];
    const messages: string[] = [];
    for (const run of runs) {
      await resolveTickets(run.ctx, refs, PEB).catch((error: unknown) => {
        messages.push(String(error));
      });
      messages.push(...run.logged);
    }
    expect(messages).toHaveLength(5);
    expect(messages[1]).toMatch(/HTTP 401.*JIRA_EMAIL and JIRA_API_TOKEN/);
    expect(messages[2]).toMatch(/rate limit/);
    expect(messages[3]).toMatch(/HTTP 500\.$/);
    expect(messages[4]).toMatch(/unexpected shape/);
    const all = messages.join("\n");
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain(EMAIL);
    expect(all).not.toContain("rejected");
  });
});

describe("adfToText", () => {
  it("keeps a plain string and drops what is not a document", () => {
    expect(adfToText("  Plain v2 text  ")).toBe("Plain v2 text");
    expect(adfToText(null)).toBe("");
    expect(adfToText(42)).toBe("");
    expect(adfToText([{ type: "text", text: "x" }])).toBe("");
  });

  it("numbers ordered lists and keeps code and table text", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "orderedList",
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "One" }] }],
            },
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Two" }] }],
            },
          ],
        },
        { type: "codeBlock", content: [{ type: "text", text: "pebble --streak" }] },
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                {
                  type: "tableCell",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Cell" }] }],
                },
              ],
            },
          ],
        },
        { type: "paragraph", content: [{ type: "emoji", attrs: { shortName: ":fire:" } }] },
        { type: "rule" },
        { type: "mysteryBlock", content: [{ type: "text", text: "Kept" }] },
      ],
    };
    expect(adfToText(doc)).toBe("1. One\n2. Two\n\npebble --streak\n\nCell\n\n:fire:\n\nKept");
  });

  it("stops at a deep nesting and caps the length", () => {
    let deep: object = { type: "text", text: "bottom" };
    for (let index = 0; index < 10_000; index++) deep = { type: "blockquote", content: [deep] };
    expect(() => adfToText({ type: "doc", content: [deep] })).not.toThrow();
    expect(adfToText({ type: "doc", content: [deep] })).toBe("");

    const long = {
      type: "paragraph",
      content: [{ type: "text", text: "a".repeat(MAX_TEXT + 10) }],
    };
    expect(adfToText({ type: "doc", content: [long] })).toHaveLength(MAX_TEXT + 1);
  });
});

describe("requesters", () => {
  const refs = [
    { ref: "PEB-123", changeId: "pr:github:14" },
    { ref: "PEB-124", changeId: "pr:github:15" },
  ];

  it("reports the reporter, with an email only when Jira gives one", async () => {
    const run = replay();
    const changes = await resolveTickets(run.ctx, refs, PEB, { requesters: true });
    for (const request of run.requests) {
      expect(request.url.searchParams.get("fields")).toBe(
        "summary,description,labels,issuetype,reporter",
      );
    }
    expect(changes.map((change) => change.requesters)).toEqual([
      [{ name: "Dana Reyes", email: "dana@pebble-customer.example.com" }],
      [{ name: "Sam Okafor" }],
    ]);
    // The account id is never kept.
    expect(JSON.stringify(changes)).not.toContain("5b10a2844c20165700ede21g");
    for (const change of changes) expect(CollectedChange.parse(change)).toEqual(change);
  });

  it("asks for no reporter and keeps none when requesters are off", async () => {
    const run = replay();
    const changes = await resolveTickets(run.ctx, refs, PEB);
    for (const request of run.requests) {
      expect(request.url.searchParams.get("fields")).toBe("summary,description,labels,issuetype");
    }
    expect(changes.every((change) => change.requesters === undefined)).toBe(true);
  });
});
