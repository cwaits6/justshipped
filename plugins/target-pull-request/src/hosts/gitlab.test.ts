// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from "vitest";
import {
  b64,
  CHANGELOG,
  cleanBundles,
  fixture,
  pebbleBundle,
  recorder,
  releaseJson,
  sha256,
  testCtx,
} from "../__fixtures__/harness";
import { pullRequestTarget, SKIPPED } from "../index";
import { TRAILER } from "./ownership";

const API = "https://gitlab.com/api/v4/projects/example%2Fpebble";
const BRANCH = `${API}/repository/branches/justshipped%2F1.4.0`;
const file = (name: string, ref: string) =>
  `${API}/repository/files/releases%2F1.4.0%2F${name}?ref=${ref}`;
const MRS = `${API}/merge_requests?state=opened&source_branch=justshipped%2F1.4.0&target_branch=main`;
const USER = "https://gitlab.com/api/v4/user";
const MESSAGE = `docs: release notes for Pebble 1.4.0\n\n${TRAILER}`;
const WRITES = /^(POST|PATCH|PUT|DELETE) /;
const settings = pullRequestTarget.settings.parse({ host: "gitlab", repo: "example/pebble" });
const OLD_HEAD = "3333333333333333333333333333333333333333";
const NEW_HEAD = "4444444444444444444444444444444444444444";
/** What the earlier run recorded in published.json: the branch and the commit it left it at. */
const ids = { branch: "justshipped/1.4.0", head: OLD_HEAD, pull_request: "12" };
const recorded = pullRequestTarget.settings.parse({
  host: "gitlab",
  repo: "example/pebble",
  existing: ids,
});
const env = { GITLAB_TOKEN: "pebble-test-token" };

afterEach(cleanBundles);

describe("GitLab", () => {
  it("commits through the API and opens a draft merge request", async () => {
    const data = await fixture("gitlab");
    const host = recorder({
      [`GET ${API}`]: { body: data.project },
      [`GET ${BRANCH}`]: { status: 404, body: data.missing },
      [`GET ${file("changelog.md", "main")}`]: { status: 404, body: data.missing },
      [`GET ${file("release.json", "main")}`]: { status: 404, body: data.missing },
      [`POST ${API}/repository/commits`]: { status: 201, body: data.commit },
      [`GET ${MRS}`]: { body: [] },
      [`POST ${API}/merge_requests`]: { status: 201, body: data.mergeRequest },
    });
    const { ctx, logs } = testCtx(host.fetch, env);
    const dir = await pebbleBundle();

    const result = await pullRequestTarget.publish(ctx, { dir }, settings);

    expect(host.calls()).toEqual([
      `GET ${API}`,
      `GET ${BRANCH}`,
      `GET ${file("changelog.md", "main")}`,
      `GET ${file("release.json", "main")}`,
      `POST ${API}/repository/commits`,
      `GET ${MRS}`,
      `POST ${API}/merge_requests`,
    ]);
    expect(host.sent("POST", `${API}/repository/commits`)[0]?.body).toEqual({
      branch: "justshipped/1.4.0",
      start_branch: "main",
      commit_message: MESSAGE,
      actions: [
        {
          action: "create",
          file_path: "releases/1.4.0/changelog.md",
          content: b64(CHANGELOG),
          encoding: "base64",
        },
        {
          action: "create",
          file_path: "releases/1.4.0/release.json",
          content: b64(releaseJson()),
          encoding: "base64",
        },
      ],
    });
    const created = host.sent("POST", `${API}/merge_requests`)[0]?.body as Record<string, string>;
    expect(created.title).toBe("Draft: docs: release notes for Pebble 1.4.0");
    expect(created).toMatchObject({ source_branch: "justshipped/1.4.0", target_branch: "main" });
    expect(result).toEqual({
      links: [
        {
          label: "Draft pull request",
          url: "https://gitlab.com/example/pebble/-/merge_requests/12",
        },
      ],
      ids: { pull_request: "12", branch: "justshipped/1.4.0", head: NEW_HEAD },
    });
    for (const request of host.requests) {
      expect(request.headers.authorization).toBe("Bearer pebble-test-token");
    }
    expect(logs.join("\n")).not.toContain("pebble-test-token");
  });

  /** The target's own branch and merge request from an earlier run; `routes` replaces any. */
  const rerun = (data: Record<string, unknown>, routes: Record<string, unknown> = {}) => {
    const ref = "justshipped%2F1.4.0";
    return recorder({
      [`GET ${API}`]: { body: data.project },
      [`GET ${BRANCH}`]: { body: data.branch },
      [`GET ${USER}`]: { body: data.user },
      [`GET ${file("changelog.md", ref)}`]: { body: { content_sha256: sha256(CHANGELOG) } },
      [`GET ${file("release.json", ref)}`]: { body: { content_sha256: sha256(releaseJson()) } },
      [`POST ${API}/repository/commits`]: { status: 201, body: data.commit },
      [`GET ${MRS}`]: { body: [data.mergeRequest] },
      [`PUT ${API}/merge_requests/12`]: { body: data.mergeRequest },
      ...(routes as Record<string, { body: unknown }>),
    });
  };
  const changed = `${CHANGELOG}- Faster start.\n`;

  it("commits only changed files and updates the description on a re-run", async () => {
    const data = await fixture("gitlab");
    const host = rerun(data);
    const dir = await pebbleBundle({ "changelog.md": changed });

    const result = await pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, recorded);

    expect(host.calls()).not.toContain(`POST ${API}/merge_requests`);
    expect(host.sent("POST", `${API}/repository/commits`)[0]?.body).toEqual({
      branch: "justshipped/1.4.0",
      commit_message: MESSAGE,
      actions: [
        {
          action: "update",
          file_path: "releases/1.4.0/changelog.md",
          content: b64(changed),
          encoding: "base64",
        },
      ],
    });
    const updates = host.sent("PUT", `${API}/merge_requests/12`);
    expect(updates).toHaveLength(1);
    expect(Object.keys(updates[0]?.body as object)).toEqual(["description"]);
    expect(result).toEqual({
      links: [
        {
          label: "Draft pull request",
          url: "https://gitlab.com/example/pebble/-/merge_requests/12",
        },
      ],
      ids: { ...ids, head: NEW_HEAD },
    });
  });

  it("makes no commit when the branch already has the same files", async () => {
    const data = await fixture("gitlab");
    const host = rerun(data);
    const dir = await pebbleBundle();

    await pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, recorded);

    expect(host.calls().filter((call) => call.startsWith("POST"))).toEqual([]);
    expect(host.sent("PUT", `${API}/merge_requests/12`)).toHaveLength(1);
  });

  it("leaves a branch alone when no head was recorded, even if its commit carries the trailer", async () => {
    const data = await fixture("gitlab");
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
    const data = await fixture("gitlab");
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

  const { source_project_id: _, ...unnamedSource } = {
    iid: 5,
    state: "opened",
    title: "Draft: docs: release notes for Pebble 1.4.0",
    draft: true,
    web_url: "https://gitlab.com/example/pebble/-/merge_requests/5",
    author: { username: "pebble-bot" },
    sha: "3333333333333333333333333333333333333333",
    source_project_id: 7,
    target_project_id: 7,
  };

  it.each([
    ["names no source project", unnamedSource],
    ["is not a draft", { ...unnamedSource, source_project_id: 7, draft: false, title: "Notes" }],
    [
      "another account opened",
      { ...unnamedSource, source_project_id: 7, author: { username: "someone-else" } },
    ],
  ])("does not update a merge request that %s", async (reason, mergeRequest) => {
    const data = await fixture("gitlab");
    const host = rerun(data, {
      [`GET ${MRS}`]: { body: [mergeRequest] },
      [`POST ${API}/merge_requests`]: { status: 201, body: data.mergeRequest },
    });
    const dir = await pebbleBundle({ "changelog.md": changed });

    await pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, recorded);

    expect(host.calls()).not.toContain(`PUT ${API}/merge_requests/5`);
    if (reason !== "names no source project") {
      // A merge request from this project that is not the target's own leaves the branch alone.
      expect(host.calls().filter((call) => WRITES.test(call))).toEqual([]);
    }
  });

  it("sends nothing to a branch with an open merge request when the token cannot read its user", async () => {
    const data = await fixture("gitlab");
    const host = rerun(data, {
      [`GET ${USER}`]: { status: 403, body: { message: "403 Forbidden" } },
    });
    const { ctx, logs } = testCtx(host.fetch, env);
    const dir = await pebbleBundle({ "changelog.md": changed });

    expect(await pullRequestTarget.publish(ctx, { dir }, recorded)).toEqual({
      links: [],
      ids,
      skipped: SKIPPED.unknownAccount,
    });
    expect(host.calls().filter((call) => WRITES.test(call))).toEqual([]);
    expect(host.calls().filter((call) => call.includes("/repository/files/"))).toEqual([]);
    expect(logs.join("\n")).toMatch(/does not say which account the token belongs to/);
  });
});
