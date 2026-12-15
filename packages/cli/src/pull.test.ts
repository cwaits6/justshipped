// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bundleBranch,
  createGitRunner,
  type GitRunner,
  NO_ORIGIN_REMOTE,
  pushBundle,
} from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo, isolatedGitEnv } from "@justshipped/core/testing";
import { afterEach, describe, expect, it } from "vitest";
import { type RunEnv, run } from "./run";
import { launchPage, type StudioEnv, studioCommand } from "./studio";

const CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
outputs:
  social: { channels: [bluesky] }
`;
const BRANCH = "justshipped/1.1.0";
const ASSETS = { "index.html": new TextEncoder().encode("<!doctype html><title>Studio</title>") };

let repo: FixtureRepo | undefined;
let scratch: string | undefined;
afterEach(async () => {
  await repo?.cleanup();
  repo = undefined;
  if (scratch) await rm(scratch, { recursive: true, force: true });
  scratch = undefined;
});

/**
 * Pebble's repository with a bare `origin` that holds the bundle branch of 1.1.0, as a preview
 * leaves it, and no bundle folder in the checkout.
 */
async function world(options: { origin?: boolean } = {}) {
  repo = await buildFixtureRepo("v-tags");
  scratch = await mkdtemp(join(tmpdir(), "justshipped-cli-pull-"));
  const cwd = repo.dir;
  const gitEnv = await isolatedGitEnv(join(scratch, "home"));
  const calls: string[][] = [];
  const real = createGitRunner(cwd, gitEnv);
  const git: GitRunner = (args, more) => {
    calls.push([...args]);
    return real(args, more);
  };
  await writeFile(join(cwd, "justshipped.config.yaml"), CONFIG);
  const env: RunEnv & StudioEnv = {
    cwd,
    now: () => new Date("2026-05-04T12:00:00.000Z"),
    fetch: () => Promise.reject(new Error("no network in tests")),
    getEnv: () => undefined,
    git,
    assets: ASSETS,
  };
  const cli = (args: string[]) => run(args, env);
  const dir = join(cwd, "releases", "1.1.0");
  const remoteDir = join(scratch, "remote.git");
  if (options.origin !== false) {
    await mkdir(remoteDir);
    await createGitRunner(
      remoteDir,
      gitEnv,
    )(["init", "--quiet", "--bare", "--initial-branch=main"]);
    await real(["remote", "add", "origin", remoteDir]);
    expect((await cli(["generate", "--no-ai", "--to", "v1.1.0"])).code).toBe(0);
    await pushBundle({
      git: real,
      dir,
      branch: bundleBranch("1.1.0"),
      message: "chore(release): preview 1.1.0",
      author: { name: "Pebble Maintainer", email: "maintainer@pebble.example.com" },
    });
    await rm(join(cwd, "releases"), { recursive: true, force: true });
  }
  calls.length = 0;
  const remote = createGitRunner(remoteDir, gitEnv);
  const originRefs = () => remote(["for-each-ref", "--format=%(objectname) %(refname)"]);
  return { cwd, dir, env, cli, calls, real, originRefs };
}

describe("pull", () => {
  it("fetches the bundle branch into the bundle folder and says how to open it", async () => {
    const w = await world();
    const refs = await w.originRefs();
    const head = await w.real(["rev-parse", "HEAD"]);
    const result = await w.cli(["pull", "1.1.0"]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(
      /^\S Fetched justshipped\/1\.1\.0 into releases\/1\.1\.0 \(\d+ files\)\nOpen it: justshipped studio\n$/,
    );
    expect(await readFile(join(w.dir, "changelog.md"), "utf8")).toContain("Pebble");
    expect(JSON.parse(await readFile(join(w.dir, "release.json"), "utf8")).version).toBe("1.1.0");
    // Reading only: origin, HEAD and the local branches are as they were.
    expect(await w.originRefs()).toBe(refs);
    expect(await w.real(["rev-parse", "HEAD"])).toBe(head);
    expect((await w.real(["branch", "--list"])).trim()).toBe("* main");
    expect(w.calls.some(([verb]) => verb === "push" || verb === "checkout")).toBe(false);

    const json = JSON.parse((await w.cli(["pull", "v1.1.0", "--json"])).stdout);
    expect(json).toMatchObject({
      found: true,
      branch: BRANCH,
      bundle: "releases/1.1.0",
      replaced: 0,
    });
    expect(json.files).toContain("changelog.md");
    expect(json.unchanged).toBe(json.files.length);
  });

  it("names the config it read in the command that opens the bundle", async () => {
    const w = await world();
    await writeFile(join(w.cwd, "pebble release.yaml"), CONFIG);
    const result = await w.cli(["pull", "1.1.0", "--config", "pebble release.yaml"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(
      /\nOpen it: justshipped studio --config 'pebble release\.yaml'\n$/,
    );
  });

  it("stops at an edit the branch does not have, names it, and replaces it only with --take-branch", async () => {
    const w = await world();
    expect((await w.cli(["pull", "1.1.0"])).code).toBe(0);
    const changelog = join(w.dir, "changelog.md");
    const onBranch = await readFile(changelog, "utf8");
    const edited = `${onBranch}\nReminders now arrive in the evening.\n`;
    await writeFile(changelog, edited);

    const stopped = await w.cli(["pull", "1.1.0"]);
    expect(stopped.code).toBe(1);
    expect(stopped.stdout).toBe("");
    expect(stopped.stderr).toBe(
      "justshipped pull: releases/1.1.0 has edits justshipped/1.1.0 does not have: changelog.md. Nothing was changed. Push them first (Push to release in the studio), or take the branch's copy with `justshipped pull 1.1.0 --take-branch`.\n",
    );
    expect(await readFile(changelog, "utf8")).toBe(edited);

    const taken = await w.cli(["pull", "1.1.0", "--take-branch"]);
    expect(taken.code).toBe(0);
    expect(taken.stdout).toMatch(/\(\d+ files, 1 replaced\)/);
    expect(await readFile(changelog, "utf8")).toBe(onBranch);
  });

  it("says there is no such branch, and makes no folder", async () => {
    const w = await world();
    const result = await w.cli(["pull", "9.9.9"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      "justshipped pull: There is no justshipped/9.9.9 branch on origin. `justshipped preview` makes it for a release pull request.\n",
    );
    expect(existsSync(join(w.cwd, "releases"))).toBe(false);
  });

  it.each(["../x", "a/b", "x..y", "1.1.0;id", "--upload-pack=x", "-x"])(
    "refuses %j before git is run",
    async (version) => {
      const w = await world({ origin: false });
      // After `--`, so an argument that looks like an option still arrives as the version.
      const result = await w.cli(["pull", "--", version]);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("is not a release version");
      expect(w.calls).toEqual([]);
      expect(existsSync(join(w.cwd, "releases"))).toBe(false);
    },
  );

  it("says the one plain sentence when there is no origin", async () => {
    const w = await world({ origin: false });
    const result = await w.cli(["pull", "1.1.0"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(`justshipped pull: ${NO_ORIGIN_REMOTE}\n`);
    const verbose = await w.cli(["pull", "1.1.0", "--verbose"]);
    expect(verbose.stderr).toContain(`${NO_ORIGIN_REMOTE}\ngit said: git ls-remote failed: fatal:`);
  });

  it("needs exactly one version, and is listed in the help", async () => {
    const w = await world({ origin: false });
    expect((await w.cli(["pull"])).stderr).toContain("Give one release version");
    expect((await w.cli(["pull", "1.1.0", "1.2.0"])).code).toBe(1);
    expect((await w.cli(["pull", "--help"])).stdout).toContain("--take-branch");
    expect((await run(["--help"])).stdout).toContain("pull <version>");
    expect(w.calls).toEqual([]);
  });
});

describe("studio --from-branch", () => {
  /** Runs the studio until it has printed its link, then stops it. */
  async function studio(env: StudioEnv, args: string[]) {
    const stop = new AbortController();
    let printed = "";
    const opened: string[] = [];
    const result = await studioCommand(["--port", "0", ...args], {
      ...env,
      opener: (url) => opened.push(url),
      signal: stop.signal,
      write: (text) => {
        printed += text;
        if (text.includes("Studio is running")) stop.abort();
      },
    });
    return { result, printed, opened };
  }

  it("fetches the bundle branch, then starts the studio at that release", async () => {
    const w = await world();
    const { result, printed, opened } = await studio(w.env, ["--from-branch", "1.1.0", "--open"]);
    expect(result).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(printed).toMatch(
      /^\S Fetched justshipped\/1\.1\.0 into releases\/1\.1\.0 \(\d+ files\)\n/,
    );
    expect(printed).toMatch(
      /Studio is running at http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]{43}#\/releases\/1\.1\.0\n/,
    );
    expect(existsSync(join(w.dir, "release.json"))).toBe(true);
    // The browser is handed a launch file, never the token; its form leads to the release.
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatch(/^file:/);
  });

  it("puts the release in the launch page's address, escaped", () => {
    const page = launchPage("http://127.0.0.1:4800/", "t", "l", "#/releases/1.1.0");
    expect(page).toContain('action="http://127.0.0.1:4800/session#/releases/1.1.0"');
    expect(launchPage("http://127.0.0.1:4800/", "t", "l")).toContain(
      'action="http://127.0.0.1:4800/session"',
    );
  });

  it("does not start the studio when the folder has edits the branch lacks", async () => {
    const w = await world();
    expect((await w.cli(["pull", "1.1.0"])).code).toBe(0);
    const changelog = join(w.dir, "changelog.md");
    const edited = `${await readFile(changelog, "utf8")}\nReminders now arrive in the evening.\n`;
    await writeFile(changelog, edited);

    const { result, printed, opened } = await studio(w.env, ["--from-branch", "1.1.0", "--open"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      "justshipped studio: releases/1.1.0 has edits justshipped/1.1.0 does not have: changelog.md.",
    );
    expect(printed).toBe("");
    expect(opened).toEqual([]);
    expect(await readFile(changelog, "utf8")).toBe(edited);

    const taken = await studio(w.env, ["--from-branch", "1.1.0", "--take-branch"]);
    expect(taken.result.code).toBe(0);
    expect(taken.printed).toContain("1 replaced");
    expect(await readFile(changelog, "utf8")).not.toBe(edited);
  });

  it("does not start the studio when the branch or the remote is not there", async () => {
    const w = await world();
    const missing = await studio(w.env, ["--from-branch", "9.9.9"]);
    expect(missing.result.code).toBe(1);
    expect(missing.result.stderr).toBe(
      "justshipped studio: There is no justshipped/9.9.9 branch on origin. `justshipped preview` makes it for a release pull request.\n",
    );
    expect(missing.printed).toBe("");

    await w.real(["remote", "remove", "origin"]);
    const noRemote = await studio(w.env, ["--from-branch", "1.1.0"]);
    expect(noRemote.result.stderr).toBe(`justshipped studio: ${NO_ORIGIN_REMOTE}\n`);
    expect(noRemote.printed).toBe("");
  });

  it("takes --take-branch only with --from-branch, and a hostile version never reaches git", async () => {
    const w = await world({ origin: false });
    const alone = await studio(w.env, ["--take-branch"]);
    expect(alone.result.stderr).toContain("--take-branch needs --from-branch");
    const hostile = await studio(w.env, ["--from-branch=--upload-pack=x"]);
    expect(hostile.result.code).toBe(1);
    expect(hostile.result.stderr).toContain("is not a release version");
    expect(hostile.printed).toBe("");
    expect(w.calls).toEqual([]);
  });
});
