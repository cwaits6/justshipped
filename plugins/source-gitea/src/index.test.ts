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
import { giteaSource } from "./index";

const TOKEN = "pebble-test-token-value";
const HOST = "https://git.pebble.example.com";
const API = `${HOST}/api/v1/repos/example/pebble`;
const RANGE: Range = { from: "v1.0.0", to: "v1.1.0" };
const used = ["squash-merge", "merge-commits"] as const satisfies readonly FixtureName[];
type Used = (typeof used)[number];
const forges = ["gitea", "forgejo"] as const;
type Forge = (typeof forges)[number];
const CLOSED_PAGES = ["closed-pulls-page-1", "closed-pulls-page-2"];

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

interface Pull {
  merge_commit_sha: string;
}

function fixture<T>(name: string): T {
  return JSON.parse(
    readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"),
  ) as T;
}

interface Options {
  /** Payload set for the commit lookup; `null` is a server without it (always 404). */
  forge?: Forge | null;
  /** Fixture names served as pages of the closed pull request list. */
  pages?: readonly string[];
  env?: (name: string) => string | undefined;
}

interface Run {
  ctx: Ctx;
  requests: { url: string; headers: Headers }[];
  logged: string[];
  id(subject: string): string;
}

/**
 * Replays the payloads in `__fixtures__`. They name each merge commit by its subject, which is
 * swapped here for the fixture repo's sha. Any URL that is not a commit lookup or a served page
 * rejects, so a request to the network would fail the test.
 */
function replay(name: Used, options: Options = {}): Run {
  const { repo, shas } = built.get(name) ?? fail(`Fixture ${name} was not built`);
  const withSha = <T extends Pull>(pull: T): T => ({
    ...pull,
    merge_commit_sha: shas.get(pull.merge_commit_sha) ?? pull.merge_commit_sha,
  });
  const forge = options.forge === undefined ? "gitea" : options.forge;
  const bySha = new Map<string, Pull>();
  if (forge !== null) {
    for (const pull of Object.values(fixture<Record<string, Pull>>(`${forge}-${name}`))) {
      const resolved = withSha(pull);
      if (!/^[0-9a-f]{40}$/.test(resolved.merge_commit_sha)) {
        fail(`No commit "${pull.merge_commit_sha}" in fixture ${name}`);
      }
      bySha.set(resolved.merge_commit_sha, resolved);
    }
  }
  const pages = (options.pages ?? []).map((page) => fixture<Pull[]>(page).map(withSha));

  const requests: Run["requests"] = [];
  const logged: string[] = [];
  const log = (message: string) => void logged.push(message);
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, headers: new Headers(init?.headers) });
    const lookup = /^\/commits\/([0-9a-f]{40})\/pull$/.exec(url.replace(API, ""));
    if (lookup?.[1] !== undefined) {
      const pull = bySha.get(lookup[1]);
      return pull === undefined
        ? Response.json({ message: "The target couldn't be found." }, { status: 404 })
        : Response.json(pull);
    }
    const list = /^\/pulls\?state=closed&sort=recentupdate&limit=50&page=(\d+)$/.exec(
      url.replace(API, ""),
    );
    const page = list?.[1] === undefined ? undefined : pages[Number(list[1]) - 1];
    if (page === undefined) throw new Error(`Unexpected request to ${url}`);
    return Response.json(page);
  }) as typeof globalThis.fetch;
  return {
    ctx: {
      cwd: repo.dir,
      signal: new AbortController().signal,
      env: options.env ?? (() => undefined),
      fetch,
      logger: { debug: log, info: log, warn: log, error: log },
    },
    requests,
    logged,
    id: (subject) => `commit:${shas.get(subject) ?? fail(`No commit "${subject}"`)}`,
  };
}

function fail(message: string): never {
  throw new Error(message);
}

async function collect(run: Run, settings: Record<string, unknown> = {}) {
  const parsed = giteaSource.settings.parse({ repo: "example/pebble", host: HOST, ...settings });
  const changes = await giteaSource.collect(run.ctx, RANGE, parsed);
  for (const change of changes) expect(CollectedChange.parse(change)).toEqual(change);
  return changes;
}

const MERGE_14 = "Merge pull request #14 from example/streaks";
const MERGE_16 = "Merge pull request #16 from example/reminder-copy";
const DIRECT = "fix: keep the habit list in creation order";

function expectMergeHistory(run: Run, changes: CollectedChange[]): void {
  expect(changes).toMatchObject([
    {
      id: "pr:gitea:16",
      source: "gitea",
      title: "docs: reword the reminder settings help",
      url: `${HOST}/example/pebble/pulls/16`,
      type: "docs",
      paths: ["README.md"],
    },
    {
      id: "pr:gitea:14",
      title: "Show streaks on the home screen",
      body: "Fixes #7",
      labels: ["release:public"],
      author: "pebble-contributor",
      paths: ["src/streaks.ts"],
    },
  ]);
  expect(changes).toHaveLength(2);
  expect(changes[0]?.linked).toEqual([
    run.id(MERGE_16),
    run.id("docs: reword the reminder settings help"),
  ]);
  expect(changes[1]?.linked[0]).toBe(run.id(MERGE_14));
  expect([...(changes[1]?.linked ?? [])].sort()).toEqual(
    [
      run.id(MERGE_14),
      run.id("fix: reset the streak after a missed day"),
      run.id("feat: show the current streak on the home screen"),
      "issue:gitea:7",
    ].sort(),
  );
  expect(changes[0]?.body).toBeUndefined();
  expect(changes[1]?.type).toBeUndefined();
  expect(changes.flatMap((change) => change.linked)).not.toContain(run.id(DIRECT));
}

describe("giteaSource", () => {
  it.each(forges)("maps each squash-merged commit to its pull request (%s)", async (forge) => {
    const run = replay("squash-merge", { forge });
    const changes = await collect(run);
    expect(changes).toEqual([
      {
        id: "pr:gitea:15",
        source: "gitea",
        title: "docs: explain reminder settings",
        url: `${HOST}/example/pebble/pulls/15`,
        labels: ["release:skip"],
        paths: ["README.md"],
        author: "pebble-maintainer",
        type: "docs",
        breaking: false,
        linked: [run.id("docs: explain reminder settings (#15)")],
        hints: { prNumbers: [], ticketRefs: [] },
      },
      {
        id: "pr:gitea:13",
        source: "gitea",
        title: "fix(reminders): stop duplicate reminder notifications",
        body: "Closes #10 and resolves #11.",
        url: `${HOST}/example/pebble/pulls/13`,
        labels: [],
        paths: ["src/reminders.ts"],
        author: "pebble-contributor",
        type: "fix",
        scope: "reminders",
        breaking: false,
        linked: [
          run.id("fix: stop duplicate reminder notifications (#13)"),
          "issue:gitea:10",
          "issue:gitea:11",
        ],
        hints: { prNumbers: [], ticketRefs: [] },
      },
      {
        id: "pr:gitea:12",
        source: "gitea",
        title: "feat: add streak reminders",
        body: "Remind people in the evening before a streak would break.\n\nFixes #9\nCloses PEB-88",
        url: `${HOST}/example/pebble/pulls/12`,
        labels: ["release:public", "area:reminders"],
        paths: ["src/reminders.ts"],
        author: "pebble-maintainer",
        type: "feat",
        breaking: false,
        linked: [run.id("feat: add streak reminders (#12)"), "issue:gitea:9"],
        hints: { prNumbers: [], ticketRefs: ["PEB-88"] },
      },
    ]);
    // Every commit resolved by the lookup, so the closed list is never read.
    expect(run.requests).toHaveLength(3);
  });

  it.each(forges)(
    "maps each merge commit to its pull request, with the branch's commits (%s)",
    async (forge) => {
      const run = replay("merge-commits", { forge, pages: CLOSED_PAGES });
      expectMergeHistory(run, await collect(run));
      // Six lookups; the commit made straight on main has no pull request, which reads the same
      // as a server without the lookup, so the closed list is walked back to the range's age.
      expect(run.requests.map((request) => request.url.replace(API, "")).slice(6)).toEqual([
        "/pulls?state=closed&sort=recentupdate&limit=50&page=1",
        "/pulls?state=closed&sort=recentupdate&limit=50&page=2",
      ]);
      expect(run.requests).toHaveLength(8);
    },
  );

  it("falls back to matching merge_commit_sha when the server has no commit lookup", async () => {
    const run = replay("merge-commits", { forge: null, pages: CLOSED_PAGES });
    // Page 1 also holds a pull request closed without merging; page 2 reaches back past the
    // range, so no third page is asked for (it would reject).
    expectMergeHistory(run, await collect(run));
    expect(run.requests).toHaveLength(8);
  });

  it("stops the fallback at an empty page", async () => {
    const run = replay("merge-commits", { forge: null, pages: ["closed-pulls-page-1"] });
    run.ctx.fetch = ((inner) =>
      (async (input: string | URL | Request, init?: RequestInit) =>
        String(input).endsWith("page=2")
          ? Response.json([])
          : inner(input, init)) as typeof globalThis.fetch)(run.ctx.fetch);
    const changes = await collect(run);
    expect(changes.map((change) => change.id)).toEqual(["pr:gitea:16"]);
  });

  it("warns when the fallback runs out of pages before the start of the range", async () => {
    const run = replay("merge-commits", { forge: null, pages: ["closed-pulls-page-1"] });
    const first = fixture<Pull[]>("closed-pulls-page-1");
    const lists: string[] = [];
    run.ctx.fetch = ((inner) =>
      (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (!url.includes("/pulls?") || url.endsWith("page=1")) return inner(input, init);
        lists.push(url);
        // Recently updated pull requests that match nothing, on every later page.
        return Response.json(first.map((pull) => ({ ...pull, merge_commit_sha: "0".repeat(40) })));
      }) as typeof globalThis.fetch)(run.ctx.fetch);
    const changes = await collect(run);
    expect(changes.map((change) => change.id)).toEqual(["pr:gitea:16"]);
    expect(lists).toHaveLength(39);
    expect(run.logged.join("\n")).toMatch(/stopped after 40 pages .* may be missing/);
  });

  it("looks up only commits touching the path globs", async () => {
    const squash = replay("squash-merge");
    const changes = await collect(squash, { paths: ["README.md"] });
    expect(changes.map((change) => change.id)).toEqual(["pr:gitea:15"]);
    expect(squash.requests).toHaveLength(1);

    const merges = replay("merge-commits");
    const kept = await collect(merges, { paths: ["README.md"] });
    expect(kept.map((change) => [change.id, change.paths])).toEqual([
      ["pr:gitea:16", ["README.md"]],
    ]);
    expect(merges.requests).toHaveLength(3);
  });

  it("sends no Authorization header when the token env var is unset or empty", async () => {
    for (const env of [() => undefined, () => ""]) {
      const run = replay("squash-merge", { env });
      await collect(run);
      expect(run.requests).toHaveLength(3);
      for (const request of run.requests) expect(request.headers.has("authorization")).toBe(false);
    }
  });

  it("reads the token from the configured env var, sends it only to the host, never logs it", async () => {
    const asked: string[] = [];
    const run = replay("merge-commits", {
      pages: CLOSED_PAGES,
      env: (name) => {
        asked.push(name);
        return name === "PEBBLE_GITEA_TOKEN" ? TOKEN : undefined;
      },
    });
    await collect(run, { token_env: "PEBBLE_GITEA_TOKEN" });
    expect(asked).toEqual(["PEBBLE_GITEA_TOKEN"]);
    for (const request of run.requests) {
      expect(request.url.startsWith(`${API}/`)).toBe(true);
      expect(request.headers.get("authorization")).toBe(`token ${TOKEN}`);
    }
    expect(run.logged.length).toBeGreaterThan(0);
    expect(run.logged.join("\n")).not.toContain(TOKEN);
  });

  it("names the env var, never the token, when the server refuses it", async () => {
    const run = replay("squash-merge", { env: () => TOKEN });
    run.ctx.fetch = (async () => new Response("{}", { status: 401 })) as typeof globalThis.fetch;
    const error = await collect(run).catch((e: unknown) => e);
    expect(String(error)).toContain("HTTP 401");
    expect(String(error)).toContain("GITEA_TOKEN");
    expect(String(error)).not.toContain(TOKEN);
    expect(run.logged.join("\n")).not.toContain(TOKEN);
  });

  it("requires repo and an https host", () => {
    const parse = (settings: Record<string, unknown>) => giteaSource.settings.safeParse(settings);
    expect(parse({ repo: "example/pebble" }).success).toBe(false);
    expect(parse({ host: HOST }).success).toBe(false);
    for (const repo of ["pebble", "../..", "example/..", "example/pebble/x"]) {
      expect(parse({ repo, host: HOST }).success).toBe(false);
    }
    for (const host of [
      "http://git.pebble.example.com",
      `${HOST}?x=1`,
      `${HOST}#x`,
      "https://user:pass@git.pebble.example.com",
      "https://:pass@git.pebble.example.com",
      "git.pebble.example.com",
    ]) {
      expect(parse({ repo: "example/pebble", host }).success).toBe(false);
    }
    expect(giteaSource.settings.parse({ repo: "example/pebble", host: HOST })).toEqual({
      repo: "example/pebble",
      host: HOST,
      token_env: "GITEA_TOKEN",
      paths: [],
    });
  });
});
