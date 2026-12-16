// SPDX-License-Identifier: Apache-2.0
// The docs pull request (`outputs.docs`): each page is checked on the base branch before it is
// written, and a docs branch that carries a page the run leaves out is left alone.
import { afterEach, describe, expect, it } from "vitest";
import {
  b64,
  cleanBundles,
  fixture,
  pebbleBundle,
  recorder,
  sha256,
  testCtx,
} from "./__fixtures__/harness";
import { pullRequestTarget, SKIPPED } from "./index";

/** The page on every host's base branch, as the recorded payloads hold it. */
const REMINDERS = "# Reminders\n\nPebble reminds you once a day.\n";
const STREAKS = "# Streaks\n\nA streak counts the days in a row you check in.\n";
const REMINDERS_PATH = "docs/guide/reminders.md";
const STREAKS_PATH = "docs/guide/streaks.md";
const OLD_HEAD = "3333333333333333333333333333333333333333";
const NEW_HEAD = "4444444444444444444444444444444444444444";
const BRANCH = "justshipped/1.4.0";
const env = { GITHUB_TOKEN: "pebble-test-token", GITLAB_TOKEN: "t", GITEA_TOKEN: "t" };

const items = [
  ["item:reminders", "Weekday reminders"],
  ["item:streaks", "Streaks you can pause"],
].map(([id, title]) => ({
  id,
  title,
  summary: "",
  kind: "new",
  importance: 3,
  audience: "public",
  changeIds: ["commit:1a2b3c4"],
}));

const pages = [
  {
    path: REMINDERS_PATH,
    file: `docs-updates/${REMINDERS_PATH}`,
    itemIds: ["item:reminders"],
    base: sha256(REMINDERS),
  },
  {
    path: STREAKS_PATH,
    file: `docs-updates/${STREAKS_PATH}`,
    itemIds: ["item:streaks"],
    base: sha256(STREAKS),
  },
];

/** A bundle with both edits, as the core hands it to the docs target. */
const docsBundle = () =>
  pebbleBundle(
    {
      [`docs-updates/${REMINDERS_PATH}`]: `${REMINDERS}Or on weekdays only.\n`,
      [`docs-updates/${STREAKS_PATH}`]: `${STREAKS}Pause one for a day.\n`,
    },
    {
      items,
      outputs: { changelog: { path: "changelog.md" }, docs: { pages } },
    },
  );

/** The settings the core gives the docs target, for `host`. */
const docsSettings = (host: string, existing: Record<string, string> = {}) =>
  pullRequestTarget.settings.parse({
    host,
    repo: "example/pebble",
    ...(host === "gitea" ? { api_url: "https://git.pebble.example.com/api/v1" } : {}),
    copy: Object.fromEntries(pages.map((page) => [page.file, page.path])),
    title: "docs: update the docs for Pebble 1.4.0",
    body: "Both pages.",
    docs_bases: Object.fromEntries(pages.map((page) => [page.path, page.base])),
    existing,
  });

const contents = (text: string) => ({ type: "file", encoding: "base64", content: b64(text) });

afterEach(cleanBundles);

describe("GitHub docs pull request", () => {
  const API = "https://api.github.com/repos/example/pebble";
  const HEAD_REF = `${API}/git/ref/heads/justshipped/1.4.0`;
  const PULLS = `${API}/pulls?state=open&head=example%3Ajustshipped%2F1.4.0&base=main`;
  const page = (path: string) => `${API}/contents/${path}?ref=main`;

  const fresh = (data: Record<string, unknown>, routes: Record<string, unknown> = {}) =>
    recorder({
      [`GET ${API}`]: { body: data.repo },
      [`GET ${page(REMINDERS_PATH)}`]: { body: data.pageContents },
      [`GET ${page(STREAKS_PATH)}`]: { body: contents(STREAKS) },
      [`GET ${HEAD_REF}`]: { status: 404, body: { message: "Not Found" } },
      [`GET ${API}/git/ref/heads/main`]: { body: data.baseRef },
      [`GET ${API}/git/commits/1111111111111111111111111111111111111111`]: {
        body: data.baseCommit,
      },
      [`POST ${API}/git/blobs`]: { status: 201, body: data.blob },
      [`POST ${API}/git/trees`]: { status: 201, body: data.tree },
      [`POST ${API}/git/commits`]: { status: 201, body: data.commit },
      [`POST ${API}/git/refs`]: { status: 201, body: data.headRef },
      [`GET ${PULLS}`]: { body: [] },
      [`POST ${API}/pulls`]: { status: 201, body: data.pull },
      ...(routes as Record<string, { body: unknown }>),
    });

  const rerun = (data: Record<string, unknown>, routes: Record<string, unknown> = {}) =>
    recorder({
      [`GET ${API}`]: { body: data.repo },
      [`GET ${page(REMINDERS_PATH)}`]: { body: data.pageContents },
      [`GET ${page(STREAKS_PATH)}`]: { body: contents(STREAKS) },
      [`GET ${HEAD_REF}`]: { body: data.headRef },
      "GET https://api.github.com/user": { body: data.user },
      [`GET ${API}/git/commits/${OLD_HEAD}`]: { body: data.headCommit },
      [`POST ${API}/git/blobs`]: { status: 201, body: data.blob },
      [`POST ${API}/git/trees`]: { status: 201, body: data.changedTree },
      [`POST ${API}/git/commits`]: { status: 201, body: data.newCommit },
      [`PATCH ${API}/git/refs/heads/justshipped/1.4.0`]: { body: data.headRef },
      [`GET ${PULLS}`]: { body: [data.pull] },
      [`PATCH ${API}/pulls/12`]: { body: data.pull },
      ...(routes as Record<string, { body: unknown }>),
    });
  const writes = (host: ReturnType<typeof recorder>) =>
    host.calls().filter((call) => !call.startsWith("GET "));

  it("commits the pages still on the base branch and says them in the description", async () => {
    const data = await fixture("github");
    const host = fresh(data);
    const { ctx, logs } = testCtx(host.fetch, env);

    const result = await pullRequestTarget.publish(
      ctx,
      { dir: await docsBundle() },
      docsSettings("github"),
    );

    const tree = host.sent("POST", `${API}/git/trees`)[0]?.body as { tree: { path: string }[] };
    expect(tree.tree.map((entry) => entry.path)).toEqual([REMINDERS_PATH, STREAKS_PATH]);
    // Nothing was left out, so the core's description stands.
    expect(host.sent("POST", `${API}/pulls`)[0]?.body).toMatchObject({ body: "Both pages." });
    expect(result.ids).toEqual({
      branch: BRANCH,
      head: OLD_HEAD,
      pull_request: "12",
      pages: JSON.stringify([REMINDERS_PATH, STREAKS_PATH]),
    });
    expect(logs.join("\n")).not.toContain("left out");
  });

  it("leaves out a page that changed on the base branch, with one warning, and describes the rest", async () => {
    const data = await fixture("github");
    const host = fresh(data, {
      [`GET ${page(STREAKS_PATH)}`]: { body: contents(`${STREAKS}A line a person added.\n`) },
    });
    const { ctx, logs } = testCtx(host.fetch, env);

    const result = await pullRequestTarget.publish(
      ctx,
      { dir: await docsBundle() },
      docsSettings("github"),
    );

    const tree = host.sent("POST", `${API}/git/trees`)[0]?.body as { tree: { path: string }[] };
    expect(tree.tree.map((entry) => entry.path)).toEqual([REMINDERS_PATH]);
    expect(host.sent("POST", `${API}/git/blobs`)).toHaveLength(1);
    const body = (host.sent("POST", `${API}/pulls`)[0]?.body as { body: string } | undefined)?.body;
    expect(body).toContain(`| ${REMINDERS_PATH} | Weekday reminders |`);
    expect(body).not.toContain(STREAKS_PATH);
    expect(result.ids.pages).toBe(JSON.stringify([REMINDERS_PATH]));
    const warned = logs.filter((line) => line.includes(STREAKS_PATH));
    expect(warned).toEqual([
      `Docs page "${STREAKS_PATH}" changed on main since its edit was made, so the edit was left out. Generate the bundle again to make a new one.`,
    ]);
  });

  it("leaves out a page it cannot read or that is gone, and opens nothing when none is left", async () => {
    const data = await fixture("github");
    const host = fresh(data, {
      [`GET ${page(REMINDERS_PATH)}`]: { status: 500, body: { message: "Server Error" } },
      [`GET ${page(STREAKS_PATH)}`]: { status: 404, body: { message: "Not Found" } },
    });
    const { ctx, logs } = testCtx(host.fetch, env);

    const result = await pullRequestTarget.publish(
      ctx,
      { dir: await docsBundle() },
      docsSettings("github"),
    );

    expect(result).toEqual({ links: [], ids: {}, skipped: SKIPPED.noPages });
    expect(writes(host)).toEqual([]);
    expect(host.calls()).not.toContain(`GET ${HEAD_REF}`);
    expect(logs).toEqual(
      expect.arrayContaining([
        `Docs page "${REMINDERS_PATH}" could not be read from main, so its edit was left out rather than risk writing over a newer page.`,
        `Docs page "${STREAKS_PATH}" is no longer on main, so its edit was left out.`,
        "No docs page is left to send, so no pull request was opened or updated on justshipped/1.4.0.",
      ]),
    );
  });

  it("leaves out a page whose base-branch reply is not one file's content", async () => {
    const data = await fixture("github");
    const host = fresh(data, {
      // A folder answers with a list.
      [`GET ${page(STREAKS_PATH)}`]: { body: [data.pageContents] },
    });
    const { ctx, logs } = testCtx(host.fetch, env);

    await pullRequestTarget.publish(ctx, { dir: await docsBundle() }, docsSettings("github"));

    const tree = host.sent("POST", `${API}/git/trees`)[0]?.body as { tree: { path: string }[] };
    expect(tree.tree.map((entry) => entry.path)).toEqual([REMINDERS_PATH]);
    expect(logs.join("\n")).toContain(`Docs page "${STREAKS_PATH}" could not be read from main`);
  });

  it("updates its docs branch on a re-run with the same pages", async () => {
    const data = await fixture("github");
    const host = rerun(data);
    const existing = {
      branch: BRANCH,
      head: OLD_HEAD,
      pull_request: "12",
      pages: JSON.stringify([REMINDERS_PATH, STREAKS_PATH]),
    };

    const result = await pullRequestTarget.publish(
      testCtx(host.fetch, env).ctx,
      { dir: await docsBundle() },
      docsSettings("github", existing),
    );

    expect(writes(host)).toEqual([
      `POST ${API}/git/blobs`,
      `POST ${API}/git/blobs`,
      `POST ${API}/git/trees`,
      `POST ${API}/git/commits`,
      `PATCH ${API}/git/refs/heads/justshipped/1.4.0`,
      `PATCH ${API}/pulls/12`,
    ]);
    expect(result.ids).toEqual({ ...existing, head: NEW_HEAD });
  });

  it("updates its docs branch on a re-run that adds a page", async () => {
    const data = await fixture("github");
    const host = rerun(data);
    const existing = {
      branch: BRANCH,
      head: OLD_HEAD,
      pull_request: "12",
      pages: JSON.stringify([REMINDERS_PATH]),
    };

    const result = await pullRequestTarget.publish(
      testCtx(host.fetch, env).ctx,
      { dir: await docsBundle() },
      docsSettings("github", existing),
    );

    expect(writes(host)).toContain(`PATCH ${API}/pulls/12`);
    expect(result.ids.pages).toBe(JSON.stringify([REMINDERS_PATH, STREAKS_PATH]));
  });

  it("leaves its docs branch alone when the re-run lacks a page the branch carries", async () => {
    const data = await fixture("github");
    const host = rerun(data, {
      [`GET ${page(STREAKS_PATH)}`]: { body: contents(`${STREAKS}A line a person added.\n`) },
    });
    const { ctx, logs } = testCtx(host.fetch, env);
    const existing = {
      branch: BRANCH,
      head: OLD_HEAD,
      pull_request: "12",
      pages: JSON.stringify([REMINDERS_PATH, STREAKS_PATH]),
    };

    const result = await pullRequestTarget.publish(
      ctx,
      { dir: await docsBundle() },
      docsSettings("github", existing),
    );

    // Nothing is sent, and what the earlier run recorded is kept.
    expect(writes(host)).toEqual([]);
    expect(result).toEqual({ links: [], ids: existing, skipped: SKIPPED.outOfDate });
    expect(logs).toContain(
      `The docs pull request from ${BRANCH} is out of date: it carries "${STREAKS_PATH}", which this run leaves out. Its branch and pull request were left alone so no stale edit stays in it. Close the pull request and delete the branch, then run again to get a fresh one.`,
    );
  });

  it("leaves its docs branch alone when it has no record of the pages there", async () => {
    const data = await fixture("github");
    const host = rerun(data);
    const { ctx, logs } = testCtx(host.fetch, env);

    const result = await pullRequestTarget.publish(
      ctx,
      { dir: await docsBundle() },
      docsSettings("github", { branch: BRANCH, head: OLD_HEAD, pull_request: "12" }),
    );

    expect(writes(host)).toEqual([]);
    expect(result.links).toEqual([]);
    expect(logs.join("\n")).toContain(
      "is out of date: this target has no record of the pages it carries",
    );
  });

  it("says in its plan that it checks each page on the base branch", async () => {
    const host = recorder({});
    const plan = await pullRequestTarget.plan(
      testCtx(host.fetch).ctx,
      { dir: await docsBundle() },
      docsSettings("github"),
    );
    expect(plan.actions[0]).toBe(
      "Read each page from the default branch first and leave out one that changed there since its edit was made",
    );
    expect(host.requests).toEqual([]);
  });
});

describe("GitLab docs pull request", () => {
  const API = "https://gitlab.com/api/v4/projects/example%2Fpebble";
  const file = (path: string, ref: string) =>
    `${API}/repository/files/${encodeURIComponent(path)}?ref=${encodeURIComponent(ref)}`;

  it("reads each page from the base branch and leaves out one that changed", async () => {
    const data = await fixture("gitlab");
    const changed = `${STREAKS}A line a person added.\n`;
    const host = recorder({
      [`GET ${API}`]: { body: data.project },
      [`GET ${file(REMINDERS_PATH, "main")}`]: { body: data.pageFile },
      [`GET ${file(STREAKS_PATH, "main")}`]: {
        body: { encoding: "base64", content: b64(changed), content_sha256: sha256(changed) },
      },
      [`GET ${API}/repository/branches/${encodeURIComponent(BRANCH)}`]: {
        status: 404,
        body: data.missing,
      },
      [`POST ${API}/repository/commits`]: { status: 201, body: data.commit },
      [`GET ${API}/merge_requests?state=opened&source_branch=${encodeURIComponent(BRANCH)}&target_branch=main`]:
        { body: [] },
      [`POST ${API}/merge_requests`]: { status: 201, body: data.mergeRequest },
    });
    const { ctx, logs } = testCtx(host.fetch, env);

    await pullRequestTarget.publish(ctx, { dir: await docsBundle() }, docsSettings("gitlab"));

    const commit = host.sent("POST", `${API}/repository/commits`)[0]?.body as {
      actions: { file_path: string }[];
    };
    expect(commit.actions.map((action) => action.file_path)).toEqual([REMINDERS_PATH]);
    const body = host.sent("POST", `${API}/merge_requests`)[0]?.body as { description: string };
    expect(body.description).not.toContain(STREAKS_PATH);
    expect(logs.join("\n")).toContain(`Docs page "${STREAKS_PATH}" changed on main`);
  });
});

describe("Gitea docs pull request", () => {
  const API = "https://git.pebble.example.com/api/v1/repos/example/pebble";
  const file = (path: string, ref: string) =>
    `${API}/contents/${path}?ref=${encodeURIComponent(ref)}`;

  it("reads each page from the base branch and leaves out one that changed", async () => {
    const data = await fixture("gitea");
    const host = recorder({
      [`GET ${API}`]: { body: data.repo },
      [`GET ${file(REMINDERS_PATH, "main")}`]: { body: data.pageContents },
      [`GET ${file(STREAKS_PATH, "main")}`]: {
        body: { ...contents(`${STREAKS}A line a person added.\n`), sha: "f".repeat(40) },
      },
      [`GET ${API}/branches/justshipped/1.4.0`]: { status: 404, body: data.missing },
      [`POST ${API}/contents`]: { status: 201, body: data.commit },
      [`GET ${API}/pulls?state=open&page=1&limit=50`]: { body: [] },
      [`POST ${API}/pulls`]: { status: 201, body: data.pull },
    });
    const { ctx, logs } = testCtx(host.fetch, env);

    await pullRequestTarget.publish(ctx, { dir: await docsBundle() }, docsSettings("gitea"));

    const commit = host.sent("POST", `${API}/contents`)[0]?.body as {
      files: { path: string }[];
    };
    expect(commit.files.map((entry) => entry.path)).toEqual([REMINDERS_PATH]);
    const pull = host.sent("POST", `${API}/pulls`)[0]?.body as { body: string };
    expect(pull.body).not.toContain(STREAKS_PATH);
    expect(logs.join("\n")).toContain(`Docs page "${STREAKS_PATH}" changed on main`);
  });
});
