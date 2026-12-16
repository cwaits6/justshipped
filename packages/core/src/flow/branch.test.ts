// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { writeBundle } from "../bundle";
import { MAX_BRANCH_BACKDROP_BYTES } from "../generate/backdrops";
import { MAX_BRANCH_VOICE_BYTES } from "../generate/voice-over";
import { wavPayload } from "../testing/fake-voice";
import { isolatedGitEnv, removeTree } from "../testing/fixture-repo";
import { bundleBranch, deleteBundleBranch, pushBundle } from "./branch";
import { createGitRunner, type GitRunner } from "./git";

// Every step spawns git; on a busy machine the defaults are too tight.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const TOOL_BRANCH = "release-please--branches--main";
const BRANCH = "justshipped/1.2.0";
const author = { name: "Pebble Maintainer", email: "maintainer@pebble.example.com" };

let root: string;
let work: string;
let git: GitRunner;
let remote: GitRunner;
let bundle: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-flow-"));
  const env = await isolatedGitEnv(join(root, "home"));
  const remoteDir = join(root, "remote.git");
  work = join(root, "work");
  await mkdir(remoteDir);
  await mkdir(work);
  remote = createGitRunner(remoteDir, env);
  git = createGitRunner(work, env);
  await remote(["init", "--quiet", "--bare", "--template=", "--initial-branch=main"]);
  await git(["init", "--quiet", "--template=", "--initial-branch=main"]);
  await git(["config", "user.name", author.name]);
  await git(["config", "user.email", author.email]);
  await git(["config", "commit.gpgsign", "false"]);
  await git(["remote", "add", "origin", remoteDir]);
  await writeFile(join(work, "README.md"), "# Pebble\n");
  await git(["add", "--all"]);
  await git(["commit", "--quiet", "-m", "feat: add streak reminders"]);
  await git(["switch", "--quiet", "--create", TOOL_BRANCH]);
  await writeFile(join(work, "CHANGELOG.md"), "## 1.2.0\n");
  await git(["add", "--all"]);
  await git(["commit", "--quiet", "-m", "chore: release 1.2.0"]);
  await git(["switch", "--quiet", "main"]);
  await git(["push", "--quiet", "origin", "main", TOOL_BRANCH]);

  bundle = join(work, "releases", "1.2.0");
  await mkdir(join(bundle, "social"), { recursive: true });
  await mkdir(join(bundle, "images"), { recursive: true });
  await writeFile(join(bundle, "release.json"), '{ "version": "1.2.0" }\n');
  await writeFile(join(bundle, "changelog.md"), "## 1.2.0\n\n- Streak reminders\n");
  await writeFile(join(bundle, "social", "bluesky.txt"), "Pebble 1.2.0 is out.\n");
  await writeFile(join(bundle, "images", "card.json"), '{ "template": "card" }\n');
  await writeFile(join(bundle, "images", "card.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(join(bundle, "bundle.zip"), Buffer.from([0x50, 0x4b, 0x03, 0x04]));
});

afterAll(async () => {
  await removeTree(root);
});

/** Everything `pushBundle` must leave alone, local and remote. */
async function untouched() {
  return {
    head: await git(["rev-parse", "HEAD"]),
    current: await git(["branch", "--show-current"]),
    localBranches: await git(["for-each-ref", "refs/heads"]),
    index: await git(["ls-files", "--stage"]),
    status: await git(["status", "--porcelain"]),
    remoteMain: await remote(["rev-parse", "refs/heads/main"]),
    remoteTool: await remote(["rev-parse", `refs/heads/${TOOL_BRANCH}`]),
  };
}

const push = () =>
  pushBundle({ git, dir: bundle, branch: BRANCH, message: "docs: preview Pebble 1.2.0", author });

const lines = (text: string) => text.split("\n").filter((line) => line !== "");

describe("createGitRunner", () => {
  it("stays in its own repository when the environment points git at another", async () => {
    const here = (await git(["rev-parse", "--absolute-git-dir"])).trim();
    vi.stubEnv("GIT_DIR", join(root, "remote.git"));
    vi.stubEnv("GIT_WORK_TREE", root);
    try {
      expect((await createGitRunner(work)(["rev-parse", "--absolute-git-dir"])).trim()).toBe(here);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("bundleBranch", () => {
  it("names the branch after the version", () => {
    expect(bundleBranch("1.2.0")).toBe("justshipped/1.2.0");
    expect(bundleBranch("api/v2.0.0")).toBe("justshipped/api-v2.0.0");
  });

  it("gives a name git accepts for a version it would refuse as it is", async () => {
    for (const version of ["1.2.0+build.lock", "1..2.0"]) {
      const branch = bundleBranch(version);
      expect(await git(["check-ref-format", "--branch", branch])).toBe(`${branch}\n`);
      expect(await deleteBundleBranch({ git, branch })).toBe(false);
    }
    expect(bundleBranch("1.2.0+build.lock")).toBe("justshipped/1.2.0+build-lock");
  });
});

describe("pushBundle", () => {
  it("creates the branch with only the bundle's text files and touches nothing else", async () => {
    const before = await untouched();
    const result = await push();

    expect(result).toMatchObject({ created: true, changed: true });
    expect((await remote(["rev-parse", `refs/heads/${BRANCH}`])).trim()).toBe(result.commit);
    expect(lines(await remote(["ls-tree", "-r", "--name-only", BRANCH]))).toEqual([
      "releases/1.2.0/changelog.md",
      "releases/1.2.0/images/card.json",
      "releases/1.2.0/release.json",
      "releases/1.2.0/social/bluesky.txt",
    ]);
    expect(result.files.sort()).toEqual(
      lines(await remote(["ls-tree", "-r", "--name-only", BRANCH])),
    );
    // A history of its own: the first commit has no parent.
    expect(lines(await remote(["rev-list", BRANCH]))).toEqual([result.commit]);
    expect(await remote(["show", `${BRANCH}:releases/1.2.0/changelog.md`])).toBe(
      "## 1.2.0\n\n- Streak reminders\n",
    );
    expect(await untouched()).toEqual(before);
  });

  it("adds one commit on a second run with a changed file, and none when nothing changed", async () => {
    const before = await untouched();
    const first = (await remote(["rev-parse", `refs/heads/${BRANCH}`])).trim();

    expect(await push()).toMatchObject({ commit: first, created: false, changed: false });
    expect(lines(await remote(["rev-list", BRANCH]))).toEqual([first]);

    await writeFile(join(bundle, "changelog.md"), "## 1.2.0\n\n- Streak reminders, by hand\n");
    await writeFile(join(bundle, "images", "card.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]));
    const second = await push();
    expect(second).toMatchObject({ created: false, changed: true });
    expect(lines(await remote(["rev-list", BRANCH]))).toEqual([second.commit, first]);
    expect(await remote(["ls-tree", "-r", "--name-only", BRANCH])).not.toMatch(/\.(png|zip)$/m);
    expect(await untouched()).toEqual(before);
  });

  it("refuses to commit on a branch that moved since the bundle was made", async () => {
    const before = await untouched();
    const tip = (await remote(["rev-parse", `refs/heads/${BRANCH}`])).trim();
    const stale = (await remote(["rev-parse", `refs/heads/${BRANCH}~1`])).trim();
    for (const expectedTip of [stale, null]) {
      await expect(
        pushBundle({
          git,
          dir: bundle,
          branch: BRANCH,
          message: "docs: preview",
          author,
          expectedTip,
        }),
      ).rejects.toThrow("changed on origin");
    }
    expect((await remote(["rev-parse", `refs/heads/${BRANCH}`])).trim()).toBe(tip);
    expect(
      await pushBundle({
        git,
        dir: bundle,
        branch: BRANCH,
        message: "docs: preview",
        author,
        expectedTip: tip,
      }),
    ).toMatchObject({ commit: tip, changed: false });
    expect(await untouched()).toEqual(before);
  });

  it("refuses any branch that is not a bundle branch", async () => {
    const before = await untouched();
    for (const branch of ["main", TOOL_BRANCH, "justshipped/pebble/last", "justshipped/../main"]) {
      await expect(
        pushBundle({ git, dir: bundle, branch, message: "docs: preview", author }),
      ).rejects.toThrow("Refusing to touch");
      await expect(deleteBundleBranch({ git, branch })).rejects.toThrow("Refusing to touch");
    }
    expect(await untouched()).toEqual(before);
  });

  it("carries the pictures behind the words, within the caps, and no other binary file", async () => {
    const pictured = join(work, "releases", "1.3.0");
    const backdrops = join(pictured, "images", "backdrops");
    await mkdir(join(backdrops, "sub"), { recursive: true });
    await writeFile(join(pictured, "release.json"), '{ "version": "1.3.0" }\n');
    // Bytes no text encoding survives, so a lossy round trip shows.
    const picture = png(64, 0xff);
    await writeFile(join(backdrops, "feature-card-x.png"), picture);
    await writeFile(join(backdrops, "not-a-png.png"), "hello, this is not a picture at all\n");
    await writeFile(join(backdrops, "sub", "nested.png"), picture);
    await writeFile(join(pictured, "images", "feature-card-x.png"), picture);
    const outside = join(root, "outside.png");
    await writeFile(outside, picture);
    await symlink(outside, join(backdrops, "linked.png"));
    await writeFile(join(backdrops, "too-big.png"), png(MAX_BRANCH_BACKDROP_BYTES + 1));
    // Four of 7 MiB fit in 32 MiB together; the fifth does not.
    for (const name of ["a", "b", "c", "d", "e"]) {
      await writeFile(join(backdrops, `${name}.png`), png(7 * 1024 * 1024));
    }

    const before = await untouched();
    const warnings: string[] = [];
    const branch = "justshipped/1.3.0";
    const result = await pushBundle({
      git,
      dir: pictured,
      branch,
      message: "docs: preview Pebble 1.3.0",
      author,
      warn: (message) => warnings.push(message),
    });
    const tree = lines(await remote(["ls-tree", "-r", "--name-only", branch]));
    expect(tree).toEqual([
      "releases/1.3.0/images/backdrops/a.png",
      "releases/1.3.0/images/backdrops/b.png",
      "releases/1.3.0/images/backdrops/c.png",
      "releases/1.3.0/images/backdrops/d.png",
      "releases/1.3.0/images/backdrops/feature-card-x.png",
      "releases/1.3.0/release.json",
    ]);
    expect(result.files.sort()).toEqual(tree);
    expect(result.leftOff).toEqual(["images/backdrops/e.png", "images/backdrops/too-big.png"]);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("images/backdrops/e.png");
    expect(warnings[0]).toContain("32 MiB");
    expect(warnings[1]).toContain("images/backdrops/too-big.png");
    expect(warnings[1]).toContain("8 MiB");
    const blob = await remote(
      ["cat-file", "blob", `${branch}:releases/1.3.0/images/backdrops/feature-card-x.png`],
      { encoding: "base64" },
    );
    expect(Buffer.from(blob, "base64")).toEqual(Buffer.from(picture));
    expect(await untouched()).toEqual(before);
    expect(await deleteBundleBranch({ git, branch })).toBe(true);
  });

  it("carries the voice-overs of their container, within the caps", async () => {
    const voiced = join(work, "releases", "1.3.5");
    const voices = join(voiced, "video", "voice");
    await mkdir(voices, { recursive: true });
    await writeFile(join(voiced, "release.json"), '{ "version": "1.3.5" }\n');
    const audio = wavPayload(300);
    await writeFile(join(voices, "pr-1.wav"), audio);
    await writeFile(join(voices, "pr-1.json"), '{ "text": "Dark mode" }\n');
    // A WAV under an .mp3 name, and one over the cap.
    await writeFile(join(voices, "pr-2.mp3"), audio);
    const big = new Uint8Array(MAX_BRANCH_VOICE_BYTES + 1);
    big.set(audio.subarray(0, 12));
    await writeFile(join(voices, "pr-3.wav"), big);
    await writeFile(join(voiced, "video", "release-vertical.mp4"), audio);
    const warnings: string[] = [];
    const branch = "justshipped/1.3.5";
    const result = await pushBundle({
      git,
      dir: voiced,
      branch,
      message: "docs: preview Pebble 1.3.5",
      author,
      warn: (message) => warnings.push(message),
    });
    expect(lines(await remote(["ls-tree", "-r", "--name-only", branch]))).toEqual([
      "releases/1.3.5/release.json",
      "releases/1.3.5/video/voice/pr-1.json",
      "releases/1.3.5/video/voice/pr-1.wav",
    ]);
    expect(result.leftOff).toEqual(["video/voice/pr-3.wav"]);
    expect(warnings).toHaveLength(1);
    const blob = await remote(
      ["cat-file", "blob", `${branch}:releases/1.3.5/video/voice/pr-1.wav`],
      {
        encoding: "base64",
      },
    );
    expect(new Uint8Array(Buffer.from(blob, "base64"))).toEqual(audio);
    expect(await deleteBundleBranch({ git, branch })).toBe(true);
  });

  it("leaves internal/ off the branch and out of its release.json", async () => {
    const memo = "Tell customers the fix lands on Friday.";
    const dir = join(work, "releases", "1.4.0");
    await writeBundle(
      dir,
      {
        schemaVersion: 1,
        app: "Pebble",
        version: "1.4.0",
        prerelease: false,
        languages: ["en"],
        range: { from: "v1.3.0", to: "v1.4.0" },
        generatedAt: "2026-05-04T12:00:00.000Z",
        generator: { name: "justshipped", version: "0.0.0" },
        model: null,
        changes: [],
        items: [],
        genericLine: null,
        securityLine: null,
        outputs: {
          changelog: { path: "changelog.md" },
          social: [],
          images: [],
          versions: { support: { path: "internal/support.md" } },
        },
        fileHashes: {},
        overrides: [{ kind: "text", target: "internal/support.md", value: memo }],
      },
      { "changelog.md": "## 1.4.0\n", "internal/support.md": `${memo}\n` },
    );
    const branch = "justshipped/1.4.0";
    const result = await pushBundle({ git, dir, branch, message: "docs: preview", author });
    const tree = lines(await remote(["ls-tree", "-r", "--name-only", branch]));
    expect(tree).toEqual(["releases/1.4.0/changelog.md", "releases/1.4.0/release.json"]);
    expect(result.files.sort()).toEqual(tree);
    const manifest = await remote(["show", `${branch}:releases/1.4.0/release.json`]);
    expect(manifest).not.toContain("internal/");
    expect(manifest).not.toContain(memo);
    expect(await deleteBundleBranch({ git, branch })).toBe(true);

    // A release.json that cannot be read and names internal/ is refused, not sent.
    await writeFile(join(dir, "release.json"), '{ "overrides": "internal/support.md" }\n');
    await expect(
      pushBundle({ git, dir, branch, message: "docs: preview", author }),
    ).rejects.toThrow(/stay off the bundle branch/);
  });
});

/** A PNG signature and `size` bytes in all. */
function png(size: number, fill = 7): Uint8Array {
  const bytes = new Uint8Array(size).fill(fill);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
}

describe("deleteBundleBranch", () => {
  it("deletes the branch on the remote and tolerates a missing one", async () => {
    const before = await untouched();
    expect(await deleteBundleBranch({ git, branch: BRANCH })).toBe(true);
    expect(await remote(["for-each-ref", "refs/heads/justshipped"])).toBe("");
    expect(await deleteBundleBranch({ git, branch: BRANCH })).toBe(false);
    expect(await untouched()).toEqual(before);
  });
});
