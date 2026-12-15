// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Config } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGitRunner, type GitRunner, NO_ORIGIN_REMOTE } from "../flow";
import { isolatedGitEnv } from "../testing/fixture-repo";
import { LocalEditsError, pullBundleBranch } from "./branch-read";

const BRANCH = "justshipped/1.2.0";
const FIRST = "## New\n\n- Streak reminders\n";
const SECOND = "## New\n\n- Streak reminders, in the evening\n";
const config = Config.parse({ app: { name: "Pebble" } });

let root: string;
let remoteDir: string;
let env: NodeJS.ProcessEnv;
let tip: string;
let count = 0;

function png(size: number): Uint8Array {
  const bytes = new Uint8Array(size).fill(7);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
}

async function repository(dir: string, origin = true): Promise<GitRunner> {
  await mkdir(dir);
  const git = createGitRunner(dir, env);
  await git(["init", "--quiet", "--template=", "--initial-branch=main"]);
  await git(["config", "user.name", "Pebble Maintainer"]);
  await git(["config", "user.email", "maintainer@pebble.example.com"]);
  await git(["config", "commit.gpgsign", "false"]);
  if (origin) await git(["remote", "add", "origin", remoteDir]);
  return git;
}

/** A checkout of Pebble with `origin` set and no bundle folder yet. */
async function checkout(origin = true): Promise<{ cwd: string; dir: string; git: GitRunner }> {
  const cwd = join(root, `work-${count++}`);
  const git = await repository(cwd, origin);
  await writeFile(join(cwd, "README.md"), "# Pebble\n");
  await git(["add", "--all"]);
  await git(["commit", "--quiet", "-m", "feat: add streak reminders"]);
  return { cwd, dir: join(cwd, "releases", "1.2.0"), git };
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-pull-"));
  env = await isolatedGitEnv(join(root, "home"));
  remoteDir = join(root, "remote.git");
  await mkdir(remoteDir);
  await createGitRunner(remoteDir, env)(["init", "--quiet", "--bare", "--initial-branch=main"]);

  // The bundle branch: a preview, then a person's edit of the changelog.
  const editor = join(root, "editor");
  const push = await repository(editor);
  const bundle = join(editor, "releases", "1.2.0");
  await mkdir(join(bundle, "social"), { recursive: true });
  await mkdir(join(bundle, "images", "backdrops"), { recursive: true });
  await writeFile(join(bundle, "release.json"), '{ "version": "1.2.0" }\n');
  await writeFile(join(bundle, "changelog.md"), FIRST);
  await writeFile(join(bundle, "social", "bluesky.md"), "Pebble 1.2.0 is out.\n");
  await writeFile(join(bundle, "images", "backdrops", "streaks.png"), png(64));
  await push(["add", "--all"]);
  await push(["commit", "--quiet", "-m", "chore(release): preview 1.2.0"]);
  await writeFile(join(bundle, "changelog.md"), SECOND);
  await push(["commit", "--quiet", "--all", "-m", "docs: say when reminders arrive"]);
  await push(["push", "--quiet", "origin", `HEAD:refs/heads/${BRANCH}`]);
  tip = (await push(["rev-parse", "HEAD"])).trim();
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("pullBundleBranch", () => {
  it("fetches the branch's text files and pictures into the bundle folder", async () => {
    const { cwd, dir, git } = await checkout();
    const head = (await git(["rev-parse", "HEAD"])).trim();
    const pulled = await pullBundleBranch({ git, cwd, config, version: "1.2.0" });
    expect(pulled).toEqual({
      found: true,
      branch: BRANCH,
      dir,
      tip,
      files: ["changelog.md", "images/backdrops/streaks.png", "release.json", "social/bluesky.md"],
      replaced: 0,
      unchanged: 0,
    });
    expect(await readFile(join(dir, "changelog.md"), "utf8")).toBe(SECOND);
    expect((await readFile(join(dir, "images", "backdrops", "streaks.png"))).length).toBe(64);
    // Only the bundle folder changed: no branch was made or checked out here.
    expect((await git(["rev-parse", "HEAD"])).trim()).toBe(head);
    expect((await git(["branch", "--list"])).trim()).toBe("* main");
    expect((await git(["status", "--porcelain"])).trim()).toBe("?? releases/");

    // A second pull finds the same bytes and replaces nothing.
    const again = await pullBundleBranch({ git, cwd, config, version: "1.2.0" });
    expect(again).toMatchObject({ found: true, replaced: 0, unchanged: 4 });
  });

  it("takes the release's tag for its version", async () => {
    const { cwd, dir, git } = await checkout();
    const pulled = await pullBundleBranch({ git, cwd, config, version: "v1.2.0" });
    expect(pulled).toMatchObject({ found: true, branch: BRANCH, dir });
  });

  it("says the branch is not there, and makes no folder", async () => {
    const { cwd, git } = await checkout();
    expect(await pullBundleBranch({ git, cwd, config, version: "9.9.9" })).toEqual({
      found: false,
      branch: "justshipped/9.9.9",
    });
    expect(existsSync(join(cwd, "releases"))).toBe(false);
  });

  it("stops, and changes nothing, when the folder has an edit the branch lacks", async () => {
    const { cwd, dir, git } = await checkout();
    await pullBundleBranch({ git, cwd, config, version: "1.2.0" });
    const edit = `${SECOND}- Quieter weekends\n`;
    await writeFile(join(dir, "changelog.md"), edit);
    await rm(join(dir, "social", "bluesky.md"));

    const error = await pullBundleBranch({ git, cwd, config, version: "1.2.0" }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(LocalEditsError);
    expect((error as LocalEditsError).files).toEqual(["changelog.md"]);
    expect((error as Error).message).toBe(
      "releases/1.2.0 has edits justshipped/1.2.0 does not have: changelog.md. Nothing was changed. Push them first (Push to release in the studio), or take the branch's copy with `justshipped pull 1.2.0 --take-branch`.",
    );
    expect(await readFile(join(dir, "changelog.md"), "utf8")).toBe(edit);
    // Nothing at all was written, not even a file the folder lacked.
    expect(existsSync(join(dir, "social", "bluesky.md"))).toBe(false);

    const taken = await pullBundleBranch({ git, cwd, config, version: "1.2.0", takeBranch: true });
    expect(taken).toMatchObject({ found: true, replaced: 1, unchanged: 2 });
    expect(await readFile(join(dir, "changelog.md"), "utf8")).toBe(SECOND);
    expect(existsSync(join(dir, "social", "bluesky.md"))).toBe(true);
  });

  it("brings an older copy of the branch up to date without being told to", async () => {
    const { cwd, dir, git } = await checkout();
    await pullBundleBranch({ git, cwd, config, version: "1.2.0" });
    // What the branch held before the person's edit: not an edit of this folder's own.
    await writeFile(join(dir, "changelog.md"), FIRST);
    const pulled = await pullBundleBranch({ git, cwd, config, version: "1.2.0" });
    expect(pulled).toMatchObject({ found: true, replaced: 1, unchanged: 3 });
    expect(await readFile(join(dir, "changelog.md"), "utf8")).toBe(SECOND);
  });

  it("leaves a file only the folder has where it is", async () => {
    const { cwd, dir, git } = await checkout();
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "notes.md"), "Ask River about the screenshot.\n");
    await pullBundleBranch({ git, cwd, config, version: "1.2.0" });
    expect(await readFile(join(dir, "notes.md"), "utf8")).toBe("Ask River about the screenshot.\n");
  });

  it.each([
    "-x",
    "--upload-pack=touch pwned",
    "../x",
    "a/b",
    "x..y",
    "1.2.0.lock",
    "1.2.0@{1}",
    "1.2.0 ; rm -rf .",
    "$(id)",
    "",
    ".",
  ])("refuses the version %j before git is run", async (version) => {
    const calls: string[][] = [];
    const git: GitRunner = async (args) => {
      calls.push([...args]);
      return "";
    };
    await expect(pullBundleBranch({ git, cwd: root, config, version })).rejects.toThrow(
      /is not a release version/,
    );
    expect(calls).toEqual([]);
  });

  it("says in plain words that there is no origin", async () => {
    const { cwd, git } = await checkout(false);
    await expect(pullBundleBranch({ git, cwd, config, version: "1.2.0" })).rejects.toThrow(
      NO_ORIGIN_REMOTE,
    );
    expect(existsSync(join(cwd, "releases"))).toBe(false);
  });
});
