// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildFixtureRepo, type FixtureRepo, git, isolatedGitEnv } from "./fixture-repo";
import { type FixtureName, fixtureNames } from "./fixtures";

interface Inventory {
  tags: string[];
  commits: number;
  head: string;
}

// Pinned SHAs prove the fixtures come out the same on every machine, not just twice in a row.
const expected: Record<FixtureName, Inventory> = {
  "v-tags": {
    tags: ["v1.0.0", "v1.1.0"],
    commits: 10,
    head: "87ceaba2878cf481981fdbf5efaf3e7b088cbcb6",
  },
  "bare-tags": {
    tags: ["1.0.0", "1.1.0"],
    commits: 10,
    head: "87ceaba2878cf481981fdbf5efaf3e7b088cbcb6",
  },
  "squash-merge": {
    tags: ["v1.0.0", "v1.1.0"],
    commits: 4,
    head: "d29de46c95dace0c8e07724390cfe3ed6304e020",
  },
  "merge-commits": {
    tags: ["v1.0.0", "v1.1.0"],
    commits: 7,
    head: "9cf3cd21ee287d92d40c88d3840dcb85aaaba25c",
  },
  monorepo: {
    tags: ["api/v2.0.0", "web@1.0.0", "web@1.1.0", "api/v2.1.0"],
    commits: 5,
    head: "19d28f2bc4d34bb6b11d704081f3f646b9f50035",
  },
  prerelease: {
    tags: ["v1.7.0", "v1.8.0-rc.1", "v1.8.0-rc.2", "v1.8.0"],
    commits: 5,
    head: "595c0d818eb74887ba70d46253a7fc450fcf1c6c",
  },
  untagged: {
    tags: [],
    commits: 5,
    head: "4c21bb7add24e0d88830876b5bbc326f4173c0a2",
  },
  "build-numbers": {
    tags: ["build-101", "build-102"],
    commits: 3,
    head: "f815f111a48dd69571687e6df8019526c966e894",
  },
  noise: {
    tags: ["v1.0.0", "v2.0.0"],
    commits: 8,
    head: "82c1eda398555651e5396acb40b1e1dff2fb41ce",
  },
};

async function readRepo(repo: FixtureRepo) {
  const env = await isolatedGitEnv(join(dirname(repo.dir), "home"));
  const read = async (args: string[]) => (await git(repo.dir, env, args)).trim().split("\n");
  return {
    refs: await read(["for-each-ref", "--format=%(objectname) %(refname)"]),
    inventory: {
      tags: (await read(["tag", "--list", "--sort=creatordate"])).filter(Boolean),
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
});
