// SPDX-License-Identifier: Apache-2.0

import { execFile } from "node:child_process";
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
import { gitSource } from "./index";

const repos = new Map<FixtureName, FixtureRepo>();
const used: FixtureName[] = [
  "squash-merge",
  "merge-commits",
  "monorepo",
  "noise",
  "v-tags",
  "unusual-text",
];

// Builds several git repos: seconds on a loaded machine, past the 10s default.
beforeAll(async () => {
  await Promise.all(used.map(async (name) => repos.set(name, await buildFixtureRepo(name))));
}, 60_000);
afterAll(async () => {
  for (const repo of repos.values()) await repo.cleanup();
});

function ctxFor(name: FixtureName, signal = new AbortController().signal): Ctx {
  const repo = repos.get(name);
  if (repo === undefined) throw new Error(`Fixture ${name} was not built`);
  return {
    cwd: repo.dir,
    signal,
    env: () => undefined,
    fetch: () => Promise.reject(new Error("source-git must not use the network")),
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
}

async function collect(name: FixtureName, range: Range, paths: string[] = []) {
  const changes = await gitSource.collect(ctxFor(name), range, { paths });
  for (const change of changes) expect(CollectedChange.parse(change)).toEqual(change);
  return changes;
}

describe("gitSource", () => {
  it("reads PR numbers from squash subjects and ticket refs from bodies", async () => {
    const changes = await collect("squash-merge", { from: "v1.0.0", to: "v1.1.0" });
    expect(changes).toMatchObject([
      {
        source: "git",
        title: "docs: explain reminder settings (#15)",
        type: "docs",
        paths: ["README.md"],
        author: "Pebble Maintainer",
        hints: { prNumbers: [15], ticketRefs: [] },
      },
      {
        title: "fix: stop duplicate reminder notifications (#13)",
        body: "Closes PEB-91",
        type: "fix",
        hints: { prNumbers: [13], ticketRefs: ["PEB-91"] },
      },
      {
        title: "feat: add streak reminders (#12)",
        body: "Remind people in the evening before a streak would break.\n\nCloses PEB-88",
        type: "feat",
        breaking: false,
        paths: ["src/reminders.ts"],
        hints: { prNumbers: [12], ticketRefs: ["PEB-88"] },
      },
    ]);
    expect(changes[0]?.body).toBeUndefined();
    expect(changes[0]?.id).toMatch(/^commit:[0-9a-f]{40}$/);
  });

  it("drops merge commits and gives their PR number to the commits each brought in", async () => {
    const changes = await collect("merge-commits", { from: "v1.0.0", to: "v1.1.0" });
    expect(
      Object.fromEntries(changes.map((change) => [change.title, change.hints.prNumbers])),
    ).toEqual({
      "docs: reword the reminder settings help": [16],
      "feat: show the current streak on the home screen": [14],
      "fix: keep the habit list in creation order": [],
      "fix: reset the streak after a missed day": [14],
    });
    expect(changes).toHaveLength(4);
  });

  it("keeps only commits and paths matching the path globs", async () => {
    const changes = await collect("monorepo", { from: "web@1.0.0", to: "web@1.1.0" }, [
      "apps/web/**",
    ]);
    expect(changes.map(({ title, scope, paths }) => ({ title, scope, paths }))).toEqual([
      {
        title: "feat: sync habit edits between web and api",
        scope: undefined,
        paths: ["apps/web/src/sync.ts"],
      },
      {
        title: "feat(web): add a habit calendar view",
        scope: "web",
        paths: ["apps/web/src/calendar.ts"],
      },
    ]);
  });

  it("matches dot paths with path globs", async () => {
    const range = { from: "v1.0.0", to: "v1.1.0" };
    for (const glob of [".github/**", "**/*.yml"]) {
      const changes = await collect("v-tags", range, [glob]);
      expect(changes.map(({ title, paths }) => ({ title, paths }))).toEqual([
        { title: "ci: run tests on every pull request", paths: [".github/workflows/ci.yml"] },
      ]);
    }
  });

  it("lists both the old and the new path of a renamed file", async () => {
    const repo = await buildFixtureRepo("v-tags");
    try {
      const env = await isolatedGitEnv(join(dirname(repo.dir), "home"));
      const git = (...args: string[]) =>
        promisify(execFile)("git", args, {
          cwd: repo.dir,
          env: {
            ...env,
            GIT_AUTHOR_NAME: "Pebble Maintainer",
            GIT_AUTHOR_EMAIL: "maintainer@pebble.example.com",
            GIT_COMMITTER_NAME: "Pebble Maintainer",
            GIT_COMMITTER_EMAIL: "maintainer@pebble.example.com",
          },
        });
      await git("mv", "README.md", "GUIDE.md");
      await git("commit", "--quiet", "-m", "docs: rename the README to GUIDE");
      const changes = await gitSource.collect(
        { ...ctxFor("v-tags"), cwd: repo.dir },
        { from: "HEAD~1", to: "HEAD" },
        { paths: ["README.md"] },
      );
      expect(changes.map(({ title, paths }) => ({ title, paths }))).toEqual([
        { title: "docs: rename the README to GUIDE", paths: ["README.md"] },
      ]);
    } finally {
      await repo.cleanup();
    }
  });

  it("reads the repository at cwd even when GIT_DIR points elsewhere", async () => {
    const other = repos.get("squash-merge");
    if (other === undefined) throw new Error("Fixture squash-merge was not built");
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = join(other.dir, ".git");
    try {
      const changes = await collect("v-tags", { from: "v1.0.0", to: "v1.1.0" });
      expect(changes.map(({ title }) => title)).toContain("ci: run tests on every pull request");
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
  });

  it("parses breaking changes, scopes and authors, and does not take CVE ids for tickets", async () => {
    const changes = await collect("noise", { from: "v1.0.0", to: "v2.0.0" });
    const byTitle = new Map(changes.map((change) => [change.title, change]));
    expect(byTitle.get("feat!: replace habit points with streak levels")).toMatchObject({
      type: "feat",
      breaking: true,
    });
    expect(byTitle.get("fix(auth): patch invite link bypass")).toMatchObject({
      type: "fix",
      scope: "auth",
      breaking: false,
      hints: { prNumbers: [], ticketRefs: [] },
    });
    expect(byTitle.get("chore(deps): update dependency vitest to v5.1.3")).toMatchObject({
      author: "renovate[bot]",
      paths: ["package.json"],
    });
    expect(changes.filter((change) => change.breaking)).toHaveLength(1);
  });

  it("collects the whole history up to `to` for a first release", async () => {
    const changes = await collect("v-tags", { from: null, to: "v1.0.0" });
    expect(changes.map(({ title, paths }) => ({ title, paths }))).toEqual([
      { title: "docs: describe check-ins in the README", paths: ["README.md"] },
      { title: "fix: keep check-ins after the app restarts", paths: ["src/habits.ts"] },
      { title: "feat: add daily habit check-ins", paths: ["src/habits.ts"] },
      { title: "chore: set up the Pebble project", paths: ["README.md"] },
    ]);
  });

  it("round-trips quotes, shell syntax, tabs, newlines and emoji exactly", async () => {
    const [change, ...rest] = await collect("unusual-text", { from: "v1.0.0", to: "v1.1.0" });
    expect(rest).toEqual([]);
    expect(change).toMatchObject({
      title: `feat(check-ins): say "well done" after a check-in 🎉 $(touch pwned)`,
      body: "Shows `whoami` and $HOME as plain text.\nKeeps 'single' quotes,\ttabs, and a backslash \\.\n\nRefs PEB-120 🙌",
      type: "feat",
      scope: "check-ins",
      paths: ['docs/"quoted" name.md', "src/what's new 🎉.ts"],
      hints: { prNumbers: [], ticketRefs: ["PEB-120"] },
    });
  });

  it("returns nothing for an empty range", async () => {
    expect(await collect("v-tags", { from: "v1.1.0", to: "v1.1.0" })).toEqual([]);
  });

  it("stops when the signal is aborted", async () => {
    const run = gitSource.collect(
      ctxFor("v-tags", AbortSignal.abort()),
      { from: null, to: "HEAD" },
      { paths: [] },
    );
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
  });

  it("treats a ref that looks like an option as a ref", async () => {
    const run = gitSource.collect(
      ctxFor("v-tags"),
      { from: null, to: "--output=pwned" },
      { paths: [] },
    );
    await expect(run).rejects.toThrow(/git log failed/);
  });
});
