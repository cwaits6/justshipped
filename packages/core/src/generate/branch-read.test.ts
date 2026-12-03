// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGitRunner, type GitRunner } from "../flow";
import { isolatedGitEnv } from "../testing/fixture-repo";
import { restoreBundleBranch } from "./branch-read";

const BRANCH = "justshipped/1.2.0";
let root: string;
let work: string;
let git: GitRunner;
let tip: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-restore-"));
  const env = await isolatedGitEnv(join(root, "home"));
  const remoteDir = join(root, "remote.git");
  const editor = join(root, "editor");
  work = join(root, "work");
  for (const dir of [remoteDir, editor, work]) await mkdir(dir);
  await createGitRunner(remoteDir, env)(["init", "--quiet", "--bare", "--initial-branch=main"]);
  for (const dir of [editor, work]) {
    const run = createGitRunner(dir, env);
    await run(["init", "--quiet", "--template=", "--initial-branch=main"]);
    await run(["config", "user.name", "Pebble Maintainer"]);
    await run(["config", "user.email", "maintainer@pebble.example.com"]);
    await run(["config", "commit.gpgsign", "false"]);
    await run(["remote", "add", "origin", remoteDir]);
  }
  git = createGitRunner(work, env);
  await writeFile(join(work, "README.md"), "# Pebble\n");
  await git(["add", "--all"]);
  await git(["commit", "--quiet", "-m", "feat: add streak reminders"]);

  // The bundle branch as a person left it, with files a restore must not take.
  const push = createGitRunner(editor, env);
  const bundle = join(editor, "releases", "1.2.0");
  await mkdir(join(bundle, "social"), { recursive: true });
  await writeFile(join(bundle, "release.json"), '{ "version": "1.2.0" }\n');
  await writeFile(join(bundle, "changelog.md"), "## New\n\n- Streak reminders, é\n");
  await writeFile(join(bundle, "social", "bluesky.md"), "Pebble 1.2.0 is out.\n");
  await writeFile(join(bundle, "card.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await symlink("../../README.md", join(bundle, "linked.md"));
  await writeFile(join(editor, "releases", "outside.md"), "not in the bundle\n");
  await writeFile(join(editor, "README.md"), "# Not the bundle\n");
  await push(["add", "--all"]);
  await push(["commit", "--quiet", "-m", "chore(release): preview 1.2.0"]);
  await push(["push", "--quiet", "origin", `HEAD:refs/heads/${BRANCH}`]);
  tip = (await push(["rev-parse", "HEAD"])).trim();
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("restoreBundleBranch", () => {
  it("writes the branch's text files into the bundle folder and nothing else", async () => {
    const dir = join(work, "releases", "1.2.0");
    const restored = await restoreBundleBranch({ git, dir, branch: BRANCH });
    expect(restored).toEqual({
      tip,
      files: ["changelog.md", "release.json", "social/bluesky.md"],
    });
    expect(await readFile(join(dir, "changelog.md"), "utf8")).toBe(
      "## New\n\n- Streak reminders, é\n",
    );
    expect(existsSync(join(dir, "card.png"))).toBe(false);
    expect(existsSync(join(dir, "linked.md"))).toBe(false);
    expect(existsSync(join(work, "releases", "outside.md"))).toBe(false);
    expect(await readFile(join(work, "README.md"), "utf8")).toBe("# Pebble\n");
    expect((await git(["status", "--porcelain", "--untracked-files=no"])).trim()).toBe("");
  });

  it("returns nothing, and writes nothing, when the branch is not on the remote", async () => {
    const dir = join(work, "releases", "9.9.9");
    expect(await restoreBundleBranch({ git, dir, branch: "justshipped/9.9.9" })).toBeUndefined();
    expect(existsSync(dir)).toBe(false);
  });

  it("refuses a branch that is not a bundle branch", async () => {
    for (const branch of ["main", "justshipped/pebble/last", "justshipped/..", "--upload-pack=x"]) {
      await expect(
        restoreBundleBranch({ git, dir: join(work, "releases", "1.2.0"), branch }),
      ).rejects.toThrow(/not a bundle branch/);
    }
  });
});
