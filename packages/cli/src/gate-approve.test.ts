// SPDX-License-Identifier: Apache-2.0
// The readiness gate on `ship`, `publish` and `check --from-branch`, the readiness commit
// status `preview` posts, and approvals made on the release pull request (a review or a
// comment), each against a Pebble repository with a bare `origin` and an in-memory GitHub.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGitRunner, type GitRunner, NO_WRITE_ACCESS_REPLY } from "@justshipped/core";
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
const LONG_POST = `${"Streak reminders now arrive when you need them. ".repeat(12)}\n`;

/** Set in `extra` to have a warning finding: the release changes a docs path with no docs change. */
const DOCS_WARNING = "DOCS_WARNING";
/** Set in `extra` to write the Site feed, which follows the changelog's approval. */
const FEED = "WITH_FEED";

const config = (out: string, extra: string) => `app:
  name: Pebble
  site: https://pebble.example.com
release:
  tool: release-please
${extra.includes(DOCS_WARNING) ? "  docs_paths: [habits.ts]\n" : ""}sources:
  - plugin: git
outputs:
  social: { channels: [bluesky] }
${extra.includes(FEED) ? "  feed: { json: true }\n" : ""}targets:
  - plugin: folder
    path: ${JSON.stringify(out)}
${extra.replace(DOCS_WARNING, "").replace(FEED, "")}`;

/** A recorded event payload, edited in place by a test. */
// biome-ignore lint/suspicious/noExplicitAny: a recorded payload is read and edited as loose JSON
type Payload = Record<string, any>;

interface Request {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
}

/** An in-memory GitHub: the release pull request, its comments, permissions and statuses. */
function fakeGitHub(pull: () => unknown, permissions: Record<string, string>) {
  const requests: Request[] = [];
  const comments: {
    id: number;
    body: string;
    user: { login: string };
    html_url: string;
    /** Set by the forge on every write: when the comment last changed. */
    updated_at: string;
  }[] = [];
  const release = {
    id: 7001,
    html_url: "https://github.com/example/pebble/releases/tag/v1.2.0",
    upload_url: `https://uploads.github.com/repos/${REPO}/releases/7001/assets{?name,label}`,
    body: "" as string | null,
    assets: [],
  };
  const state = { statusCode: 201, permissionCode: 200 };
  const json = (value: unknown, status = 200) => Response.json(value, { status });
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${TOKEN}`) return json({}, 401);
    const path = url.pathname.replace(`/repos/${REPO}`, "");
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    requests.push({ method, path, body });
    if (path === `/commits/${RELEASED}/pulls`) {
      return json([{ number: 41, merged_at: "2026-05-04T09:00:00Z" }]);
    }
    if (/^\/commits\/[0-9a-f]+\/pulls$/.test(path)) return json([]);
    if (path === "/pulls/41" && method === "GET") return json(pull());
    const permission = /^\/collaborators\/([^/]+)\/permission$/.exec(path);
    if (permission && method === "GET") {
      if (state.permissionCode !== 200) return json({}, state.permissionCode);
      const login = decodeURIComponent(permission[1] ?? "");
      const level = permissions[login];
      if (level === undefined) return json({ message: "Not Found" }, 404);
      return json({ permission: level, role_name: level, user: { login } });
    }
    if (/^\/statuses\/[0-9a-f]{40}$/.test(path) && method === "POST") {
      return json({ id: 1 }, state.statusCode);
    }
    if (path === "/issues/41/comments" && method === "GET") return json(comments);
    if (path === "/issues/41/comments" && method === "POST" && body) {
      const id = comments.length + 1;
      const comment = {
        id,
        body: String(body.body),
        user: { login: "github-actions[bot]" },
        html_url: `https://github.com/example/pebble/pull/41#issuecomment-${id}`,
        updated_at: new Date().toISOString(),
      };
      comments.push(comment);
      return json(comment, 201);
    }
    const edited = /^\/issues\/comments\/(\d+)$/.exec(path);
    if (edited && method === "PATCH" && body) {
      const comment = comments.find((candidate) => candidate.id === Number(edited[1]));
      if (comment === undefined) return json({}, 404);
      comment.body = String(body.body);
      comment.updated_at = new Date().toISOString();
      return json(comment);
    }
    if (path === "/releases/tags/v1.2.0") return json(release);
    if (path === "/releases/7001" && method === "PATCH" && body) {
      release.body = String(body.body);
      return json(release);
    }
    if (path === "/releases/7001/assets" && method === "GET") return json([]);
    if (url.hostname === "uploads.github.com" && method === "POST") {
      return json({ id: 500, name: url.searchParams.get("name") ?? "" }, 201);
    }
    return json({}, 404);
  }) as typeof globalThis.fetch;
  return {
    fetch,
    requests,
    comments,
    release,
    state,
    sent: (method: string, path: RegExp) =>
      requests.filter((request) => request.method === method && path.test(request.path)),
    /** The preview comment, as the run's bot posted it. */
    previewComment: () => comments.find((comment) => comment.body.startsWith("<!-- justshipped")),
    /** Replies the approval runs posted: every comment but the preview comment. */
    replies: () => comments.filter((comment) => !comment.body.startsWith("<!-- justshipped")),
  };
}

interface World {
  root: string;
  work: string;
  out: string;
  head: string;
  gitEnv: NodeJS.ProcessEnv;
  remote: GitRunner;
  github: ReturnType<typeof fakeGitHub>;
  values: Record<string, string>;
  cli: (args: string[]) => ReturnType<typeof run>;
}

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/**
 * The Pebble repository with a bare `origin`: v1.1.0 is out, a feature follows, and the release
 * tool has pushed its branch for 1.2.0. With `previewed`, `preview` has put the bundle on its
 * branch, and the workflow that runs next starts from a checkout with no bundle folder.
 */
async function world(extra = "", options: { previewed?: boolean } = {}): Promise<World> {
  const root = await mkdtemp(join(tmpdir(), "justshipped-cli-gate-"));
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
    "justshipped.config.yaml": config(out, extra),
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
  await writeFile(join(root, "pull_request.json"), JSON.stringify(payload));

  const github = fakeGitHub(() => payload.pull_request, {
    river: "write",
    "pebble-admin": "admin",
    mallory: "read",
  });
  const values: Record<string, string> = {
    GITHUB_TOKEN: TOKEN,
    GITHUB_REPOSITORY: REPO,
    GITHUB_SHA: RELEASED,
  };
  const env: RunEnv = {
    cwd: work,
    now: () => NOW,
    fetch: github.fetch,
    getEnv: (name) => values[name],
    git,
  };
  const w: World = {
    root,
    work,
    out,
    head,
    gitEnv,
    remote,
    github,
    values,
    cli: (args) => run(args, env),
  };
  if (options.previewed !== false) {
    const previewed = await preview(w);
    expect(previewed.stderr).toBe("");
    expect(previewed.code).toBe(0);
    await rm(join(work, "releases"), { recursive: true, force: true });
  }
  return w;
}

const preview = (w: World, extra: string[] = []) =>
  w.cli([
    "preview",
    "--event",
    join(w.root, "pull_request.json"),
    "--event-name",
    "pull_request",
    "--no-ai",
    ...extra,
  ]);

const ship = (w: World, extra: string[] = []) =>
  w.cli([
    "ship",
    "--event",
    join(EVENTS, "release.published.json"),
    "--event-name",
    "release",
    "--no-ai",
    ...extra,
  ]);

/**
 * Runs `preview` for a recorded review or comment event. Its time is set after the bundle
 * branch's last commit unless `at` says otherwise, as a person reads before they approve.
 */
async function onPullRequest(
  w: World,
  name: "pull_request_review" | "issue_comment",
  fixture: string,
  edit: (payload: Payload) => void = () => {},
) {
  const payload = JSON.parse(await readFile(join(EVENTS, fixture), "utf8"));
  const later = new Date(Date.now() + 60_000).toISOString();
  if (payload.review) {
    payload.review.submitted_at = later;
    payload.pull_request.head.sha = w.head;
    payload.pull_request.merge_commit_sha = w.head;
  }
  if (payload.comment) payload.comment.created_at = later;
  edit(payload);
  const file = join(w.root, `${fixture}.${Math.random().toString(36).slice(2)}.json`);
  await writeFile(file, JSON.stringify(payload));
  await rm(join(w.work, "releases"), { recursive: true, force: true });
  return w.cli(["preview", "--event", file, "--event-name", name, "--json"]);
}

/** A person works on the bundle branch from their own clone, and pushes what they did. */
async function onBranch(w: World, work: (bundle: string) => Promise<void>): Promise<void> {
  const clone = join(w.root, `clone-${Math.random().toString(36).slice(2)}`);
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
    "docs: edit the kit",
  ]);
  await git(["push", "--quiet", "origin", BRANCH]);
}

/** Makes the Bluesky post longer than its limit: an error finding. */
const overLimit = (w: World) =>
  onBranch(w, (bundle) => writeFile(join(bundle, "social", "bluesky.md"), LONG_POST));

const branchTip = async (w: World) =>
  (await w.remote(["rev-parse", `refs/heads/${BRANCH}`])).trim();
const branchReviews = async (w: World) =>
  JSON.parse(await w.remote(["show", `refs/heads/${BRANCH}:releases/1.2.0/reviews.json`])) as {
    pieces: Record<string, { state: string; by?: string; hash?: string }>;
  };
const hasBranchReviews = (w: World) =>
  w.remote(["cat-file", "-e", `refs/heads/${BRANCH}:releases/1.2.0/reviews.json`]).then(
    () => true,
    () => false,
  );

/** What a blocked run must not have done: no target sent, nothing pushed or deleted. */
async function expectNothingSent(w: World, tip: string) {
  expect(existsSync(w.out)).toBe(false);
  expect(w.github.sent("PATCH", /^\/releases\//)).toHaveLength(0);
  expect(w.github.sent("POST", /^\/releases\//)).toHaveLength(0);
  expect(await branchTip(w)).toBe(tip);
}

describe("ship --check and publish.check", () => {
  it("ships as before when the check is off, the default", async () => {
    const w = await world();
    await overLimit(w);
    const shipped = await ship(w);
    expect(shipped.code).toBe(0);
    expect(existsSync(join(w.out, "changelog.md"))).toBe(true);
  });

  it("with --check errors, a bundle with an error sends nothing, deletes nothing and exits 7", async () => {
    const w = await world();
    await overLimit(w);
    const tip = await branchTip(w);
    const blocked = await ship(w, ["--check", "errors"]);
    expect(blocked.code).toBe(7);
    expect(blocked.stdout).toContain("Not ready: the readiness check (--check errors)");
    expect(blocked.stdout).toContain("✗ social-over-limit:");
    expect(blocked.stdout).toContain("Nothing was sent, pushed or deleted.");
    expect(blocked.stderr).toContain("justshipped ship: Not ready");
    await expectNothingSent(w, tip);

    const json = await ship(w, ["--check", "errors", "--json"]);
    expect(json.code).toBe(7);
    const body = JSON.parse(json.stdout);
    expect(body).toMatchObject({ ran: true, blocked: true, check: "errors" });
    expect(body.findings.map((finding: { id: string }) => finding.id)).toEqual([
      "social-over-limit",
    ]);
    await expectNothingSent(w, tip);
  });

  it("blocks a rehearsal the same way", async () => {
    const w = await world();
    await overLimit(w);
    const planned = await ship(w, ["--plan", "--check", "errors"]);
    expect(planned.code).toBe(7);
    expect(planned.stdout).toContain("social-over-limit");
  });

  it("reads publish.check from the config, and --check off overrides it", async () => {
    const w = await world("publish:\n  check: errors\n");
    await overLimit(w);
    const tip = await branchTip(w);
    expect((await ship(w)).code).toBe(7);
    await expectNothingSent(w, tip);
    const shipped = await ship(w, ["--check", "off"]);
    expect(shipped.code).toBe(0);
    expect(existsSync(join(w.out, "changelog.md"))).toBe(true);
  });

  it("at errors, ships with warnings only; at warnings, a warning blocks", async () => {
    const warned = await world(DOCS_WARNING);
    const checked = await warned.cli(["check", "--from-branch", "1.2.0", "--json"]);
    const findings = JSON.parse(checked.stdout).findings as { id: string; severity: string }[];
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.every((finding) => finding.severity === "warning")).toBe(true);

    const tip = await branchTip(warned);
    const blocked = await ship(warned, ["--check", "warnings"]);
    expect(blocked.code).toBe(7);
    expect(blocked.stdout).toContain(`! ${findings[0]?.id}:`);
    await expectNothingSent(warned, tip);

    const shipped = await ship(warned, ["--check", "errors"]);
    expect(shipped.code).toBe(0);
    expect(existsSync(join(warned.out, "changelog.md"))).toBe(true);
  });

  it("refuses a --check value it does not know", async () => {
    const w = await world("", { previewed: false });
    const result = await ship(w, ["--check", "strict"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("--check must be one of off, errors, warnings");
  });

  it("publish --check stops before any target runs", async () => {
    const w = await world();
    await overLimit(w);
    expect((await w.cli(["pull", "1.2.0"])).code).toBe(0);
    const blocked = await w.cli(["publish", "releases/1.2.0", "--check", "errors"]);
    expect(blocked.code).toBe(7);
    expect(blocked.stdout).toContain("social-over-limit");
    expect(existsSync(w.out)).toBe(false);
    const sent = await w.cli(["publish", "releases/1.2.0"]);
    expect(sent.code).toBe(0);
    expect(existsSync(join(w.out, "changelog.md"))).toBe(true);
  });

  it("publish --check reads only the destinations --to names", async () => {
    const w = await world("  - plugin: webhook\n    id: hook\n    url_env: PEBBLE_HOOK_URL\n");
    expect((await w.cli(["pull", "1.2.0"])).code).toBe(0);
    const all = await w.cli(["publish", "releases/1.2.0", "--check", "errors"]);
    expect(all.code).toBe(7);
    expect(all.stdout).toContain("destination-credentials");
    expect(existsSync(w.out)).toBe(false);
    const one = await w.cli(["publish", "releases/1.2.0", "--check", "errors", "--to", "folder"]);
    expect(one.code).toBe(0);
    expect(existsSync(join(w.out, "changelog.md"))).toBe(true);
  });
});

describe("check --from-branch", () => {
  it("checks the bundle on the branch and leaves the local folder alone", async () => {
    const w = await world();
    await overLimit(w);
    const checked = await w.cli(["check", "--from-branch", "1.2.0", "--strict"]);
    expect(checked.code).toBe(7);
    expect(checked.stdout).toContain(`${BRANCH}: 1 error`);
    expect(checked.stdout).toContain("social-over-limit");
    expect(existsSync(join(w.work, "releases"))).toBe(false);

    const json = JSON.parse((await w.cli(["check", "--from-branch", "v1.2.0", "--json"])).stdout);
    expect(json).toMatchObject({ bundle: BRANCH, branch: BRANCH, ready: false });
    expect(json.commit).toBe(await branchTip(w));
  });

  it("says so when there is no such branch, and refuses a bundle beside the flag", async () => {
    const w = await world();
    const missing = await w.cli(["check", "--from-branch", "9.9.9"]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("justshipped/9.9.9 is not on origin");
    const both = await w.cli(["check", "releases/1.2.0", "--from-branch", "1.2.0"]);
    expect(both.code).toBe(1);
    expect(both.stderr).toContain("not both");
    const bad = await w.cli(["check", "--from-branch", "../main"]);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toContain("is not a release version");
  });
});

describe("preview's readiness status (review.status)", () => {
  it("posts no status when it is off, the default", async () => {
    const w = await world();
    expect(w.github.sent("POST", /^\/statuses\//)).toHaveLength(0);
  });

  it("posts success on the head commit when nothing blocks, and failure on an error", async () => {
    const w = await world("review:\n  status: { enabled: true }\n");
    const [first] = w.github.sent("POST", /^\/statuses\//);
    expect(first?.path).toBe(`/statuses/${w.head}`);
    expect(first?.body).toMatchObject({ state: "success", context: "justshipped/ready" });
    expect(String(first?.body?.target_url)).toContain("https://github.com/example/pebble/pull/41");

    await overLimit(w);
    const again = await preview(w);
    expect(again.code).toBe(0);
    expect(again.stdout).toContain("Set the justshipped/ready status: failure");
    const last = w.github.sent("POST", /^\/statuses\//).at(-1);
    expect(last?.body).toMatchObject({ state: "failure" });
    expect(String(last?.body?.description)).toMatch(/^Not ready: 1 error/);
    const comment = w.github.comments.find((c) => c.body.startsWith("<!-- justshipped:preview"));
    expect(comment?.body).toContain("Blocked: the `justshipped/ready` status fails");
  });

  it("fails on a warning with fail_on: warnings, under its own context", async () => {
    const w = await world(
      `${DOCS_WARNING}review:\n  status: { enabled: true, fail_on: warnings, context: pebble/release-text }\n`,
    );
    const [status] = w.github.sent("POST", /^\/statuses\//);
    expect(status?.body).toMatchObject({ state: "failure", context: "pebble/release-text" });
  });

  it("warns and still succeeds when the status cannot be posted", async () => {
    const w = await world("review:\n  status: { enabled: true }\n", { previewed: false });
    w.github.state.statusCode = 403;
    const result = await preview(w);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("The justshipped/ready status was not posted");
    expect(result.stderr).toContain("statuses: write");
    expect(result.stderr).not.toContain(TOKEN);
  });

  it("posts nothing in a rehearsal and says what it would set", async () => {
    const w = await world("review:\n  status: { enabled: true }\n", { previewed: false });
    const result = await preview(w, ["--local"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Would set the justshipped/ready status: success");
    expect(w.github.requests).toHaveLength(0);
  });
});

const SHARED = "review:\n  share_on_branch: true\n";

describe("approving on the pull request", () => {
  it("does nothing for a review or a comment while both are off, the default", async () => {
    const w = await world(SHARED);
    const before = w.github.requests.length;
    const tip = await branchTip(w);
    for (const [name, fixture] of [
      ["pull_request_review", "pull_request_review.approved.json"],
      ["issue_comment", "issue_comment.approve.json"],
    ] as const) {
      const result = await onPullRequest(w, name, fixture);
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ ran: false });
    }
    expect(w.github.requests).toHaveLength(before);
    expect(await branchTip(w)).toBe(tip);
  });

  it("refuses the setting without review.share_on_branch", async () => {
    const w = await world("review:\n  pull_request: { comment: true }\n", { previewed: false });
    const result = await onPullRequest(w, "issue_comment", "issue_comment.approve.json");
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("review.pull_request needs review.share_on_branch: true");
  });

  it("with review: all, an approving review from a writer approves every piece", async () => {
    const w = await world(`${SHARED}  pull_request: { review: all }\n`);
    const result = await onPullRequest(
      w,
      "pull_request_review",
      "pull_request_review.approved.json",
    );
    expect(result.code).toBe(0);
    const body = JSON.parse(result.stdout);
    expect(body).toMatchObject({ ran: true, mode: "approve", by: "river", pullRequest: 41 });
    expect([...body.approved].sort()).toEqual(["changelog", "social-bluesky"]);
    const reviews = await branchReviews(w);
    expect(reviews.pieces.changelog).toMatchObject({ state: "approved", by: "river" });
    expect(reviews.pieces["social-bluesky"]).toMatchObject({ state: "approved", by: "river" });
    expect(w.github.replies()[0]?.body).toContain("Approved for `river`:");
    // The permission came from the forge, read with the run's token.
    expect(w.github.sent("GET", /^\/collaborators\/river\/permission$/)).toHaveLength(1);
  });

  it("with review: all, a review that names pieces approves only those", async () => {
    const w = await world(`${SHARED}  pull_request: { review: all }\n`);
    const result = await onPullRequest(
      w,
      "pull_request_review",
      "pull_request_review.approved.json",
      (p) => {
        p.review.body = "/justshipped approve changelog";
      },
    );
    expect(JSON.parse(result.stdout).approved).toEqual(["changelog"]);
  });

  it("with review: named, approves the pieces the review names and nothing without names", async () => {
    const w = await world(`${SHARED}  pull_request: { review: named }\n`);
    const named = await onPullRequest(
      w,
      "pull_request_review",
      "pull_request_review.approved-named.json",
    );
    expect(JSON.parse(named.stdout).approved).toEqual(["changelog", "social-bluesky"]);

    const other = await world(`${SHARED}  pull_request: { review: named }\n`);
    const unnamed = await onPullRequest(
      other,
      "pull_request_review",
      "pull_request_review.approved.json",
    );
    expect(JSON.parse(unnamed.stdout)).toMatchObject({ approved: [], refused: "no-names" });
    expect(await hasBranchReviews(other)).toBe(false);
  });

  it("ignores a review that does not approve", async () => {
    const w = await world(`${SHARED}  pull_request: { review: all }\n`);
    const result = await onPullRequest(
      w,
      "pull_request_review",
      "pull_request_review.commented.json",
    );
    expect(JSON.parse(result.stdout)).toMatchObject({ ran: false });
    expect(await hasBranchReviews(w)).toBe(false);
  });

  it("approves the pieces a comment names, for a writer", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true }\n`);
    const result = await onPullRequest(w, "issue_comment", "issue_comment.approve.json");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ approved: ["changelog"], by: "river" });
    expect(w.github.sent("GET", /^\/pulls\/41$/)).toHaveLength(1);
    const reviews = await branchReviews(w);
    expect(reviews.pieces.changelog?.state).toBe("approved");
    expect(reviews.pieces["social-bluesky"]).toBeUndefined();
  });

  it("refuses someone without write access, whatever the payload claims, and says why", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true, review: all }\n`);
    const tip = await branchTip(w);
    // The payload says OWNER; the forge says read.
    const result = await onPullRequest(w, "issue_comment", "issue_comment.approve-no-access.json");
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ approved: [], refused: "permission" });
    const reply = w.github.replies()[0]?.body ?? "";
    expect(reply).toBe(NO_WRITE_ACCESS_REPLY);
    expect(reply).not.toMatch(/review\.|share_on_branch|pull_request|changelog/);
    expect(await branchTip(w)).toBe(tip);
    expect(await hasBranchReviews(w)).toBe(false);

    // A review from someone the forge does not know at all is refused the same way.
    const review = await onPullRequest(
      w,
      "pull_request_review",
      "pull_request_review.approved.json",
      (p) => {
        p.review.user.login = "stranger";
        p.review.author_association = "OWNER";
      },
    );
    expect(JSON.parse(review.stdout)).toMatchObject({ refused: "permission" });
    expect(await hasBranchReviews(w)).toBe(false);
  });

  it("approves nothing and exits 1 when the permission cannot be read", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true }\n`);
    w.github.state.permissionCode = 500;
    const result = await onPullRequest(w, "issue_comment", "issue_comment.approve.json");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("so nothing was approved");
    expect(result.stderr).not.toContain(TOKEN);
    expect(await hasBranchReviews(w)).toBe(false);
  });

  it("approves nothing when a comment names a piece the bundle does not have", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true }\n`);
    const result = await onPullRequest(w, "issue_comment", "issue_comment.unknown-piece.json");
    expect(JSON.parse(result.stdout)).toMatchObject({ approved: [], refused: "unknown-piece" });
    const reply = w.github.replies()[0]?.body ?? "";
    expect(reply).toContain("this release has no piece `newsletter-of-doom`");
    expect(reply).toContain("`changelog`");
    expect(await hasBranchReviews(w)).toBe(false);
  });

  it("reads nothing but the fixed grammar from a comment", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true }\n`);
    const result = await onPullRequest(w, "issue_comment", "issue_comment.injection.json");
    expect(JSON.parse(result.stdout)).toMatchObject({ approved: [], refused: "malformed" });
    const reply = w.github.replies()[0]?.body ?? "";
    expect(reply).not.toContain("rm -rf");
    expect(reply).not.toContain("curl");
    expect(await hasBranchReviews(w)).toBe(false);
  });

  it("does nothing for a plain comment, an issue's comment or the bot's own", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true }\n`);
    const before = w.github.requests.length;
    for (const [fixture, edit] of [
      ["issue_comment.plain.json", () => {}],
      ["issue_comment.issue.json", () => {}],
      [
        "issue_comment.approve.json",
        (p: Payload) => {
          p.comment.user.login = "github-actions[bot]";
        },
      ],
    ] as const) {
      const result = await onPullRequest(w, "issue_comment", fixture, edit);
      expect(JSON.parse(result.stdout)).toMatchObject({ ran: false });
    }
    expect(w.github.requests).toHaveLength(before);
  });

  it("refuses an approval written before the preview comment showed the text", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true }\n`);
    const result = await onPullRequest(w, "issue_comment", "issue_comment.approve.json", (p) => {
      p.comment.created_at = "2026-01-01T00:00:00Z";
    });
    expect(JSON.parse(result.stdout)).toMatchObject({ approved: [], refused: "changed-since" });
    expect(await hasBranchReviews(w)).toBe(false);
  });

  it("announces the revision it shows, and the ready command, in the preview comment", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true }\n`);
    const tip = await branchTip(w);
    const body = w.github.previewComment()?.body ?? "";
    expect(
      body.startsWith(`<!-- justshipped:preview -->\n\n<!-- justshipped:bundle ${tip} -->\n`),
    ).toBe(true);
    expect(body).toContain(
      `\`/justshipped approve social-bluesky changelog rev=${tip.slice(0, 7)}\``,
    );
  });

  it("approves when the preview comment showed the tip before the approval", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true }\n`);
    const result = await onPullRequest(w, "issue_comment", "issue_comment.approve.json");
    expect(JSON.parse(result.stdout)).toMatchObject({ approved: ["changelog"] });
    // The approval's own push changes only the review record: a second approval still counts.
    const second = await onPullRequest(w, "issue_comment", "issue_comment.approve.json", (p) => {
      p.comment.body = "/justshipped approve social-bluesky";
    });
    expect(JSON.parse(second.stdout)).toMatchObject({ approved: ["social-bluesky"] });
  });

  it("refuses text pushed after the comment, whatever its commit date says", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true }\n`);
    // Committed before the approval is written, pushed after the reviewer read the comment.
    await overLimit(w);
    const tip = await branchTip(w);
    const result = await onPullRequest(w, "issue_comment", "issue_comment.approve.json");
    expect(JSON.parse(result.stdout)).toMatchObject({ approved: [], refused: "changed-since" });
    expect(await hasBranchReviews(w)).toBe(false);
    const reply = w.github.replies()[0]?.body ?? "";
    expect(reply).toContain(`/justshipped approve changelog rev=${tip.slice(0, 7)}`);
    expect(reply).toContain("run the preview again");
  });

  it("approves a named revision that is the tip, even when the comment shows an older one", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true }\n`);
    await overLimit(w);
    const tip = await branchTip(w);
    const result = await onPullRequest(w, "issue_comment", "issue_comment.approve.json", (p) => {
      p.comment.body = `/justshipped approve changelog rev=${tip.slice(0, 7)}`;
    });
    expect(JSON.parse(result.stdout)).toMatchObject({ approved: ["changelog"] });
    expect((await branchReviews(w)).pieces.changelog?.state).toBe("approved");
  });

  it("refuses a named revision that is not the text on the branch", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true }\n`);
    const shown = await branchTip(w);
    await overLimit(w);
    for (const revision of [shown.slice(0, 7), "0000000"]) {
      const result = await onPullRequest(w, "issue_comment", "issue_comment.approve.json", (p) => {
        p.comment.body = `/justshipped approve changelog rev=${revision}`;
      });
      expect(JSON.parse(result.stdout)).toMatchObject({ approved: [], refused: "changed-since" });
    }
    expect(w.github.replies()[1]?.body).toContain("is not the text at `rev=0000000`");
    expect(await hasBranchReviews(w)).toBe(false);
  });

  it("ignores a preview comment the run's bot did not write", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true }\n`);
    await overLimit(w);
    const tip = await branchTip(w);
    // Someone posts a copy of the preview comment that announces the new tip, ahead of the bot's.
    w.github.comments.unshift({
      id: 99,
      body: `<!-- justshipped:preview -->\n\n<!-- justshipped:bundle ${tip} -->\n\nLooks fine.`,
      user: { login: "mallory" },
      html_url: "https://github.com/example/pebble/pull/41#issuecomment-99",
      updated_at: "2026-01-01T00:00:00Z",
    });
    const result = await onPullRequest(w, "issue_comment", "issue_comment.approve.json");
    expect(JSON.parse(result.stdout)).toMatchObject({ approved: [], refused: "changed-since" });
    expect(await hasBranchReviews(w)).toBe(false);
  });

  it("refuses an approval written when the comment changed, or before", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true }\n`);
    const at = new Date(Date.now() + 60_000).toISOString();
    const comment = w.github.previewComment();
    if (comment === undefined) throw new Error("no preview comment");
    for (const updated of [at, new Date(Date.parse(at) + 1000).toISOString()]) {
      comment.updated_at = updated;
      const result = await onPullRequest(w, "issue_comment", "issue_comment.approve.json", (p) => {
        p.comment.created_at = at;
      });
      expect(JSON.parse(result.stdout)).toMatchObject({ approved: [], refused: "changed-since" });
    }
    expect(await hasBranchReviews(w)).toBe(false);
  });

  it("approves a piece again when only the piece that follows it changed", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true }\n${FEED}`);
    const first = await onPullRequest(w, "issue_comment", "issue_comment.approve.json");
    expect(JSON.parse(first.stdout)).toMatchObject({ approved: ["changelog"] });
    expect((await branchReviews(w)).pieces.feed?.state).toBe("approved");
    const before = (await branchReviews(w)).pieces.feed?.hash;
    // Only the feed changes: the changelog's approval still holds, the feed's does not.
    await onBranch(w, async (bundle) => {
      const file = join(bundle, "whats-new.json");
      await writeFile(file, `${await readFile(file, "utf8")}\n`);
    });
    const tip = await branchTip(w);
    const again = await onPullRequest(w, "issue_comment", "issue_comment.approve.json", (p) => {
      p.comment.body = `/justshipped approve changelog rev=${tip.slice(0, 7)}`;
    });
    expect(JSON.parse(again.stdout)).toMatchObject({ approved: ["changelog"], already: [] });
    const feed = (await branchReviews(w)).pieces.feed;
    expect(feed?.state).toBe("approved");
    expect(feed?.hash).not.toBe(before);
    // With nothing changed since, it is a no-op.
    const third = await onPullRequest(w, "issue_comment", "issue_comment.approve.json", (p) => {
      p.comment.body = `/justshipped approve changelog rev=${tip.slice(0, 7)}`;
    });
    expect(JSON.parse(third.stdout)).toMatchObject({ approved: [], already: ["changelog"] });
  });

  it("with require_revision, approves only a command that names the revision", async () => {
    const w = await world(`${SHARED}  pull_request: { comment: true, require_revision: true }\n`);
    const tip = await branchTip(w);
    const unnamed = await onPullRequest(w, "issue_comment", "issue_comment.approve.json");
    expect(JSON.parse(unnamed.stdout)).toMatchObject({ approved: [], refused: "no-revision" });
    expect(w.github.replies()[0]?.body).toContain(
      `has to name the bundle revision it is for. Read it again, then comment this line`,
    );
    expect(await hasBranchReviews(w)).toBe(false);
    const named = await onPullRequest(w, "issue_comment", "issue_comment.approve.json", (p) => {
      p.comment.body = `/justshipped approve changelog rev=${tip.slice(0, 7)}`;
    });
    expect(JSON.parse(named.stdout)).toMatchObject({ approved: ["changelog"] });
  });

  it("ties the approval to the text: a piece changed afterwards is held back again", async () => {
    const w = await world(
      `review:\n  share_on_branch: true\n  require_approval: true\n  pull_request: { comment: true }\n`,
    );
    const approved = await onPullRequest(w, "issue_comment", "issue_comment.approve.json", (p) => {
      p.comment.body = "/justshipped approve changelog social-bluesky";
    });
    expect(JSON.parse(approved.stdout).approved).toEqual(["changelog", "social-bluesky"]);
    await onBranch(w, async (bundle) => {
      const file = join(bundle, "changelog.md");
      await writeFile(file, `${await readFile(file, "utf8")}\nOne more line.\n`);
    });
    const shipped = await ship(w);
    expect(shipped.stdout).toContain("folder: skipped. Not approved yet: Changelog.");
    expect(existsSync(w.out)).toBe(false);
  });
});
