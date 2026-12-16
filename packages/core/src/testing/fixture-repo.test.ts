// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildFixtureRepo,
  type FixtureRepo,
  git,
  isolatedGitEnv,
  removeTree,
} from "./fixture-repo";
import { type FixtureName, fixtureNames } from "./fixtures";

interface Inventory {
  /** `<tag> <subject of the tagged commit>`, oldest first. */
  tags: string[];
  commits: number;
  head: string;
}

// Pinned SHAs prove the fixtures come out the same on every machine, not just twice in a row.
const expected: Record<FixtureName, Inventory> = {
  "v-tags": {
    tags: ["v1.0.0 docs: describe check-ins in the README", "v1.1.0 chore: release 1.1.0"],
    commits: 10,
    head: "87ceaba2878cf481981fdbf5efaf3e7b088cbcb6",
  },
  "bare-tags": {
    tags: ["1.0.0 docs: describe check-ins in the README", "1.1.0 chore: release 1.1.0"],
    commits: 10,
    head: "87ceaba2878cf481981fdbf5efaf3e7b088cbcb6",
  },
  "squash-merge": {
    tags: [
      "v1.0.0 chore: set up the Pebble project",
      "v1.1.0 docs: explain reminder settings (#15)",
    ],
    commits: 4,
    head: "d29de46c95dace0c8e07724390cfe3ed6304e020",
  },
  "merge-commits": {
    tags: [
      "v1.0.0 chore: set up the Pebble project",
      "v1.1.0 Merge pull request #16 from example/reminder-copy",
    ],
    commits: 7,
    head: "9cf3cd21ee287d92d40c88d3840dcb85aaaba25c",
  },
  monorepo: {
    tags: [
      "api/v2.0.0 chore: set up the Pebble monorepo",
      "web@1.0.0 chore: set up the Pebble monorepo",
      "web@1.1.0 feat: sync habit edits between web and api",
      "api/v2.1.0 perf(api): cache habit lookups",
    ],
    commits: 5,
    head: "19d28f2bc4d34bb6b11d704081f3f646b9f50035",
  },
  "monorepo-apps": {
    tags: [
      "pebble-web@1.0.0 chore: set up the Pebble web and mobile apps",
      "pebble-mobile@2.0.0 feat(mobile): add a home screen widget",
      "pebble-mobile@2.1.0 perf(mobile): cache habit lookups",
      "pebble-web@1.1.0 perf(mobile): cache habit lookups",
    ],
    commits: 6,
    head: "416e639d47de4691ccd33340b9662adfdf2876aa",
  },
  prerelease: {
    tags: [
      "v1.7.0 feat: add habit tags",
      "v1.8.0-rc.1 feat: archive habits you no longer track",
      "v1.8.0-rc.2 fix: leave archived habits out of reminders",
      "v1.8.0 fix: restore archived habits with their history",
    ],
    commits: 5,
    head: "595c0d818eb74887ba70d46253a7fc450fcf1c6c",
  },
  untagged: {
    tags: [],
    commits: 5,
    head: "4c21bb7add24e0d88830876b5bbc326f4173c0a2",
  },
  "build-numbers": {
    tags: [
      "build-101 feat: add a home screen widget",
      "build-102 fix: refresh the widget after a check-in",
    ],
    commits: 3,
    head: "f815f111a48dd69571687e6df8019526c966e894",
  },
  noise: {
    tags: ["v1.0.0 chore: set up the Pebble project", "v2.0.0 feat: add notes to check-ins"],
    commits: 9,
    head: "597f7040f78996e36636411c0c6f0c5823da7e29",
  },
  requesters: {
    tags: ["v1.0.0 chore: set up the Pebble project", "v1.1.0 feat: export habits as CSV"],
    commits: 5,
    head: "75a28c2dad00404971b03e6dea6c03e11e03db70",
  },
  "unusual-text": {
    tags: [
      "v1.0.0 chore: set up the Pebble project",
      `v1.1.0 feat(check-ins): say "well done" after a check-in 🎉 $(touch pwned)`,
    ],
    commits: 2,
    head: "977b36b4c07c7f51739bf6c2dcda83b68d67a43e",
  },
  reverts: {
    tags: [
      'v1.1.0 Revert "feat: add a monthly report"',
      "v1.2.0 fix: reminders fire at the right time",
    ],
    commits: 12,
    head: "078d064cbdf798c1904b184ecbcbfbce63b6e72b",
  },
};

async function readRepo(repo: FixtureRepo) {
  const env = await isolatedGitEnv(join(dirname(repo.dir), "home"));
  const read = async (args: string[]) => (await git(repo.dir, env, args)).trim().split("\n");
  return {
    refs: await read(["for-each-ref", "--format=%(objectname) %(refname)"]),
    inventory: {
      tags: (
        await read([
          "for-each-ref",
          "--sort=creatordate",
          "--format=%(refname:short) %(subject)",
          "refs/tags",
        ])
      ).filter(Boolean),
      commits: Number((await read(["rev-list", "--count", "HEAD"]))[0]),
      head: (await read(["rev-parse", "HEAD"]))[0],
    },
  };
}

describe.each(fixtureNames)("fixture %s", (name) => {
  let repo: FixtureRepo;
  beforeAll(async () => {
    repo = await buildFixtureRepo(name);
  });
  afterAll(() => repo?.cleanup());

  it("has the expected tags, commit count, and head", async () => {
    expect((await readRepo(repo)).inventory).toEqual(expected[name]);
  });

  it("rebuilds with identical SHAs", async () => {
    const again = await buildFixtureRepo(name);
    try {
      expect((await readRepo(again)).refs).toEqual((await readRepo(repo)).refs);
    } finally {
      await again.cleanup();
    }
  });
});

describe("buildFixtureRepo", () => {
  it("removes the temp directory on cleanup", async () => {
    const repo = await buildFixtureRepo("untagged");
    await repo.cleanup();
    expect(existsSync(dirname(repo.dir))).toBe(false);
  });

  it("removes every temp directory while other fixtures build", async () => {
    const leftovers = await Promise.all(
      Array.from({ length: 6 }, () => fixtureNames)
        .flat()
        .map(async (name) => {
          const repo = await buildFixtureRepo(name);
          await repo.cleanup();
          return dirname(repo.dir);
        }),
    );
    expect(leftovers.filter((root) => existsSync(root))).toEqual([]);
    // Builds dozens of git repos at once: seconds on a loaded machine, past the 5s default.
  }, 120_000);
});

describe("buildFixtureRepo inside a hostile git environment", () => {
  let scratch: string;
  afterEach(async () => {
    vi.unstubAllEnvs();
    await removeTree(scratch);
  });

  it("ignores inherited GIT_* variables and global config", async () => {
    scratch = await mkdtemp(join(tmpdir(), "justshipped-hostile-"));
    const outside = join(scratch, "outside");
    await mkdir(outside);
    const outsideEnv = await isolatedGitEnv(join(scratch, "home"));
    await git(outside, outsideEnv, ["init", "--quiet", "--initial-branch=main"]);
    await git(outside, outsideEnv, [
      "-c",
      "user.name=Outside",
      "-c",
      "user.email=outside@pebble.example.com",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "outside",
    ]);
    const outsideHead = await git(outside, outsideEnv, ["rev-parse", "HEAD"]);

    const hooks = join(scratch, "hooks");
    await mkdir(hooks);
    await writeFile(join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n");
    await chmod(join(hooks, "pre-commit"), 0o755);
    const hostileConfig = join(scratch, "hostile.gitconfig");
    await writeFile(hostileConfig, `[core]\n\thooksPath = ${hooks}\n`);

    vi.stubEnv("GIT_DIR", join(outside, ".git"));
    vi.stubEnv("GIT_INDEX_FILE", join(outside, ".git", "index"));
    vi.stubEnv("GIT_WORK_TREE", outside);
    vi.stubEnv("GIT_CONFIG_GLOBAL", hostileConfig);
    vi.stubEnv("GIT_AUTHOR_DATE", "1700000000 +0000");

    const repo = await buildFixtureRepo("untagged");
    try {
      expect((await readRepo(repo)).inventory.head).toBe(expected.untagged.head);
    } finally {
      await repo.cleanup();
    }
    vi.unstubAllEnvs();
    expect(await git(outside, outsideEnv, ["rev-parse", "HEAD"])).toBe(outsideHead);
    expect(await git(outside, outsideEnv, ["tag", "--list"])).toBe("");
  });
});
