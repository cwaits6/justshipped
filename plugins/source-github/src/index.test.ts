// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import {
  buildFixtureRepo,
  type FixtureName,
  type FixtureRepo,
  isolatedGitEnv,
} from "@justshipped/core/testing";
import { CollectedChange, type Ctx, type Range } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { githubSource } from "./index";

const TOKEN = "pebble-test-token-value";
const RANGE: Range = { from: "v1.0.0", to: "v1.1.0" };
const used = ["squash-merge", "merge-commits"] as const satisfies readonly FixtureName[];
type Used = (typeof used)[number];

interface Built {
  repo: FixtureRepo;
  /** Commit sha by subject, for every commit in the fixture. */
  shas: Map<string, string>;
}
const built = new Map<Used, Built>();

// Builds git repos: seconds on a loaded machine, past the 10s default.
beforeAll(async () => {
  await Promise.all(
    used.map(async (name) => {
      const repo = await buildFixtureRepo(name);
      const env = await isolatedGitEnv(join(dirname(repo.dir), "home"));
      const { stdout } = await promisify(execFile)("git", ["log", "--all", "--format=%H %s"], {
        cwd: repo.dir,
        env,
      });
      const shas = new Map<string, string>();
      for (const line of stdout.split("\n").filter(Boolean)) {
        shas.set(line.slice(41), line.slice(0, 40));
      }
      built.set(name, { repo, shas });
    }),
  );
}, 60_000);
afterAll(async () => {
  for (const { repo } of built.values()) await repo.cleanup();
});

function fixtureOf(name: Used): Built {
  const fixture = built.get(name);
  if (fixture === undefined) throw new Error(`Fixture ${name} was not built`);
  return fixture;
}

interface Run {
  ctx: Ctx;
  requests: { url: string; headers: Headers }[];
  logged: string[];
  id(subject: string): string;
}

/**
 * Replays `__fixtures__/<name>.json`, recorded per commit subject, for the fixture repo's shas.
 * Any other URL rejects, so a request to the network would fail the test.
 */
function replay(name: Used, env: (name: string) => string | undefined = () => undefined): Run {
  const { repo, shas } = fixtureOf(name);
  const recorded = JSON.parse(
    readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"),
  ) as Record<string, unknown[]>;
  const bySha = new Map<string, unknown[]>();
  for (const [subject, pulls] of Object.entries(recorded)) {
    const sha = shas.get(subject);
    if (sha === undefined) throw new Error(`No commit "${subject}" in fixture ${name}`);
    bySha.set(sha, pulls);
  }
  const requests: Run["requests"] = [];
  const logged: string[] = [];
  const log = (message: string) => void logged.push(message);
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, headers: new Headers(init?.headers) });
    const match =
      /^https:\/\/api\.github\.com\/repos\/example\/pebble\/commits\/([0-9a-f]{40})\/pulls\?per_page=100$/.exec(
        url,
      );
    const pulls = match?.[1] === undefined ? undefined : bySha.get(match[1]);
    if (pulls === undefined) throw new Error(`Unexpected request to ${url}`);
    return Response.json(pulls);
  }) as typeof globalThis.fetch;
  return {
    ctx: {
      cwd: repo.dir,
      signal: new AbortController().signal,
      env,
      fetch,
      logger: { debug: log, info: log, warn: log, error: log },
    },
    requests,
    logged,
    id: (subject) => `commit:${shas.get(subject)}`,
  };
}

async function collect(run: Run, settings: Record<string, unknown> = {}) {
  const parsed = githubSource.settings.parse({ repo: "example/pebble", ...settings });
  const changes = await githubSource.collect(run.ctx, RANGE, parsed);
  for (const change of changes) expect(CollectedChange.parse(change)).toEqual(change);
  return changes;
}

describe("githubSource", () => {
  it("maps each squash-merged commit to its pull request", async () => {
    const run = replay("squash-merge");
    const changes = await collect(run);
    expect(changes).toEqual([
      {
        id: "pr:github:15",
        source: "github",
        title: "docs: explain reminder settings",
        url: "https://github.com/example/pebble/pull/15",
        labels: ["release:skip"],
        paths: ["README.md"],
        author: "pebble-maintainer",
        type: "docs",
        breaking: false,
        linked: [run.id("docs: explain reminder settings (#15)")],
        hints: { prNumbers: [], ticketRefs: [] },
      },
      {
        id: "pr:github:13",
        source: "github",
        title: "fix(reminders): stop duplicate reminder notifications",
        body: "Closes #10 and resolves #11.",
        url: "https://github.com/example/pebble/pull/13",
        labels: [],
        paths: ["src/reminders.ts"],
        author: "pebble-contributor",
        authorRole: "outside",
        type: "fix",
        scope: "reminders",
        breaking: false,
        linked: [
          run.id("fix: stop duplicate reminder notifications (#13)"),
          "issue:github:10",
          "issue:github:11",
        ],
        hints: { prNumbers: [], ticketRefs: [] },
      },
      {
        id: "pr:github:12",
        source: "github",
        title: "feat: add streak reminders",
        body: "Remind people in the evening before a streak would break.\n\nFixes #9\nCloses PEB-88",
        url: "https://github.com/example/pebble/pull/12",
        labels: ["release:public", "area:reminders"],
        paths: ["src/reminders.ts"],
        author: "pebble-maintainer",
        authorRole: "maintainer",
        type: "feat",
        breaking: false,
        linked: [run.id("feat: add streak reminders (#12)"), "issue:github:9"],
        hints: { prNumbers: [], ticketRefs: ["PEB-88"] },
      },
    ]);
    expect(run.requests).toHaveLength(3);
    // The recorded payload of #15 carries no association, so its author's role stays unknown.
    expect(changes[0]).not.toHaveProperty("authorRole");
  });

  it("maps merge-commit history to pull requests, once each, merged only", async () => {
    const run = replay("merge-commits");
    const changes = await collect(run);
    expect(changes).toMatchObject([
      {
        id: "pr:github:16",
        title: "docs: reword the reminder settings help",
        type: "docs",
        paths: ["README.md"],
        linked: [run.id("docs: reword the reminder settings help")],
      },
      {
        id: "pr:github:14",
        title: "Show streaks on the home screen",
        body: "Fixes #7",
        labels: ["release:public"],
        paths: ["src/streaks.ts"],
        linked: [
          run.id("fix: reset the streak after a missed day"),
          run.id("feat: show the current streak on the home screen"),
          "issue:github:7",
        ],
      },
    ]);
    expect(changes).toHaveLength(2);
    expect(changes[0]?.body).toBeUndefined();
    expect(changes[1]?.type).toBeUndefined();
    // One lookup per non-merge commit; the two merge commits are not looked up.
    expect(run.requests).toHaveLength(4);
    const direct = run.id("fix: keep the habit list in creation order");
    expect(changes.flatMap((change) => change.linked)).not.toContain(direct);
  });

  it("looks up only commits touching the path globs", async () => {
    const run = replay("squash-merge");
    const changes = await collect(run, { paths: ["README.md"] });
    expect(changes.map((change) => change.id)).toEqual(["pr:github:15"]);
    expect(run.requests).toHaveLength(1);
  });

  it("sends no Authorization header when the token env var is unset or empty", async () => {
    for (const env of [() => undefined, () => ""]) {
      const run = replay("squash-merge", env);
      await collect(run);
      expect(run.requests).toHaveLength(3);
      for (const request of run.requests) expect(request.headers.has("authorization")).toBe(false);
    }
  });

  it("reads the token from the configured env var and never logs it", async () => {
    const asked: string[] = [];
    const run = replay("squash-merge", (name) => {
      asked.push(name);
      return name === "PEBBLE_GITHUB_TOKEN" ? TOKEN : undefined;
    });
    await collect(run, { token_env: "PEBBLE_GITHUB_TOKEN" });
    expect(asked).toEqual(["PEBBLE_GITHUB_TOKEN"]);
    for (const request of run.requests) {
      expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    }
    expect(run.logged.length).toBeGreaterThan(0);
    expect(run.logged.join("\n")).not.toContain(TOKEN);
  });

  it("requires repo as owner/name", () => {
    expect(githubSource.settings.safeParse({}).success).toBe(false);
    expect(githubSource.settings.safeParse({ repo: "pebble" }).success).toBe(false);
    expect(githubSource.settings.parse({ repo: "example/pebble" })).toEqual({
      repo: "example/pebble",
      token_env: "GITHUB_TOKEN",
      api_url: "https://api.github.com",
      paths: [],
      issue_repos: [],
      max_tickets: 50,
    });
  });

  it("refuses an api_url that could steer the request or leak the token", () => {
    for (const api_url of [
      "http://api.github.com",
      "https://api.github.com?x=1",
      "https://api.github.com#x",
      "https://api.github.com?",
      "https://api.github.com#",
      "https://user:pass@api.github.com",
      "https://user@api.github.com",
      "https://:pass@api.github.com",
      "file:///etc",
      "not-a-url",
    ]) {
      expect(githubSource.settings.safeParse({ repo: "example/pebble", api_url }).success).toBe(
        false,
      );
    }
    expect(
      githubSource.settings.safeParse({
        repo: "example/pebble",
        api_url: "https://git.pebble.example.com/api/v3",
      }).success,
    ).toBe(true);
  });
});
