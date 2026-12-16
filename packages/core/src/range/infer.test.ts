// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { Config, type ConfigInput } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { createGitRunner } from "../flow/git";
import { isolatedGitEnv } from "../testing";
import { removeTree } from "../testing/fixture-repo";
import { assertPlainVersion, conventionalBump, inferVersion, nextVersion } from "./infer";

const run = promisify(execFile);

describe("conventionalBump", () => {
  it.each([
    ["feat: add streaks", { type: "feat", breaking: false }],
    ["fix(sync): keep reminders", { type: "fix", breaking: false }],
    ["feat(api)!: drop v1", { type: "feat", breaking: true }],
    ["refactor!: rename habits", { type: "refactor", breaking: true }],
    ["Feat: shout", { type: "feat", breaking: false }],
    ["feat: x\n\nBREAKING CHANGE: drops v1", { type: "feat", breaking: true }],
    ["fix: x\n\nBREAKING-CHANGE: drops v1", { type: "fix", breaking: true }],
    ["chore: x\n\nNote: no BREAKING CHANGE: here", { type: "chore", breaking: false }],
  ])("reads %j", (message, expected) => {
    expect(conventionalBump(message)).toEqual(expected);
  });

  it.each([
    'Revert "feat: add streaks"',
    "feat:no space",
    "Add streaks",
    "$(rm -rf /): x",
    "",
    "feat(: x",
  ])("finds no type in %j", (message) => {
    expect(conventionalBump(message).type).toBeUndefined();
  });

  it("reads a very long subject quickly", () => {
    const started = performance.now();
    conventionalBump(`feat(${"a".repeat(1_000_000)}`);
    conventionalBump(`${"a".repeat(1_000_000)}: x`);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe("nextVersion", () => {
  const base = { name: "v1.2.3", version: "1.2.3" };
  const zero = { name: "v0.4.2", version: "0.4.2" };
  const next = (
    messages: string[],
    from: { name: string; version: string } | undefined = base,
    withoutFeatOrFix: "patch" | "stop" = "patch",
  ) => nextVersion({ base: from, messages, first: "1.0.0", withoutFeatOrFix });

  it.each([
    [["fix: a", "feat: b", "feat!: c"], base, "2.0.0", "major"],
    [["fix: a", "feat: b"], base, "1.3.0", "minor"],
    [["fix: a", "docs: b"], base, "1.2.4", "patch"],
    [["fix: a\n\nBREAKING CHANGE: b"], zero, "0.5.0", "minor"],
    [["feat: a"], zero, "0.5.0", "minor"],
    [["fix: a"], zero, "0.4.3", "patch"],
  ] as const)("raises %j from %j to %s", (messages, from, version, bump) => {
    expect(next([...messages], from)).toEqual({
      inferred: expect.objectContaining({ version, bump, from: from.name }),
    });
  });

  it("counts what it read", () => {
    expect(next(["fix: a", "feat: b", "feat!: c", "chore: d"])).toEqual({
      inferred: {
        version: "2.0.0",
        from: "v1.2.3",
        bump: "major",
        commits: 4,
        breaking: 1,
        features: 2,
        fixes: 1,
      },
    });
  });

  it("takes the next patch for a range with no feat or fix by default", () => {
    expect(next(["chore: a", "docs: b"])).toMatchObject({ inferred: { version: "1.2.4" } });
  });

  it("stops on a range with no feat or fix when told to", () => {
    expect(next(["chore: a"], base, "stop")).toEqual({
      stop: expect.stringContaining(
        "no feat, fix or breaking change in the 1 commits since v1.2.3",
      ),
    });
  });

  it("stops when there are no commits", () => {
    expect(next([])).toEqual({ stop: expect.stringContaining("no commits since v1.2.3") });
  });

  it("takes the first version when there is no base", () => {
    expect(
      nextVersion({
        base: undefined,
        messages: ["chore: a"],
        first: "0.1.0",
        withoutFeatOrFix: "stop",
      }),
    ).toMatchObject({ inferred: { version: "0.1.0", from: null, bump: "first" } });
  });
});

describe("assertPlainVersion", () => {
  it.each(["1.2.3", "0.0.1"])("accepts %s", (version) => {
    expect(assertPlainVersion(version)).toBe(version);
  });

  it.each(["v1.2.3", "1.2.3-rc.1", "1.2", "../1.2.3", "1.2.3/x", ""])("refuses %j", (version) => {
    expect(() => assertPlainVersion(version)).toThrow(/not a plain version/);
  });
});

describe("inferVersion", () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) await removeTree(root);
  });

  async function repo() {
    const root = await mkdtemp(join(tmpdir(), "justshipped-infer-"));
    roots.push(root);
    const dir = join(root, "repo");
    await mkdir(dir);
    const env = {
      ...(await isolatedGitEnv(join(root, "home"))),
      GIT_AUTHOR_NAME: "Pebble Maintainer",
      GIT_AUTHOR_EMAIL: "maintainer@pebble.example.com",
      GIT_COMMITTER_NAME: "Pebble Maintainer",
      GIT_COMMITTER_EMAIL: "maintainer@pebble.example.com",
    };
    const git = async (...args: string[]) => (await run("git", args, { cwd: dir, env })).stdout;
    await git("init", "--quiet", "--template=", "--initial-branch=main");
    await git("config", "commit.gpgsign", "false");
    await git("config", "tag.gpgsign", "false");
    let n = 0;
    const commit = async (message: string, path = "src/habits.ts") => {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), `${n++}\n`, { flag: "a" });
      await git("add", "--all");
      await git("commit", "--quiet", "-m", message);
    };
    const infer = (release: ConfigInput["release"] = {}, cwd = dir) =>
      inferVersion({ git: createGitRunner(cwd, env), config: Config.parse({ release }) });
    return { dir, root, env, git, commit, infer };
  }

  it("raises the last stable tag by the commits since it", async () => {
    const { git, commit, infer } = await repo();
    await commit("feat: first");
    await git("tag", "v1.2.0");
    await commit("fix: a");
    await commit("feat: b");
    expect(await infer()).toEqual({
      inferred: {
        version: "1.3.0",
        from: "v1.2.0",
        bump: "minor",
        commits: 2,
        breaking: 0,
        features: 1,
        fixes: 1,
      },
    });
  });

  it("takes release.infer_version.first with no tag at all", async () => {
    const { commit, infer } = await repo();
    await commit("chore: start");
    expect(await infer()).toMatchObject({ inferred: { version: "1.0.0", from: null } });
    expect(await infer({ infer_version: { first: "0.1.0" } })).toMatchObject({
      inferred: { version: "0.1.0", bump: "first" },
    });
  });

  it("never takes a tag that is not semver as the base", async () => {
    const { git, commit, infer } = await repo();
    await commit("feat: first");
    await git("tag", "nightly");
    await git("tag", "v1.2");
    await commit("fix: a");
    expect(await infer()).toMatchObject({ inferred: { version: "1.0.0", from: null, commits: 2 } });
  });

  it("only takes tags that match release.tag_pattern", async () => {
    const { git, commit, infer } = await repo();
    await commit("feat: first");
    await git("tag", "web@2.0.0");
    await git("tag", "v9.0.0");
    await commit("fix: a");
    expect(await infer({ tag_pattern: "web@*" })).toMatchObject({
      inferred: { version: "2.0.1", from: "web@2.0.0" },
    });
  });

  it("starts at the last stable tag past a pre-release", async () => {
    const { git, commit, infer } = await repo();
    await commit("feat: first");
    await git("tag", "v1.0.0");
    await commit("fix: a");
    await git("tag", "v1.1.0-rc.1");
    await commit("fix: b");
    expect(await infer()).toMatchObject({
      inferred: { version: "1.0.1", from: "v1.0.0", commits: 2 },
    });
  });

  it("applies without_feat_or_fix to a range with neither", async () => {
    const { git, commit, infer } = await repo();
    await commit("feat: first");
    await git("tag", "v1.0.0");
    await commit("docs: a");
    expect(await infer()).toMatchObject({ inferred: { version: "1.0.1", bump: "patch" } });
    expect(await infer({ infer_version: { without_feat_or_fix: "stop" } })).toEqual({
      stop: expect.stringContaining("no feat, fix or breaking change"),
    });
  });

  it("stops when nothing was committed since the tag", async () => {
    const { git, commit, infer } = await repo();
    await commit("feat: first");
    await git("tag", "v1.0.0");
    expect(await infer()).toEqual({ stop: expect.stringContaining("no commits since v1.0.0") });
  });

  it("counts only commits touching release.paths", async () => {
    const { git, commit, infer } = await repo();
    await commit("feat: first");
    await git("tag", "v1.0.0");
    await commit("feat: other app", "apps/api/x.ts");
    await commit("fix: web", "apps/web/x.ts");
    for (const paths of [["apps/web/**"], ["apps/web"]]) {
      expect(await infer({ paths })).toMatchObject({
        inferred: { version: "1.0.1", commits: 1, features: 0, fixes: 1 },
      });
    }
  });

  it("does not infer in a shallow checkout", async () => {
    const { root, env, git, commit } = await repo();
    await commit("feat: first");
    await git("tag", "v1.0.0");
    await commit("fix: a");
    const shallow = join(root, "shallow");
    await run(
      "git",
      ["clone", "--quiet", "--depth", "1", `file://${join(root, "repo")}`, shallow],
      {
        env,
      },
    );
    const result = await inferVersion({
      git: createGitRunner(shallow, env),
      config: Config.parse({}),
    });
    expect(result).toEqual({ stop: expect.stringContaining("shallow") });
  });

  it("does not infer for build numbers or dates", async () => {
    const { commit, infer } = await repo();
    await commit("feat: first");
    expect(await infer({ version_source: "build_number" })).toEqual({
      stop: expect.stringContaining("build_number"),
    });
    expect(await infer({ version_source: "date" })).toEqual({
      stop: expect.stringContaining("date"),
    });
  });

  it("only reads: no tag or ref is made or moved", async () => {
    const { git, commit, infer } = await repo();
    await commit("feat: first");
    await git("tag", "v1.0.0");
    await commit("feat: b");
    const before = await git("for-each-ref");
    await infer();
    expect(await git("for-each-ref")).toBe(before);
  });

  it("reads hostile subjects as text", async () => {
    const { git, commit, infer } = await repo();
    await commit("feat: first");
    await git("tag", "v1.0.0");
    await commit("fix: $(touch pwned) `id` ../../etc");
    expect(await infer()).toMatchObject({ inferred: { version: "1.0.1", fixes: 1 } });
  });
});
