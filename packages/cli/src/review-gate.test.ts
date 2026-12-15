// SPDX-License-Identifier: Apache-2.0
// `ship` under `review.require_approval`: what reaches a folder target of the Site feed for each
// value of `review.feed_approval`, with the approvals made on the bundle branch.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGitRunner, type GitRunner } from "@justshipped/core";
import { isolatedGitEnv } from "@justshipped/core/testing";
import { afterEach, describe, expect, it } from "vitest";
import { type RunEnv, run } from "./run";

const EVENTS = fileURLToPath(new URL("../../core/src/flow/fixtures/events/", import.meta.url));
const NOW = new Date("2026-05-04T12:00:00.000Z");
const REPO = "example/pebble";
const TOKEN = "pebble-test-token-value";
const BRANCH = "justshipped/1.2.0";
const TOOL_BRANCH = "release-please--branches--main--components--pebble";
const RELEASED = "c0ffee1234567890c0ffee1234567890c0ffee12";
const author = { name: "Pebble Maintainer", email: "maintainer@pebble.example.com" };

const config = (out: string, review: string) => `app:
  name: Pebble
  site: https://pebble.example.com
release:
  tool: release-please
sources:
  - plugin: git
  - plugin: github
outputs:
  feed: { json: true, rss: true }
targets:
  - plugin: folder
    path: ${JSON.stringify(out)}
review:
  require_approval: true
  share_on_branch: true
${review}`;

/** An in-memory GitHub: the release pull request's comments, the commit lookups and one release. */
function fakeGitHub() {
  const comments: { id: number; body: string; user: { login: string }; html_url: string }[] = [];
  const release = {
    id: 7001,
    html_url: "https://github.com/example/pebble/releases/tag/v1.2.0",
    upload_url: `https://uploads.github.com/repos/${REPO}/releases/7001/assets{?name,label}`,
    body: "" as string | null,
    assets: [],
  };
  const json = (value: unknown, status = 200) => Response.json(value, { status });
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${TOKEN}`) return json({}, 401);
    const path = url.pathname.replace(`/repos/${REPO}`, "");
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as { body: string }) : null;
    if (path === `/commits/${RELEASED}/pulls`) {
      return json([{ number: 41, merged_at: "2026-05-04T09:00:00Z" }]);
    }
    if (/^\/commits\/[0-9a-f]+\/pulls$/.test(path)) return json([]);
    if (path === "/issues/41/comments" && method === "GET") return json(comments);
    if (path === "/issues/41/comments" && method === "POST" && body) {
      const id = comments.length + 1;
      const comment = {
        id,
        body: body.body,
        user: { login: "github-actions[bot]" },
        html_url: `https://github.com/example/pebble/pull/41#issuecomment-${id}`,
      };
      comments.push(comment);
      return json(comment, 201);
    }
    const edited = /^\/issues\/comments\/(\d+)$/.exec(path);
    if (edited && method === "PATCH" && body) {
      const comment = comments.find((candidate) => candidate.id === Number(edited[1]));
      if (comment === undefined) return json({}, 404);
      comment.body = body.body;
      return json(comment);
    }
    if (path === "/releases/tags/v1.2.0") return json(release);
    if (path === "/releases/7001" && method === "PATCH" && body) {
      release.body = body.body;
      return json(release);
    }
    if (path === "/releases/7001/assets" && method === "GET") return json([]);
    if (url.hostname === "uploads.github.com" && method === "POST") {
      return json({ id: 500, name: url.searchParams.get("name") ?? "" }, 201);
    }
    return json({}, 404);
  }) as typeof globalThis.fetch;
}

interface World {
  root: string;
  work: string;
  out: string;
  gitEnv: NodeJS.ProcessEnv;
  cli: (args: string[]) => ReturnType<typeof run>;
}

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/**
 * The Pebble repository with a bare `origin`: v1.1.0 is out, a feature follows, the release
 * tool has pushed its branch for 1.2.0, and `preview` has put the bundle on its branch.
 */
async function world(review: string): Promise<World> {
  const root = await mkdtemp(join(tmpdir(), "justshipped-cli-review-gate-"));
  roots.push(root);
  const gitEnv = await isolatedGitEnv(join(root, "home"));
  const remoteDir = join(root, "remote.git");
  const work = join(root, "work");
  const out = join(root, "out");
  await mkdir(remoteDir);
  await mkdir(work);
  const remote = createGitRunner(remoteDir, gitEnv);
  const git: GitRunner = createGitRunner(work, gitEnv);
  await remote(["init", "--quiet", "--bare", "--template=", "--initial-branch=main"]);
  await git(["init", "--quiet", "--template=", "--initial-branch=main"]);
  await git(["config", "user.name", author.name]);
  await git(["config", "user.email", author.email]);
  await git(["config", "commit.gpgsign", "false"]);
  await git(["config", "tag.gpgsign", "false"]);
  await git(["remote", "add", "origin", remoteDir]);
  const commit = async (subject: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) await writeFile(join(work, path), text);
    await git(["add", "--all"]);
    await git(["commit", "--quiet", "-m", subject]);
    return (await git(["rev-parse", "HEAD"])).trim();
  };
  await commit("feat: add habit streaks", {
    "justshipped.config.yaml": config(out, review),
    ".gitignore": "releases/\n",
    "habits.ts": "streaks\n",
  });
  await git(["tag", "v1.1.0"]);
  await commit("feat: add streak reminders (#12)", { "habits.ts": "reminders\n" });
  await git(["switch", "--quiet", "--create", TOOL_BRANCH]);
  const head = await commit("chore: release 1.2.0", { "CHANGELOG.md": "# Changelog\n" });
  await git(["push", "--quiet", "origin", "main", TOOL_BRANCH, "v1.1.0"]);

  const payload = JSON.parse(
    await readFile(join(EVENTS, "pull_request.release-please.json"), "utf8"),
  );
  payload.pull_request.head.sha = head;
  payload.pull_request.merge_commit_sha = head;
  const previewEvent = join(root, "pull_request.json");
  await writeFile(previewEvent, JSON.stringify(payload));

  const values: Record<string, string> = {
    GITHUB_TOKEN: TOKEN,
    GITHUB_REPOSITORY: REPO,
    GITHUB_SHA: RELEASED,
  };
  const env: RunEnv = {
    cwd: work,
    now: () => NOW,
    fetch: fakeGitHub(),
    getEnv: (name) => values[name],
    git,
  };
  const cli = (args: string[]) => run(args, env);
  const previewed = await cli([
    "preview",
    "--event",
    previewEvent,
    "--event-name",
    "pull_request",
    "--no-ai",
  ]);
  expect(previewed.code).toBe(0);
  // A workflow run that ships starts from a checkout with no bundle folder in it.
  await rm(join(work, "releases"), { recursive: true, force: true });
  return { root, work, out, gitEnv, cli };
}

/** A person works on the bundle branch from their own clone, and pushes what they did. */
async function onBranch(w: World, work: (bundle: string) => Promise<void>): Promise<void> {
  const clone = join(w.root, `clone-${roots.length}-${Math.random().toString(36).slice(2)}`);
  await createGitRunner(
    w.root,
    w.gitEnv,
  )(["clone", "--quiet", "--branch", BRANCH, join(w.root, "remote.git"), clone]);
  const git = createGitRunner(clone, w.gitEnv);
  await work(join(clone, "releases", "1.2.0"));
  await git(["add", "--all"]);
  await git([
    "-c",
    `user.name=${author.name}`,
    "-c",
    `user.email=${author.email}`,
    "commit",
    "--quiet",
    "-m",
    "docs: review the kit",
  ]);
  await git(["push", "--quiet", "origin", BRANCH]);
}

/** Runs `justshipped review` on the bundle in a clone of its branch, as a reviewer would. */
const review = (w: World, args: string[]) =>
  onBranch(w, async (bundle) => {
    const result = await w.cli(["review", ...args, "--by", "Ana", "--bundle", bundle]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
  });

const ship = (w: World) =>
  w.cli([
    "ship",
    "--event",
    join(EVENTS, "release.published.json"),
    "--event-name",
    "release",
    "--no-ai",
  ]);

/** The feed's files in what the folder target was handed. */
function feedSent(w: World): string[] {
  return ["feed.xml", "whats-new.json"].filter((file) => existsSync(join(w.out, file)));
}

describe("ship under review.require_approval", () => {
  it("sends the feed with an approved changelog by default, which it could never do before", async () => {
    const w = await world("");
    await review(w, ["approve", "changelog"]);
    const shipped = await ship(w);
    expect(shipped.code).toBe(0);
    expect(shipped.stdout).toContain(`Took the bundle from ${BRANCH}`);
    expect(shipped.stdout).not.toContain("Site feed");
    expect(feedSent(w)).toEqual(["feed.xml", "whats-new.json"]);
    expect(existsSync(join(w.out, "changelog.md"))).toBe(true);
  });

  it("holds the whole kit back when the CLI requested changes on the changelog", async () => {
    const w = await world("");
    await review(w, ["approve", "changelog"]);
    await review(w, ["request-changes", "changelog", "--comment", "Say streak, not chain."]);
    const shipped = await ship(w);
    expect(shipped.code).toBe(0);
    expect(shipped.stdout).toContain("– folder: skipped. Not approved yet: Changelog.");
    expect(feedSent(w)).toEqual([]);
    // The comment is the team's: it reaches no target.
    expect(existsSync(w.out)).toBe(false);
  });

  it("holds the feed back when its file changed after the changelog was approved", async () => {
    const w = await world("");
    await review(w, ["approve", "changelog"]);
    await onBranch(w, (bundle) => writeFile(join(bundle, "whats-new.json"), '{"releases":[]}\n'));
    const shipped = await ship(w);
    expect(shipped.stdout).toContain("1 held back, not approved yet");
    expect(shipped.stdout).toContain(
      "[ ] Approve the changelog again (the Site feed follows its approval), then run publish again",
    );
    expect(feedSent(w)).toEqual([]);
    expect(existsSync(join(w.out, "changelog.md"))).toBe(true);
  });

  it("with feed_approval: own, holds the feed back until the feed itself is approved", async () => {
    const w = await world("  feed_approval: own\n");
    await review(w, ["approve", "changelog"]);
    const waiting = await ship(w);
    expect(waiting.stdout).toContain("[ ] Approve the Site feed, then run publish again");
    expect(feedSent(w)).toEqual([]);

    const other = await world("  feed_approval: own\n");
    await review(other, ["approve", "changelog", "feed"]);
    const shipped = await ship(other);
    expect(shipped.stdout).not.toContain("Site feed");
    expect(feedSent(other)).toEqual(["feed.xml", "whats-new.json"]);
  });

  it("with feed_approval: none, never holds the feed back", async () => {
    const w = await world("  feed_approval: none\n");
    await review(w, ["approve", "changelog"]);
    const shipped = await ship(w);
    expect(shipped.stdout).not.toContain("Site feed");
    expect(feedSent(w)).toEqual(["feed.xml", "whats-new.json"]);
  });
});
