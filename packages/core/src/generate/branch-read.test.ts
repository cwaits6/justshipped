// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGitRunner, type GitRunner } from "../flow";
import { wavPayload } from "../testing/fake-voice";
import { isolatedGitEnv } from "../testing/fixture-repo";
import { MAX_BRANCH_BACKDROP_BYTES } from "./backdrops";
import { restoreBundleBranch } from "./branch-read";
import { MAX_BRANCH_VOICE_BYTES } from "./voice-over";

const BRANCH = "justshipped/1.2.0";
let root: string;
let work: string;
let editor: string;
let env: NodeJS.ProcessEnv;
let git: GitRunner;
let tip: string;

/** A PNG signature and `size` bytes in all. */
function png(size: number, fill = 7): Uint8Array {
  const bytes = new Uint8Array(size).fill(fill);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-restore-"));
  env = await isolatedGitEnv(join(root, "home"));
  const remoteDir = join(root, "remote.git");
  editor = join(root, "editor");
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
      replaced: 0,
      unchanged: 0,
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

  it("writes back the pictures behind the words, and never a link, a non-PNG or another path", async () => {
    const branch = "justshipped/1.3.0";
    const push = createGitRunner(editor, env);
    const bundle = join(editor, "releases", "1.3.0");
    const backdrops = join(bundle, "images", "backdrops");
    await mkdir(backdrops, { recursive: true });
    const picture = png(64, 0xff);
    await writeFile(join(bundle, "release.json"), '{ "version": "1.3.0" }\n');
    await writeFile(join(backdrops, "feature-card-x.png"), picture);
    await writeFile(join(backdrops, "not-a-png.png"), "hello, this is not a picture at all\n");
    await writeFile(join(backdrops, "too-big.png"), png(MAX_BRANCH_BACKDROP_BYTES + 1));
    await writeFile(join(bundle, "images", "feature-card-x.png"), picture);
    await symlink("../../../../README.md", join(backdrops, "linked.png"));
    await push(["add", "--all"]);
    await push(["commit", "--quiet", "-m", "chore(release): preview 1.3.0"]);
    await push(["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`]);

    const dir = join(work, "releases", "1.3.0");
    const warnings: string[] = [];
    const restored = await restoreBundleBranch({
      git,
      dir,
      branch,
      warn: (message) => warnings.push(message),
    });
    expect(restored?.files).toEqual(["images/backdrops/feature-card-x.png", "release.json"]);
    expect(
      new Uint8Array(await readFile(join(dir, "images", "backdrops", "feature-card-x.png"))),
    ).toEqual(picture);
    for (const name of ["not-a-png.png", "too-big.png", "linked.png"]) {
      expect(existsSync(join(dir, "images", "backdrops", name))).toBe(false);
    }
    expect(existsSync(join(dir, "images", "feature-card-x.png"))).toBe(false);
    expect(warnings).toHaveLength(2);
    expect(warnings.join("\n")).toContain("not-a-png.png");
    expect(warnings.join("\n")).toContain("too-big.png");
    expect((await git(["status", "--porcelain", "--untracked-files=no"])).trim()).toBe("");
  });

  it("writes back the voice-overs, and never one of the wrong container or over the cap", async () => {
    const branch = "justshipped/1.3.1";
    const push = createGitRunner(editor, env);
    const bundle = join(editor, "releases", "1.3.1");
    const voices = join(bundle, "video", "voice");
    await mkdir(voices, { recursive: true });
    const audio = wavPayload(300);
    await writeFile(join(bundle, "release.json"), '{ "version": "1.3.1" }\n');
    await writeFile(join(voices, "pr-1.wav"), audio);
    await writeFile(join(voices, "pr-1.json"), '{ "text": "Dark mode" }\n');
    await writeFile(join(voices, "pr-2.mp3"), audio);
    const big = new Uint8Array(MAX_BRANCH_VOICE_BYTES + 1);
    big.set(audio.subarray(0, 12));
    await writeFile(join(voices, "pr-3.wav"), big);
    // A sidecar whose audio was left off the branch when it was pushed.
    await writeFile(join(voices, "pr-4.json"), '{ "text": "Streaks" }\n');
    await push(["add", "--all"]);
    await push(["commit", "--quiet", "-m", "chore(release): preview 1.3.1"]);
    await push(["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`]);

    const dir = join(work, "releases", "1.3.1");
    // An earlier run's audio for a voice-over the branch's copy of is not used goes too.
    await mkdir(join(dir, "video", "voice"), { recursive: true });
    await writeFile(join(dir, "video", "voice", "pr-3.wav"), audio);
    await writeFile(join(dir, "video", "voice", "pr-4.wav"), audio);
    await writeFile(join(dir, "video", "voice", "pr-4.mp3"), audio);
    const warnings: string[] = [];
    const restored = await restoreBundleBranch({
      git,
      dir,
      branch,
      warn: (message) => warnings.push(message),
    });
    expect(restored?.files).toEqual([
      "release.json",
      "video/voice/pr-1.json",
      "video/voice/pr-1.wav",
      "video/voice/pr-4.json",
    ]);
    expect(new Uint8Array(await readFile(join(dir, "video", "voice", "pr-1.wav")))).toEqual(audio);
    expect(warnings).toHaveLength(2);
    expect(warnings.join("\n")).toContain("pr-2.mp3");
    expect(warnings.join("\n")).toContain("pr-3.wav");
    expect(existsSync(join(dir, "video", "voice", "pr-3.wav"))).toBe(false);
    expect(existsSync(join(dir, "video", "voice", "pr-4.wav"))).toBe(false);
    expect(existsSync(join(dir, "video", "voice", "pr-4.mp3"))).toBe(false);
  });

  it("counts local audio it would delete beside a sidecar as an edit, unless replacing", async () => {
    const branch = "justshipped/1.3.2";
    const push = createGitRunner(editor, env);
    const bundle = join(editor, "releases", "1.3.2");
    await mkdir(join(bundle, "video", "voice"), { recursive: true });
    await writeFile(join(bundle, "release.json"), '{ "version": "1.3.2" }\n');
    // A sidecar whose audio was left off the branch when it was pushed.
    await writeFile(join(bundle, "video", "voice", "pr-5.json"), '{ "text": "Streaks" }\n');
    await push(["add", "--all"]);
    await push(["commit", "--quiet", "-m", "chore(release): preview 1.3.2"]);
    await push(["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`]);

    const dir = join(work, "releases", "1.3.2");
    const local = join(dir, "video", "voice", "pr-5.wav");
    await mkdir(join(dir, "video", "voice"), { recursive: true });
    await writeFile(local, wavPayload(400));
    await expect(restoreBundleBranch({ git, dir, branch, localEdits: "refuse" })).rejects.toThrow(
      /video\/voice\/pr-5\.wav/,
    );
    expect(existsSync(local)).toBe(true);
    const kept = await restoreBundleBranch({ git, dir, branch, localEdits: "keep" });
    expect(kept?.kept).toEqual(["video/voice/pr-5.wav"]);
    expect(existsSync(local)).toBe(true);
    await restoreBundleBranch({ git, dir, branch, localEdits: "replace" });
    expect(existsSync(local)).toBe(false);
  });

  it("never writes a picture through a linked folder", async () => {
    const dir = join(work, "releases", "1.3.0-linked");
    const elsewhere = join(root, "elsewhere");
    await mkdir(elsewhere, { recursive: true });
    await mkdir(dir, { recursive: true });
    await symlink(elsewhere, join(dir, "images"));
    await expect(
      restoreBundleBranch({ git, dir, branch: "justshipped/1.3.0", path: "releases/1.3.0" }),
    ).rejects.toThrow(/symlink/);
    expect(existsSync(join(elsewhere, "backdrops"))).toBe(false);
  });

  it("refuses a branch that is not a bundle branch", async () => {
    for (const branch of ["main", "justshipped/pebble/last", "justshipped/..", "--upload-pack=x"]) {
      await expect(
        restoreBundleBranch({ git, dir: join(work, "releases", "1.2.0"), branch }),
      ).rejects.toThrow(/not a bundle branch/);
    }
  });
});
