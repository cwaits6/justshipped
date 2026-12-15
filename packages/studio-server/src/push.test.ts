// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { MAX_BRANCH_BACKDROP_BYTES, writeBundle } from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo, isolatedGitEnv } from "@justshipped/core/testing";
import { Config } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { CHANGELOG, FILES, pebbleBundle, testApp, VERSION } from "./test-helpers";

const run = promisify(execFile);
let repo: FixtureRepo | undefined;
let scratch: string | undefined;
afterEach(async () => {
  await repo?.cleanup();
  if (scratch) await rm(scratch, { recursive: true, force: true });
});

describe("push to release", () => {
  it("commits the bundle's text files to the bundle branch on the remote", async () => {
    repo = await buildFixtureRepo("v-tags");
    scratch = await mkdtemp(join(tmpdir(), "justshipped-studio-push-"));
    const env = {
      ...(await isolatedGitEnv(join(scratch, "home"))),
      GIT_AUTHOR_NAME: "Pebble Maintainer",
      GIT_AUTHOR_EMAIL: "maintainer@pebble.example.com",
      GIT_COMMITTER_NAME: "Pebble Maintainer",
      GIT_COMMITTER_EMAIL: "maintainer@pebble.example.com",
    };
    const cwd = repo.dir;
    const git = async (args: string[], dir = cwd) =>
      (await run("git", args, { cwd: dir, env })).stdout.trim();
    const remote = join(scratch, "remote.git");
    await git(["init", "--quiet", "--bare", "--initial-branch=main", remote]);
    await git(["remote", "add", "origin", remote]);
    await git(["push", "--quiet", "origin", "main"]);

    const dir = join(cwd, "releases", VERSION);
    await writeBundle(dir, pebbleBundle(), FILES);
    // The team's reviews stay on this computer unless the config shares them.
    await writeFile(join(dir, "reviews.json"), '{ "schemaVersion": 1, "pieces": {} }\n');
    const app = testApp({
      cwd,
      config: Config.parse({ app: { name: "Pebble" } }),
      plugins: [],
      assets: {},
      gitEnv: env,
    });
    const head = await git(["rev-parse", "HEAD"]);
    const status = await git(["status", "--porcelain"]);

    const response = await app.request(`/api/bundles/${VERSION}/push`, { method: "POST" });
    expect(response.status).toBe(200);
    const pushed = (await response.json()) as {
      commit: string;
      created: boolean;
      warnings: string[];
    };
    expect(pushed.created).toBe(true);
    expect(pushed.warnings).toEqual([]);
    const ref = `refs/heads/justshipped/${VERSION}`;
    expect(await git(["ls-remote", "origin", ref])).toBe(`${pushed.commit}\t${ref}`);
    expect(await git(["show", `${pushed.commit}:releases/${VERSION}/changelog.md`], remote)).toBe(
      CHANGELOG.trim(),
    );
    expect(await git(["log", "-1", "--format=%s", pushed.commit], remote)).toBe(
      "chore: refine Pebble 1.1.0 in the studio",
    );

    // The working tree, HEAD and the default branch are as they were.
    expect(await git(["rev-parse", "HEAD"])).toBe(head);
    expect(await git(["status", "--porcelain"])).toBe(status);
    expect(await git(["rev-parse", "refs/heads/main"], remote)).toBe(head);

    // An edit made in the studio goes out as the next commit on the same branch.
    await app.request(`/api/bundles/${VERSION}/files/email.md`, {
      method: "PUT",
      body: "## Pebble\n",
    });
    const again = (await (
      await app.request(`/api/bundles/${VERSION}/push`, { method: "POST" })
    ).json()) as { commit: string; created: boolean };
    expect(again.created).toBe(false);
    expect(await git(["rev-parse", `${again.commit}^`], remote)).toBe(pushed.commit);
    expect(await readFile(join(dir, "email.md"), "utf8")).toBe("## Pebble\n");

    // A picture too large for the branch is left off, and the answer says so in plain words.
    const big = new Uint8Array(MAX_BRANCH_BACKDROP_BYTES + 1).fill(7);
    big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await mkdir(join(dir, "images", "backdrops"), { recursive: true });
    await writeFile(join(dir, "images", "backdrops", "feature-card-x.png"), big);
    const third = (await (
      await app.request(`/api/bundles/${VERSION}/push`, { method: "POST" })
    ).json()) as { commit: string; warnings: string[] };
    expect(third.warnings).toEqual([
      "1 picture was too large to save on the release branch, so that image will be drawn without it.",
    ]);
    expect(third.warnings.join("")).not.toContain(scratch as string);
    expect(third.warnings.join("")).not.toContain(cwd);
    expect(await git(["ls-tree", "-r", "--name-only", third.commit], remote)).not.toContain(
      "backdrops",
    );
    expect(await git(["ls-tree", "-r", "--name-only", third.commit], remote)).not.toContain(
      "reviews.json",
    );

    // With `review.share_on_branch`, the next push puts them on the branch for the team.
    const sharing = testApp({
      cwd,
      config: Config.parse({ app: { name: "Pebble" }, review: { share_on_branch: true } }),
      plugins: [],
      assets: {},
      gitEnv: env,
    });
    const shared = (await (
      await sharing.request(`/api/bundles/${VERSION}/push`, { method: "POST" })
    ).json()) as { commit: string };
    expect(await git(["ls-tree", "-r", "--name-only", shared.commit], remote)).toContain(
      `releases/${VERSION}/reviews.json`,
    );
    expect(await git(["status", "--porcelain"])).toBe(status);
  });

  it("says in plain words that there is no origin, and keeps git's own text out of the answer", async () => {
    repo = await buildFixtureRepo("v-tags");
    scratch = await mkdtemp(join(tmpdir(), "justshipped-studio-push-"));
    const env = await isolatedGitEnv(join(scratch, "home"));
    const cwd = repo.dir;
    await writeBundle(join(cwd, "releases", VERSION), pebbleBundle(), FILES);
    const app = testApp({
      cwd,
      config: Config.parse({ app: { name: "Pebble" } }),
      plugins: [],
      assets: {},
      gitEnv: env,
    });
    const response = await app.request(`/api/bundles/${VERSION}/push`, { method: "POST" });
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      error:
        "This repository has no `origin` remote, so there is nowhere to push. Add a remote, then try again.",
    });
    expect(text).not.toMatch(/fatal|ls-remote/);
  });

  it("never answers with a credential held in the remote's address", async () => {
    repo = await buildFixtureRepo("v-tags");
    scratch = await mkdtemp(join(tmpdir(), "justshipped-studio-push-"));
    const env = await isolatedGitEnv(join(scratch, "home"));
    const cwd = repo.dir;
    // Nothing listens on port 9 of the loopback address, so no request leaves this computer.
    await run(
      "git",
      ["remote", "add", "origin", "http://river:pebble-remote-secret@127.0.0.1:9/pebble.git"],
      { cwd, env },
    );
    await writeBundle(join(cwd, "releases", VERSION), pebbleBundle(), FILES);
    const app = testApp({
      cwd,
      config: Config.parse({ app: { name: "Pebble" } }),
      plugins: [],
      assets: {},
      gitEnv: env,
    });
    const response = await app.request(`/api/bundles/${VERSION}/push`, { method: "POST" });
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(JSON.parse(text).error).toMatch(/^Git could not reach `origin`\./);
    expect(text).not.toMatch(/pebble-remote-secret|127\.0\.0\.1|fatal/);
  });

  it("answers 404 for a version with no bundle", async () => {
    const app = testApp({
      cwd: tmpdir(),
      config: Config.parse({ outputs: { bundle_dir: "justshipped-no-such-folder" } }),
      plugins: [],
      assets: {},
    });
    expect((await app.request("/api/bundles/1.0.0/push", { method: "POST" })).status).toBe(404);
  });
});
