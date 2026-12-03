// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { writeBundle } from "@justshipped/core";
import { buildFixtureRepo, type FixtureRepo, isolatedGitEnv } from "@justshipped/core/testing";
import { Config } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { createStudioApp } from "./app";
import { CHANGELOG, FILES, pebbleBundle, VERSION } from "./test-helpers";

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
    const app = createStudioApp({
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
    const pushed = (await response.json()) as { commit: string; created: boolean };
    expect(pushed.created).toBe(true);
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
  });

  it("answers 404 for a version with no bundle", async () => {
    const app = createStudioApp({
      cwd: tmpdir(),
      config: Config.parse({ outputs: { bundle_dir: "justshipped-no-such-folder" } }),
      plugins: [],
      assets: {},
    });
    expect((await app.request("/api/bundles/1.0.0/push", { method: "POST" })).status).toBe(404);
  });
});
