// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fetchCommitPull, type GiteaClient, listClosedPulls } from "./api";

const SHA = "a".repeat(40);
const TOKEN = "pebble-test-token-value";
const ROOT = "https://git.pebble.example.com/api/v1";
const LOOKUP = `${ROOT}/repos/example/pebble/commits/${SHA}/pull`;
const LIST = `${ROOT}/repos/example/pebble/pulls?state=closed&sort=recentupdate&limit=50&page=1`;

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));
}

function client(token?: string, apiUrl = ROOT): GiteaClient {
  return { apiUrl, owner: "example", repo: "pebble", token, tokenEnv: "GITEA_TOKEN" };
}

/** Serves the given responses by exact URL; any other URL fails the test. */
function replay(responses: Record<string, () => Response>) {
  const requests: { url: string; headers: Headers }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, headers: new Headers(init?.headers) });
    const respond = responses[url];
    if (respond === undefined) throw new Error(`Unexpected request to ${url}`);
    return respond();
  }) as typeof globalThis.fetch;
  return { requests, ctx: { fetch, signal: new AbortController().signal } };
}

describe("fetchCommitPull", () => {
  it.each(["gitea", "forgejo"])(
    "reads the one pull request a %s server answers with",
    async (forge) => {
      const recorded = fixture(`${forge}-squash-merge`) as Record<string, unknown>;
      const { ctx } = replay({
        [LOOKUP]: () => Response.json(recorded["feat: add streak reminders (#12)"]),
      });
      const pull = await fetchCommitPull(ctx, client(), SHA);
      expect(pull).toMatchObject({
        number: 12,
        title: "feat: add streak reminders",
        merged: true,
        user: { login: "pebble-maintainer" },
        labels: [{ name: "release:public" }, { name: "area:reminders" }],
      });
    },
  );

  it("answers null for 404: no pull request, or a server without the lookup", async () => {
    const { ctx } = replay({ [LOOKUP]: () => Response.json({ message: "" }, { status: 404 }) });
    expect(await fetchCommitPull(ctx, client(), SHA)).toBeNull();
  });

  it("sends the token as a token header, or no header without one", async () => {
    const anonymous = replay({ [LOOKUP]: () => new Response("", { status: 404 }) });
    await fetchCommitPull(anonymous.ctx, client(), SHA);
    expect(anonymous.requests[0]?.headers.has("authorization")).toBe(false);

    const authed = replay({ [LOOKUP]: () => new Response("", { status: 404 }) });
    await fetchCommitPull(authed.ctx, client(TOKEN), SHA);
    expect(authed.requests[0]?.headers.get("authorization")).toBe(`token ${TOKEN}`);
  });

  it("uses an instance served under a subpath", async () => {
    const root = "https://pebble.example.com/git/api/v1";
    const url = `${root}/repos/example/pebble/commits/${SHA}/pull`;
    const { ctx, requests } = replay({ [url]: () => new Response("", { status: 404 }) });
    await fetchCommitPull(ctx, client(undefined, root), SHA);
    expect(requests).toHaveLength(1);
  });

  it("reports failures by status and path, naming the env var and never the token", async () => {
    for (const status of [401, 403, 500]) {
      const { ctx } = replay({ [LOOKUP]: () => new Response("{}", { status }) });
      const error = await fetchCommitPull(ctx, client(TOKEN), SHA).catch((e: Error) => e);
      expect(String(error)).toContain(`HTTP ${status} for /api/v1/repos/example/pebble/commits/`);
      expect(String(error)).not.toContain(TOKEN);
      if (status !== 500) expect(String(error)).toContain("GITEA_TOKEN");
    }
  });

  it("says a 429 response is a rate limit", async () => {
    const respond = () => new Response("", { status: 429 });
    const anonymous = replay({ [LOOKUP]: respond });
    await expect(fetchCommitPull(anonymous.ctx, client(), SHA)).rejects.toThrow(
      /rate limit reached.*unauthenticated.*GITEA_TOKEN/,
    );
    const authed = replay({ [LOOKUP]: respond });
    const error = await fetchCommitPull(authed.ctx, client(TOKEN), SHA).catch((e: Error) => e);
    expect(String(error)).toMatch(/rate limit reached/);
    expect(String(error)).not.toContain(TOKEN);
  });
});

describe("listClosedPulls", () => {
  it("reads one page of closed pull requests", async () => {
    const { ctx, requests } = replay({
      [LIST]: () => Response.json(fixture("closed-pulls-page-1")),
    });
    const pulls = await listClosedPulls(ctx, client(TOKEN), 1);
    expect(pulls.map((pull) => [pull.number, pull.merged])).toEqual([
      [16, true],
      [17, false],
    ]);
    expect(requests[0]?.headers.get("authorization")).toBe(`token ${TOKEN}`);
  });

  it("a missing repository is an error that says what to check, without the token", async () => {
    const { ctx } = replay({ [LIST]: () => new Response("{}", { status: 404 }) });
    const error = await listClosedPulls(ctx, client(TOKEN), 1).catch((e: Error) => e);
    expect(String(error)).toContain("HTTP 404 for /api/v1/repos/example/pebble/pulls");
    expect(String(error)).toContain("Check the repo and host settings");
    expect(String(error)).not.toContain(TOKEN);
  });
});
