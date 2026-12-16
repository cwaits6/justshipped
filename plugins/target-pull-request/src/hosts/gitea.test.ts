// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from "vitest";
import {
  b64,
  blobSha,
  CHANGELOG,
  cleanBundles,
  fixture,
  pebbleBundle,
  recorder,
  releaseJson,
  testCtx,
} from "../__fixtures__/harness";
import { pullRequestTarget, SKIPPED } from "../index";
import { TRAILER } from "./ownership";

const API = "https://git.pebble.example.com/api/v1/repos/example/pebble";
const BRANCH = `${API}/branches/justshipped/1.4.0`;
const file = (name: string, ref: string) => `${API}/contents/releases/1.4.0/${name}?ref=${ref}`;
const pulls = (page: number) => `${API}/pulls?state=open&page=${page}&limit=50`;
const USER = "https://git.pebble.example.com/api/v1/user";
const REF = "justshipped%2F1.4.0";
const MESSAGE = `docs: release notes for Pebble 1.4.0\n\n${TRAILER}`;
const WRITES = /^(POST|PATCH|PUT|DELETE) /;
const settings = pullRequestTarget.settings.parse({
  host: "gitea",
  repo: "example/pebble",
  api_url: "https://git.pebble.example.com/api/v1/",
});
const OLD_HEAD = "3333333333333333333333333333333333333333";
const NEW_HEAD = "4444444444444444444444444444444444444444";
/** What the earlier run recorded in published.json: the branch and the commit it left it at. */
const ids = { branch: "justshipped/1.4.0", head: OLD_HEAD, pull_request: "12" };
const recorded = pullRequestTarget.settings.parse({ ...settings, existing: ids });
const env = { GITEA_TOKEN: "pebble-test-token" };

afterEach(cleanBundles);

describe("Gitea", () => {
  it("commits through the API and opens a work-in-progress pull request", async () => {
    const data = await fixture("gitea");
    const host = recorder({
      [`GET ${API}`]: { body: data.repo },
      [`GET ${BRANCH}`]: { status: 404, body: data.missing },
      [`GET ${file("changelog.md", "main")}`]: { status: 404, body: data.missing },
      [`GET ${file("release.json", "main")}`]: { status: 404, body: data.missing },
      [`POST ${API}/contents`]: { status: 201, body: data.commit },
      [`GET ${pulls(1)}`]: { body: [data.otherPull] },
      [`GET ${pulls(2)}`]: { body: [] },
      [`POST ${API}/pulls`]: { status: 201, body: data.pull },
    });
    const { ctx, logs } = testCtx(host.fetch, env);
    const dir = await pebbleBundle();

    const result = await pullRequestTarget.publish(ctx, { dir }, settings);

    expect(host.calls()).toEqual([
      `GET ${API}`,
      `GET ${BRANCH}`,
      `GET ${file("changelog.md", "main")}`,
      `GET ${file("release.json", "main")}`,
      `POST ${API}/contents`,
      `GET ${pulls(1)}`,
      `GET ${pulls(2)}`,
      `POST ${API}/pulls`,
    ]);
    expect(host.sent("POST", `${API}/contents`)[0]?.body).toEqual({
      branch: "main",
      new_branch: "justshipped/1.4.0",
      message: MESSAGE,
      files: [
        { operation: "create", path: "releases/1.4.0/changelog.md", content: b64(CHANGELOG) },
        { operation: "create", path: "releases/1.4.0/release.json", content: b64(releaseJson()) },
      ],
    });
    const created = host.sent("POST", `${API}/pulls`)[0]?.body as Record<string, string>;
    expect(created.title).toBe("WIP: docs: release notes for Pebble 1.4.0");
    expect(created).toMatchObject({ head: "justshipped/1.4.0", base: "main" });
    expect(result).toEqual({
      links: [
        {
          label: "Draft pull request",
          url: "https://git.pebble.example.com/example/pebble/pulls/12",
        },
      ],
      ids: { pull_request: "12", branch: "justshipped/1.4.0", head: NEW_HEAD },
    });
    for (const request of host.requests) {
      expect(request.headers.authorization).toBe("token pebble-test-token");
    }
    expect(logs.join("\n")).not.toContain("pebble-test-token");
  });

  /** The target's own branch and pull request from an earlier run; `routes` replaces any. */
  const rerun = (data: Record<string, unknown>, routes: Record<string, unknown> = {}, api = API) =>
    recorder({
      [`GET ${api}`]: { body: data.repo },
      [`GET ${api}/branches/justshipped/1.4.0`]: { body: data.branch },
      [`GET ${USER}`]: { body: data.user },
      [`GET ${api}/contents/releases/1.4.0/changelog.md?ref=${REF}`]: {
        body: { sha: blobSha(CHANGELOG) },
      },
      [`GET ${api}/contents/releases/1.4.0/release.json?ref=${REF}`]: {
        body: { sha: blobSha(releaseJson()) },
      },
      [`POST ${api}/contents`]: { status: 201, body: data.commit },
      [`GET ${api}/pulls?state=open&page=1&limit=50`]: { body: [data.otherPull, data.pull] },
      [`GET ${api}/pulls?state=open&page=2&limit=50`]: { body: [] },
      [`PATCH ${api}/pulls/12`]: { status: 201, body: data.pull },
      ...(routes as Record<string, { body: unknown }>),
    });
  const changed = `${CHANGELOG}- Faster start.\n`;

  it("commits only changed files and updates the description on a re-run", async () => {
    const data = await fixture("gitea");
    const host = rerun(data);
    const dir = await pebbleBundle({ "changelog.md": changed });

    const result = await pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, recorded);

    expect(host.calls()).not.toContain(`POST ${API}/pulls`);
    expect(host.sent("POST", `${API}/contents`)[0]?.body).toEqual({
      branch: "justshipped/1.4.0",
      message: MESSAGE,
      files: [
        {
          operation: "update",
          path: "releases/1.4.0/changelog.md",
          content: b64(changed),
          sha: blobSha(CHANGELOG),
        },
      ],
    });
    const updates = host.sent("PATCH", `${API}/pulls/12`);
    expect(updates).toHaveLength(1);
    expect(Object.keys(updates[0]?.body as object)).toEqual(["body"]);
    expect(result).toEqual({
      links: [
        {
          label: "Draft pull request",
          url: "https://git.pebble.example.com/example/pebble/pulls/12",
        },
      ],
      ids: { ...ids, head: NEW_HEAD },
    });
  });

  it("finds its own pull request when the repo setting differs in case", async () => {
    const data = await fixture("gitea");
    const api = "https://git.pebble.example.com/api/v1/repos/Example/Pebble";
    const host = rerun(data, {}, api);
    const dir = await pebbleBundle();
    const upper = pullRequestTarget.settings.parse({ ...recorded, repo: "Example/Pebble" });

    await pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, upper);

    expect(host.calls()).not.toContain(`POST ${api}/pulls`);
    expect(host.sent("PATCH", `${api}/pulls/12`)).toHaveLength(1);
  });

  it("makes no commit when the branch already has the same files", async () => {
    const data = await fixture("gitea");
    const host = rerun(data);
    const dir = await pebbleBundle();

    await pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, recorded);

    expect(host.calls().filter((call) => call.startsWith("POST"))).toEqual([]);
    expect(host.sent("PATCH", `${API}/pulls/12`)).toHaveLength(1);
  });

  it("leaves a branch alone when no head was recorded, even if its commit carries the trailer", async () => {
    const data = await fixture("gitea");
    expect(JSON.stringify(data.branch)).toContain("Justshipped-Target: pull-request");
    const host = rerun(data);
    const { ctx, logs } = testCtx(host.fetch, env);
    const dir = await pebbleBundle({ "changelog.md": changed });

    expect(await pullRequestTarget.publish(ctx, { dir }, settings)).toEqual({
      links: [],
      ids: {},
      skipped: SKIPPED.notRecorded,
    });
    expect(host.calls()).toEqual([`GET ${API}`, `GET ${BRANCH}`]);
    expect(logs.join("\n")).toMatch(/has no record of the commit it left there/);
  });

  it("leaves a branch alone that no longer points at the recorded head", async () => {
    const data = await fixture("gitea");
    const host = rerun(data, { [`GET ${BRANCH}`]: { body: data.pushedBranch } });
    const { ctx, logs } = testCtx(host.fetch, env);
    const dir = await pebbleBundle({ "changelog.md": changed });

    expect(await pullRequestTarget.publish(ctx, { dir }, recorded)).toEqual({
      links: [],
      ids,
      skipped: SKIPPED.notRecorded,
    });
    expect(host.calls()).toEqual([`GET ${API}`, `GET ${BRANCH}`]);
    expect(logs.join("\n")).toMatch(/no longer points at the commit this target recorded/);
  });

  it.each([
    [
      "names no head repository",
      { head: { ref: "justshipped/1.4.0", sha: "3".repeat(40), repo: null } },
    ],
    ["is not a work in progress", { title: "docs: release notes for Pebble 1.4.0", draft: false }],
    ["another account opened", { user: { login: "someone-else" } }],
  ])("does not update a pull request that %s", async (reason, changes) => {
    const data = await fixture("gitea");
    const theirs = { ...(data.pull as object), number: 41, ...changes };
    const host = rerun(data, {
      [`GET ${pulls(1)}`]: { body: [theirs] },
      [`POST ${API}/pulls`]: { status: 201, body: data.pull },
    });
    const dir = await pebbleBundle({ "changelog.md": changed });

    await pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, recorded);

    expect(host.calls()).not.toContain(`PATCH ${API}/pulls/41`);
    if (reason !== "names no head repository") {
      // A pull request from this repository that is not the target's own leaves the branch alone.
      expect(host.calls().filter((call) => WRITES.test(call))).toEqual([]);
    }
  });

  it("sends nothing to a branch with an open pull request when the token cannot read its user", async () => {
    const data = await fixture("gitea");
    const host = rerun(data, {
      [`GET ${USER}`]: {
        status: 403,
        body: { message: "token does not have at least one of required scope(s): [read:user]" },
      },
    });
    const { ctx, logs } = testCtx(host.fetch, env);
    const dir = await pebbleBundle({ "changelog.md": changed });

    expect(await pullRequestTarget.publish(ctx, { dir }, recorded)).toEqual({
      links: [],
      ids,
      skipped: SKIPPED.unknownAccount,
    });
    expect(host.calls().filter((call) => WRITES.test(call))).toEqual([]);
    expect(host.calls().filter((call) => call.includes("/contents/"))).toEqual([]);
    expect(logs.join("\n")).toMatch(/does not say which account the token belongs to/);
  });

  it("takes the account from the commit that created the branch when the token cannot read its user", async () => {
    const data = await fixture("gitea");
    // A pull request left open after its branch was deleted now shows the new commit as its head.
    const reopened = {
      ...(data.pull as object),
      head: {
        ref: "justshipped/1.4.0",
        sha: "4444444444444444444444444444444444444444",
        repo: { full_name: "example/pebble" },
      },
    };
    const routes = (author: unknown) =>
      recorder({
        [`GET ${API}`]: { body: data.repo },
        [`GET ${BRANCH}`]: { status: 404, body: data.missing },
        [`GET ${USER}`]: {
          status: 403,
          body: { message: "token does not have at least one of required scope(s): [read:user]" },
        },
        [`GET ${file("changelog.md", "main")}`]: { status: 404, body: data.missing },
        [`GET ${file("release.json", "main")}`]: { status: 404, body: data.missing },
        [`POST ${API}/contents`]: { status: 201, body: data.commit },
        [`GET ${pulls(1)}`]: { body: [reopened] },
        [`GET ${pulls(2)}`]: { body: [] },
        [`GET ${API}/git/commits/4444444444444444444444444444444444444444`]: { body: author },
        [`PATCH ${API}/pulls/12`]: { status: 201, body: reopened },
      });

    const own = routes(data.commitAuthor);
    await pullRequestTarget.publish(
      testCtx(own.fetch, env).ctx,
      { dir: await pebbleBundle() },
      settings,
    );
    expect(own.sent("PATCH", `${API}/pulls/12`)).toHaveLength(1);

    const theirs = routes({ ...(data.commitAuthor as object), author: { login: "someone-else" } });
    const { ctx, logs } = testCtx(theirs.fetch, env);
    // The branch is the one this run created, so its head is recorded all the same.
    expect(await pullRequestTarget.publish(ctx, { dir: await pebbleBundle() }, settings)).toEqual({
      links: [],
      ids: { branch: "justshipped/1.4.0", head: NEW_HEAD },
      skipped: SKIPPED.notOwn,
    });
    expect(theirs.calls()).not.toContain(`PATCH ${API}/pulls/12`);
    expect(theirs.calls()).not.toContain(`POST ${API}/pulls`);
    expect(logs.join("\n")).toMatch(/not a draft this target opened/);
  });
});
