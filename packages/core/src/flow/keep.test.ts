// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Config } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { isolatedGitEnv } from "../testing";
import { writeTestBundle } from "../testing/bundle";
import { createGitRunner, type GitRunner } from "./git";
import { isKeepBranch, KEEP_MARKER, keepOnBranch, readKeptFile, restoreKeptBundles } from "./keep";

const BRANCH = "justshipped/bundles";
const author = { name: "Pebble Maintainer", email: "maintainer@pebble.example.com" };
const PUBLISHED = `${JSON.stringify({
  schemaVersion: 1,
  targets: { typefully: { publishedAt: "2026-05-04T12:00:00.000Z", links: [], ids: { x: "d1" } } },
})}\n`;

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

interface World {
  root: string;
  work: string;
  git: GitRunner;
  remote: GitRunner;
  gitEnv: NodeJS.ProcessEnv;
}

/** The Pebble repository with a bare `origin` whose default branch is `main`. */
async function world(): Promise<World> {
  const root = await mkdtemp(join(tmpdir(), "justshipped-keep-"));
  roots.push(root);
  const gitEnv = await isolatedGitEnv(join(root, "home"));
  const remoteDir = join(root, "remote.git");
  const work = join(root, "work");
  await mkdir(remoteDir);
  await mkdir(work);
  const remote = createGitRunner(remoteDir, gitEnv);
  const git = createGitRunner(work, gitEnv);
  await remote(["init", "--quiet", "--bare", "--template=", "--initial-branch=main"]);
  await git(["init", "--quiet", "--template=", "--initial-branch=main"]);
  await git(["config", "user.name", author.name]);
  await git(["config", "user.email", author.email]);
  await git(["config", "commit.gpgsign", "false"]);
  await git(["remote", "add", "origin", remoteDir]);
  await writeFile(join(work, "habits.ts"), "streaks\n");
  await writeFile(join(work, ".gitignore"), "releases/\n");
  await git(["add", "--all"]);
  await git(["commit", "--quiet", "-m", "feat: add habit streaks"]);
  await git(["push", "--quiet", "origin", "main"]);
  return { root, work, git, remote, gitEnv };
}

async function bundle(w: World, version: string, files: Record<string, string> = {}) {
  const dir = join(w.work, "releases", version);
  await writeTestBundle(dir, { version, files });
  return dir;
}

const keep = (w: World, version: string, branch = BRANCH) =>
  keepOnBranch({
    git: w.git,
    dir: join(w.work, "releases", version),
    branch,
    path: `releases/${version}`,
    message: `chore(release): keep the bundle of ${version}`,
    author,
  });

const kept = async (w: World, branch = BRANCH) =>
  (await w.remote(["ls-tree", "-r", "--name-only", `refs/heads/${branch}`])).trim().split("\n");

const config = (keepSettings: Record<string, unknown> = { mode: "branch" }) =>
  Config.parse({ app: { name: "Pebble" }, outputs: { keep: keepSettings } });

describe("keepOnBranch", () => {
  it("makes a branch with no parent that holds the bundle and what it published", async () => {
    const w = await world();
    await bundle(w, "1.2.0", { "published.json": PUBLISHED, "images/card.png": "not text" });
    await mkdir(join(w.work, "releases/1.2.0/internal"), { recursive: true });
    await writeFile(join(w.work, "releases/1.2.0/internal/support.md"), "For the team.\n");
    await writeFile(join(w.work, "releases/1.2.0/reviews.json"), "{}\n");

    const result = await keep(w, "1.2.0");

    expect(result).toMatchObject({ created: true, changed: true });
    expect(await kept(w)).toEqual([
      KEEP_MARKER,
      "releases/1.2.0/changelog.md",
      "releases/1.2.0/published.json",
      "releases/1.2.0/release.json",
    ]);
    expect((await w.remote(["rev-list", "--count", `refs/heads/${BRANCH}`])).trim()).toBe("1");
    expect((await w.remote(["rev-list", "--max-parents=0", `refs/heads/${BRANCH}`])).trim()).toBe(
      result.commit,
    );
    // Nothing of the checkout moved: the branch was built beside it.
    expect((await w.git(["status", "--porcelain"])).trim()).toBe("");
    expect((await w.git(["symbolic-ref", "--short", "HEAD"])).trim()).toBe("main");
    expect((await w.remote(["rev-list", "--count", "refs/heads/main"])).trim()).toBe("1");
  });

  it("adds a second version beside the first, and replaces a version kept again", async () => {
    const w = await world();
    await bundle(w, "1.2.0", { "social/x.md": "Streak levels are here.\n" });
    await keep(w, "1.2.0");
    await bundle(w, "1.3.0");
    await keep(w, "1.3.0");
    expect(await kept(w)).toEqual([
      KEEP_MARKER,
      "releases/1.2.0/changelog.md",
      "releases/1.2.0/release.json",
      "releases/1.2.0/social/x.md",
      "releases/1.3.0/changelog.md",
      "releases/1.3.0/release.json",
    ]);

    // The same version without its post: the post leaves the branch, 1.3.0 stays.
    await rm(join(w.work, "releases/1.2.0"), { recursive: true });
    await bundle(w, "1.2.0");
    const again = await keep(w, "1.2.0");
    expect(again).toMatchObject({ created: false, changed: true });
    expect(await kept(w)).not.toContain("releases/1.2.0/social/x.md");
    expect(await kept(w)).toContain("releases/1.3.0/changelog.md");
    expect((await w.remote(["rev-list", "--count", `refs/heads/${BRANCH}`])).trim()).toBe("3");

    const same = await keep(w, "1.2.0");
    expect(same).toMatchObject({ changed: false, commit: again.commit });
  });

  it("uses the branch name it is given", async () => {
    const w = await world();
    await bundle(w, "1.2.0");
    await keep(w, "1.2.0", "notes/kept");
    expect(await kept(w, "notes/kept")).toContain("releases/1.2.0/changelog.md");
  });

  it("refuses the default branch, the branch checked out, and a branch it did not make", async () => {
    const w = await world();
    await bundle(w, "1.2.0");
    await expect(keep(w, "1.2.0", "main")).rejects.toThrow(/the branch the code is on/);

    await w.git(["switch", "--quiet", "--create", "work"]);
    await expect(keep(w, "1.2.0", "work")).rejects.toThrow(/the branch the code is on/);

    await w.git(["push", "--quiet", "origin", "main:refs/heads/someones"]);
    await expect(keep(w, "1.2.0", "someones")).rejects.toThrow(/was not made by this tool/);
    expect(await kept(w, "someones")).toEqual([".gitignore", "habits.ts"]);
    expect((await w.remote(["rev-list", "--count", "refs/heads/main"])).trim()).toBe("1");
  });

  it("refuses a branch name that is not plain, as the config schema does", async () => {
    const w = await world();
    await bundle(w, "1.2.0");
    for (const name of ["-x", "a..b", "a.lock", "a//b", "a b", ".hidden", "a/", "a@{1}", ""]) {
      expect(isKeepBranch(name)).toBe(false);
      expect(Config.safeParse({ outputs: { keep: { branch: name } } }).success).toBe(false);
      await expect(keep(w, "1.2.0", name)).rejects.toThrow(/not a plain branch/);
    }
    expect(Config.parse({}).outputs.keep).toMatchObject({ mode: "none", branch: BRANCH });
  });

  it("reads one kept file back from the remote", async () => {
    const w = await world();
    await bundle(w, "1.2.0", { "published.json": PUBLISHED });
    await keep(w, "1.2.0");
    const read = (path: string) => readKeptFile({ git: w.git, branch: BRANCH, path });
    expect(await read("releases/1.2.0/published.json")).toBe(PUBLISHED);
    expect(await read("releases/9.9.9/published.json")).toBeUndefined();
    expect(
      await readKeptFile({ git: w.git, branch: "no/such", path: "releases/1.2.0/published.json" }),
    ).toBeUndefined();
  });
});

describe("restoreKeptBundles", () => {
  /** A fresh clone, as a CI checkout is: no bundle folder, and the keep branch not fetched. */
  async function checkout(w: World, name = "checkout") {
    const dir = join(w.root, name);
    await createGitRunner(
      w.root,
      w.gitEnv,
    )(["clone", "--quiet", "--branch", "main", "--single-branch", join(w.root, "remote.git"), dir]);
    return { dir, git: createGitRunner(dir, w.gitEnv) };
  }
  const fetchKept = (git: GitRunner, branch = BRANCH) =>
    git([
      "fetch",
      "--quiet",
      "--no-tags",
      "origin",
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    ]);

  async function shipped(): Promise<World> {
    const w = await world();
    await bundle(w, "1.2.0", { "published.json": PUBLISHED });
    await keep(w, "1.2.0");
    await bundle(w, "1.3.0");
    await keep(w, "1.3.0");
    return w;
  }

  it("writes each kept version into the bundle folder once the branch is fetched", async () => {
    const w = await shipped();
    const { dir, git } = await checkout(w);
    const warnings: string[] = [];
    const options = { git, cwd: dir, config: config(), warn: (m: string) => warnings.push(m) };

    expect(await restoreKeptBundles(options)).toEqual({ ref: undefined, restored: [] });
    expect(existsSync(join(dir, "releases"))).toBe(false);

    await fetchKept(git);
    expect(await restoreKeptBundles(options)).toEqual({
      ref: `refs/remotes/origin/${BRANCH}`,
      restored: ["1.2.0", "1.3.0"],
    });
    expect(await readFile(join(dir, "releases/1.2.0/published.json"), "utf8")).toBe(PUBLISHED);
    expect(await readFile(join(dir, "releases/1.3.0/changelog.md"), "utf8")).toContain("1.3.0");
    expect(existsSync(join(dir, KEEP_MARKER))).toBe(false);
    expect(warnings).toEqual([]);
  });

  it("never replaces a bundle folder that is already on disk", async () => {
    const w = await shipped();
    const { dir, git } = await checkout(w);
    await fetchKept(git);
    await mkdir(join(dir, "releases/1.2.0"), { recursive: true });
    await writeFile(join(dir, "releases/1.2.0/changelog.md"), "Edited here.\n");

    const result = await restoreKeptBundles({ git, cwd: dir, config: config(), warn() {} });

    expect(result.restored).toEqual(["1.3.0"]);
    expect(await readFile(join(dir, "releases/1.2.0/changelog.md"), "utf8")).toBe("Edited here.\n");
    expect(existsSync(join(dir, "releases/1.2.0/release.json"))).toBe(false);
  });

  it.each(["none", "pr"])("does nothing with outputs.keep.mode: %s", async (mode) => {
    const w = await shipped();
    const { dir, git } = await checkout(w);
    await fetchKept(git);
    const result = await restoreKeptBundles({ git, cwd: dir, config: config({ mode }), warn() {} });
    expect(result).toEqual({ ref: undefined, restored: [] });
    expect(existsSync(join(dir, "releases"))).toBe(false);
  });

  it("does nothing outside a git repository", async () => {
    const dir = await mkdtemp(join(tmpdir(), "justshipped-keep-nogit-"));
    roots.push(dir);
    const result = await restoreKeptBundles({
      git: createGitRunner(dir, await isolatedGitEnv(join(dir, "home"))),
      cwd: dir,
      config: config(),
      warn() {},
    });
    expect(result).toEqual({ ref: undefined, restored: [] });
  });

  it("does not read a branch of that name the tool did not make", async () => {
    const w = await world();
    await w.git(["push", "--quiet", "origin", `main:refs/heads/${BRANCH}`]);
    const { dir, git } = await checkout(w);
    await fetchKept(git);
    const result = await restoreKeptBundles({ git, cwd: dir, config: config(), warn() {} });
    expect(result.restored).toEqual([]);
  });

  it("leaves out a symlink and a file that is not text, and writes nothing through a link", async () => {
    const w = await shipped();
    // A person with push access adds a link and a binary to the branch by hand.
    const clone = join(w.root, "hand");
    await createGitRunner(
      w.root,
      w.gitEnv,
    )(["clone", "--quiet", "--branch", BRANCH, join(w.root, "remote.git"), clone]);
    const hand = createGitRunner(clone, w.gitEnv);
    await symlink("/etc/hosts", join(clone, "releases/1.3.0/hosts.md"));
    await writeFile(join(clone, "releases/1.3.0/tool.sh"), "#!/bin/sh\n");
    await hand(["add", "--all"]);
    await hand([
      "-c",
      `user.name=${author.name}`,
      "-c",
      `user.email=${author.email}`,
      "commit",
      "--quiet",
      "-m",
      "chore: by hand",
    ]);
    await hand(["push", "--quiet", "origin", BRANCH]);

    const { dir, git } = await checkout(w);
    await fetchKept(git);
    const outside = join(w.root, "outside");
    await mkdir(outside);
    await mkdir(join(dir, "releases"));
    await symlink(outside, join(dir, "releases/1.2.0"));
    const result = await restoreKeptBundles({ git, cwd: dir, config: config(), warn() {} });

    expect(result.restored).toEqual(["1.3.0"]);
    expect(existsSync(join(dir, "releases/1.3.0/hosts.md"))).toBe(false);
    expect(existsSync(join(dir, "releases/1.3.0/tool.sh"))).toBe(false);
    expect(existsSync(join(outside, "changelog.md"))).toBe(false);
  });
});
