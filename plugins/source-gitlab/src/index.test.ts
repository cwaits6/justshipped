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
import { gitlabSource } from "./index";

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

interface ReplayOptions {
  env?: (name: string) => string | undefined;
  /** The API root requests must go to. */
  apiUrl?: string;
}

/**
 * Replays `__fixtures__/<name>.json`, recorded per commit subject, for the fixture repo's shas.
 * Any other URL rejects, so a request to the network or to another host would fail the test.
 */
function replay(name: Used, options: ReplayOptions = {}): Run {
  const { env = () => undefined, apiUrl = "https://gitlab.com/api/v4" } = options;
  const { repo, shas } = fixtureOf(name);
  const recorded = JSON.parse(
    readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"),
  ) as Record<string, unknown[]>;
  const bySha = new Map<string, unknown[]>();
  for (const [subject, found] of Object.entries(recorded)) {
    const sha = shas.get(subject);
    if (sha === undefined) throw new Error(`No commit "${subject}" in fixture ${name}`);
    bySha.set(sha, found);
  }
  const prefix = `${apiUrl}/projects/example%2Fpebble/repository/commits/`;
  const requests: Run["requests"] = [];
  const logged: string[] = [];
  const log = (message: string) => void logged.push(message);
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, headers: new Headers(init?.headers) });
    const match = url.startsWith(prefix)
      ? /^([0-9a-f]{40})\/merge_requests\?per_page=100&page=1$/.exec(url.slice(prefix.length))
      : null;
    const found = match?.[1] === undefined ? undefined : bySha.get(match[1]);
    if (found === undefined) throw new Error(`Unexpected request to ${url}`);
    return Response.json(found, { headers: { "x-page": "1", "x-next-page": "" } });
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
  const parsed = gitlabSource.settings.parse({ project: "example/pebble", ...settings });
  const changes = await gitlabSource.collect(run.ctx, RANGE, parsed);
  for (const change of changes) expect(CollectedChange.parse(change)).toEqual(change);
  return changes;
}

describe("gitlabSource", () => {
  it("maps each squash-merged commit to its merge request", async () => {
    const run = replay("squash-merge");
    const changes = await collect(run);
    expect(changes).toEqual([
      {
        id: "mr:gitlab:15",
        source: "gitlab",
        title: "docs: explain reminder settings",
        url: "https://gitlab.com/example/pebble/-/merge_requests/15",
        labels: ["release:skip"],
        paths: ["README.md"],
        author: "pebble-maintainer",
        type: "docs",
        breaking: false,
        linked: [run.id("docs: explain reminder settings (#15)")],
        hints: { prNumbers: [], ticketRefs: [] },
      },
      {
        id: "mr:gitlab:13",
        source: "gitlab",
        title: "fix(reminders): stop duplicate reminder notifications",
        body: "Closes #10 and resolves #11.",
        url: "https://gitlab.com/example/pebble/-/merge_requests/13",
        labels: [],
        paths: ["src/reminders.ts"],
        author: "pebble-contributor",
        type: "fix",
        scope: "reminders",
        breaking: false,
        linked: [
          run.id("fix: stop duplicate reminder notifications (#13)"),
          "issue:gitlab:10",
          "issue:gitlab:11",
        ],
        hints: { prNumbers: [], ticketRefs: [] },
      },
      {
        id: "mr:gitlab:12",
        source: "gitlab",
        title: "feat: add streak reminders",
        body: "Remind people in the evening before a streak would break.\n\nFixes #9\nCloses PEB-88",
        url: "https://gitlab.com/example/pebble/-/merge_requests/12",
        labels: ["release:public", "area:reminders"],
        paths: ["src/reminders.ts"],
        author: "pebble-maintainer",
        type: "feat",
        breaking: false,
        linked: [run.id("feat: add streak reminders (#12)"), "issue:gitlab:9"],
        hints: { prNumbers: [], ticketRefs: ["PEB-88"] },
      },
    ]);
    expect(run.requests).toHaveLength(3);
  });

  it("maps merge-commit history to merge requests, once each, merged only", async () => {
    const run = replay("merge-commits");
    const changes = await collect(run);
    expect(changes.map((change) => change.id)).toEqual(["mr:gitlab:16", "mr:gitlab:14"]);
    expect(changes[0]).toMatchObject({
      title: "docs: reword the reminder settings help",
      type: "docs",
      paths: ["README.md"],
    });
    expect(changes[0]?.body).toBeUndefined();
    expect([...(changes[0]?.linked ?? [])].sort()).toEqual(
      [
        run.id("Merge pull request #16 from example/reminder-copy"),
        run.id("docs: reword the reminder settings help"),
      ].sort(),
    );
    expect(changes[1]).toMatchObject({
      title: "Show streaks on the home screen",
      body: "Implements #7",
      labels: ["release:public"],
      paths: ["src/streaks.ts"],
    });
    expect(changes[1]?.type).toBeUndefined();
    const linked = changes[1]?.linked ?? [];
    expect(linked.at(-1)).toBe("issue:gitlab:7");
    expect(linked.slice(0, -1).sort()).toEqual(
      [
        run.id("Merge pull request #14 from example/streaks"),
        run.id("fix: reset the streak after a missed day"),
        run.id("feat: show the current streak on the home screen"),
      ].sort(),
    );
    // One lookup per commit, the two merge commits included.
    expect(run.requests).toHaveLength(6);
    const direct = run.id("fix: keep the habit list in creation order");
    expect(changes.flatMap((change) => change.linked)).not.toContain(direct);
  });

  it("looks up only commits touching the path globs", async () => {
    const run = replay("squash-merge");
    const changes = await collect(run, { paths: ["README.md"] });
    expect(changes.map((change) => change.id)).toEqual(["mr:gitlab:15"]);
    expect(run.requests).toHaveLength(1);
  });

  it.each([
    ["https://gitlab.pebble.example.com", "https://gitlab.pebble.example.com/api/v4"],
    ["https://pebble.example.com/gitlab/", "https://pebble.example.com/gitlab/api/v4"],
  ])("sends every request to the self-managed host %s", async (host, apiUrl) => {
    const run = replay("squash-merge", {
      apiUrl,
      env: (name) => (name === "GITLAB_TOKEN" ? TOKEN : undefined),
    });
    const changes = await collect(run, { host });
    expect(changes.map((change) => change.id)).toEqual([
      "mr:gitlab:15",
      "mr:gitlab:13",
      "mr:gitlab:12",
    ]);
    expect(run.requests).toHaveLength(3);
    for (const request of run.requests) {
      expect(request.url.startsWith(`${apiUrl}/projects/example%2Fpebble/`)).toBe(true);
      expect(request.url).not.toContain("gitlab.com");
      expect(request.headers.get("private-token")).toBe(TOKEN);
    }
  });

  it("sends no token header when the token env var is unset or empty", async () => {
    for (const env of [() => undefined, () => ""]) {
      const run = replay("squash-merge", { env });
      await collect(run);
      expect(run.requests).toHaveLength(3);
      for (const request of run.requests) {
        expect(request.headers.has("private-token")).toBe(false);
        expect(request.headers.has("job-token")).toBe(false);
      }
    }
  });

  it("reads the token from the configured env var and never logs or returns it", async () => {
    const asked: string[] = [];
    const run = replay("squash-merge", {
      env: (name) => {
        asked.push(name);
        return name === "PEBBLE_GITLAB_TOKEN" ? TOKEN : undefined;
      },
    });
    const changes = await collect(run, { token_env: "PEBBLE_GITLAB_TOKEN" });
    expect(asked).toEqual(["PEBBLE_GITLAB_TOKEN"]);
    for (const request of run.requests) {
      expect(request.headers.get("private-token")).toBe(TOKEN);
      expect(request.url).not.toContain(TOKEN);
    }
    expect(run.logged.length).toBeGreaterThan(0);
    expect(run.logged.join("\n")).not.toContain(TOKEN);
    expect(JSON.stringify(changes)).not.toContain(TOKEN);
  });

  it("sends a CI job token in the JOB-TOKEN header", async () => {
    const run = replay("squash-merge", {
      env: (name) => (name === "CI_JOB_TOKEN" ? TOKEN : undefined),
    });
    await collect(run, { token_env: "CI_JOB_TOKEN" });
    for (const request of run.requests) {
      expect(request.headers.get("job-token")).toBe(TOKEN);
      expect(request.headers.has("private-token")).toBe(false);
    }
  });

  it("requires project as a path or an id, and a plain https host address", () => {
    expect(gitlabSource.settings.safeParse({}).success).toBe(false);
    for (const project of ["pebble", "../..", "example/..", "example/pebble?x=1", "/example"]) {
      expect(gitlabSource.settings.safeParse({ project }).success).toBe(false);
    }
    for (const project of ["77", "example/pebble", "example/apps/pebble"]) {
      expect(gitlabSource.settings.safeParse({ project }).success).toBe(true);
    }
    for (const host of [
      "not-a-url",
      "http://gitlab.com",
      "https://gitlab.com?x=1",
      "https://gitlab.com#x",
      "https://user:pass@gitlab.com",
      "https://:pass@gitlab.com",
      "https://gitlab.com?",
      "https://gitlab.com/#",
      "file:///etc",
    ]) {
      expect(gitlabSource.settings.safeParse({ project: "example/pebble", host }).success).toBe(
        false,
      );
    }
    expect(gitlabSource.settings.parse({ project: "example/pebble" })).toEqual({
      project: "example/pebble",
      host: "https://gitlab.com",
      token_env: "GITLAB_TOKEN",
      paths: [],
    });
  });
});
