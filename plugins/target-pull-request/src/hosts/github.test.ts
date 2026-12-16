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
  testCtx,
} from "../__fixtures__/harness";
import { pullRequestTarget, SKIPPED } from "../index";
import { TRAILER } from "./ownership";

const API = "https://api.github.com/repos/example/pebble";
const HEAD_REF = `${API}/git/ref/heads/justshipped/1.4.0`;
const PULLS = `${API}/pulls?state=open&head=example%3Ajustshipped%2F1.4.0&base=main`;
const USER = "https://api.github.com/user";
const HEAD_COMMIT = `${API}/git/commits/3333333333333333333333333333333333333333`;
const REF_UPDATE = `${API}/git/refs/heads/justshipped/1.4.0`;
const WRITES = /^(POST|PATCH|PUT|DELETE) /;
const settings = pullRequestTarget.settings.parse({ host: "github", repo: "example/pebble" });
const OLD_HEAD = "3333333333333333333333333333333333333333";
const NEW_HEAD = "4444444444444444444444444444444444444444";
/** What the earlier run recorded in published.json: the branch and the commit it left it at. */
const ids = { branch: "justshipped/1.4.0", head: OLD_HEAD, pull_request: "12" };
const recorded = pullRequestTarget.settings.parse({
  host: "github",
  repo: "example/pebble",
  existing: ids,
});
const env = { GITHUB_TOKEN: "pebble-test-token" };

afterEach(cleanBundles);

describe("GitHub", () => {
  it("commits through the API and opens a draft pull request", async () => {
    const data = await fixture("github");
    const host = recorder({
      [`GET ${API}`]: { body: data.repo },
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
    });
    const { ctx, logs } = testCtx(host.fetch, env);
    const dir = await pebbleBundle();

    const result = await pullRequestTarget.publish(ctx, { dir }, settings);

    expect(host.calls()).toEqual([
      `GET ${API}`,
      `GET ${HEAD_REF}`,
      `GET ${API}/git/ref/heads/main`,
      `GET ${API}/git/commits/1111111111111111111111111111111111111111`,
      `POST ${API}/git/blobs`,
      `POST ${API}/git/blobs`,
      `POST ${API}/git/trees`,
      `POST ${API}/git/commits`,
      `POST ${API}/git/refs`,
      `GET ${PULLS}`,
      `POST ${API}/pulls`,
    ]);
    expect(host.sent("POST", `${API}/git/blobs`).map((request) => request.body)).toEqual([
      { content: b64(CHANGELOG), encoding: "base64" },
      { content: b64(releaseJson()), encoding: "base64" },
    ]);
    expect(host.sent("POST", `${API}/git/trees`)[0]?.body).toEqual({
      base_tree: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      tree: [
        {
          path: "releases/1.4.0/changelog.md",
          mode: "100644",
          type: "blob",
          sha: "2222222222222222222222222222222222222222",
        },
        {
          path: "releases/1.4.0/release.json",
          mode: "100644",
          type: "blob",
          sha: "2222222222222222222222222222222222222222",
        },
      ],
    });
    expect(host.sent("POST", `${API}/git/commits`)[0]?.body).toEqual({
      message: `docs: release notes for Pebble 1.4.0\n\n${TRAILER}`,
      tree: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      parents: ["1111111111111111111111111111111111111111"],
    });
    expect(host.sent("POST", `${API}/git/refs`)[0]?.body).toEqual({
      ref: "refs/heads/justshipped/1.4.0",
      sha: "3333333333333333333333333333333333333333",
    });
    expect(host.sent("POST", `${API}/pulls`)[0]?.body).toMatchObject({
      draft: true,
      head: "justshipped/1.4.0",
      base: "main",
      title: "docs: release notes for Pebble 1.4.0",
    });
    expect(result).toEqual({
      links: [{ label: "Draft pull request", url: "https://github.com/example/pebble/pull/12" }],
      ids: { pull_request: "12", branch: "justshipped/1.4.0", head: OLD_HEAD },
    });
    for (const request of host.requests) {
      expect(request.headers.authorization).toBe("Bearer pebble-test-token");
    }
    expect(logs.join("\n")).not.toContain("pebble-test-token");
  });

  /** The target's own branch and draft from an earlier run; `routes` replaces any of them. */
  const rerun = (data: Record<string, unknown>, routes: Record<string, unknown> = {}) =>
    recorder({
      [`GET ${API}`]: { body: data.repo },
      [`GET ${HEAD_REF}`]: { body: data.headRef },
      [`GET ${USER}`]: { body: data.user },
      [`GET ${HEAD_COMMIT}`]: { body: data.headCommit },
      [`POST ${API}/git/blobs`]: { status: 201, body: data.blob },
      [`POST ${API}/git/trees`]: { status: 201, body: data.changedTree },
      [`POST ${API}/git/commits`]: { status: 201, body: data.newCommit },
      [`PATCH ${REF_UPDATE}`]: { body: data.headRef },
      [`GET ${PULLS}`]: { body: [data.pull] },
      [`PATCH ${API}/pulls/12`]: { body: data.pull },
      ...(routes as Record<string, { body: unknown }>),
    });
  const changedBundle = () => pebbleBundle({ "changelog.md": `${CHANGELOG}- Faster start.\n` });

  it("adds a commit and updates the description on a re-run", async () => {
    const data = await fixture("github");
    const host = rerun(data);
    const dir = await changedBundle();

    const result = await pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, recorded);

    expect(host.calls()).not.toContain(`POST ${API}/pulls`);
    expect(host.calls()).not.toContain(`POST ${API}/git/refs`);
    expect(host.sent("POST", `${API}/git/commits`)[0]?.body).toMatchObject({
      tree: "cccccccccccccccccccccccccccccccccccccccc",
      parents: ["3333333333333333333333333333333333333333"],
    });
    expect(host.sent("PATCH", REF_UPDATE)[0]?.body).toEqual({
      sha: "4444444444444444444444444444444444444444",
      force: false,
    });
    const updates = host.sent("PATCH", `${API}/pulls/12`);
    expect(updates).toHaveLength(1);
    expect(Object.keys(updates[0]?.body as object)).toEqual(["body"]);
    expect(JSON.stringify(updates[0]?.body)).toContain("Faster start.");
    expect(result).toEqual({
      links: [{ label: "Draft pull request", url: "https://github.com/example/pebble/pull/12" }],
      ids: { pull_request: "12", branch: "justshipped/1.4.0", head: NEW_HEAD },
    });
  });

  it("makes no commit when the branch already has the same files", async () => {
    const data = await fixture("github");
    const host = rerun(data, { [`POST ${API}/git/trees`]: { status: 201, body: data.tree } });
    const dir = await pebbleBundle();

    await pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, recorded);

    expect(host.calls().filter((call) => /git\/(commits|refs)/.test(call))).toEqual([
      `GET ${HEAD_COMMIT}`,
    ]);
    expect(host.sent("PATCH", `${API}/pulls/12`)).toHaveLength(1);
    expect(host.calls()).not.toContain(`POST ${API}/pulls`);
  });

  it("leaves a branch alone when no head was recorded, even if its commit carries the trailer", async () => {
    const data = await fixture("github");
    expect((data.headCommit as { message: string }).message).toContain(TRAILER);
    const host = rerun(data);
    const { ctx, logs } = testCtx(host.fetch, env);
    const dir = await changedBundle();

    const result = await pullRequestTarget.publish(ctx, { dir }, settings);

    expect(result).toEqual({ links: [], ids: {}, skipped: SKIPPED.notRecorded });
    expect(host.calls()).toEqual([`GET ${API}`, `GET ${HEAD_REF}`]);
    expect(logs.join("\n")).toMatch(
      /justshipped\/1\.4\.0 already exists and this target has no record of the commit it left there/,
    );
  });

  it("leaves a branch alone that no longer points at the recorded head", async () => {
    const data = await fixture("github");
    const host = rerun(data, { [`GET ${HEAD_REF}`]: { body: data.pushedRef } });
    const { ctx, logs } = testCtx(host.fetch, env);
    const dir = await changedBundle();

    const result = await pullRequestTarget.publish(ctx, { dir }, recorded);

    // What the earlier run recorded is kept, and nothing is sent.
    expect(result).toEqual({ links: [], ids, skipped: SKIPPED.notRecorded });
    expect(host.calls()).toEqual([`GET ${API}`, `GET ${HEAD_REF}`]);
    expect(logs.join("\n")).toMatch(/no longer points at the commit this target recorded/);
  });

  it("does not take a head recorded for another branch", async () => {
    const data = await fixture("github");
    const host = rerun(data);
    const other = pullRequestTarget.settings.parse({
      host: "github",
      repo: "example/pebble",
      existing: { ...ids, branch: "justshipped/1.3.0" },
    });

    await pullRequestTarget.publish(
      testCtx(host.fetch, env).ctx,
      { dir: await changedBundle() },
      other,
    );

    expect(host.calls().filter((call) => WRITES.test(call))).toEqual([]);
  });

  it("records the head it committed even when opening the pull request fails", async () => {
    const data = await fixture("github");
    const host = rerun(data, {
      [`GET ${PULLS}`]: { body: [] },
      [`POST ${API}/pulls`]: { status: 422, body: { message: "Validation Failed" } },
    });
    const dir = await changedBundle();

    const failed = pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, recorded);

    await expect(failed).rejects.toMatchObject({
      name: "PartlyPublishedError",
      made: { links: [], ids: { branch: "justshipped/1.4.0", head: NEW_HEAD } },
    });
    expect(host.sent("PATCH", REF_UPDATE)).toHaveLength(1);
  });

  const pull = (data: Record<string, unknown>, changes: Record<string, unknown>) => ({
    ...(data.pull as object),
    ...changes,
  });

  it.each([
    ["is not a draft", { draft: false }],
    ["another account opened", { user: { login: "someone-else" } }],
    [
      "has another head",
      {
        head: {
          ref: "justshipped/1.4.0",
          sha: "5555555555555555555555555555555555555555",
          repo: { full_name: "example/pebble" },
        },
      },
    ],
  ])("does not update an open pull request that %s, and opens no other", async (_, changes) => {
    const data = await fixture("github");
    const host = rerun(data, { [`GET ${PULLS}`]: { body: [pull(data, changes)] } });
    const { ctx, logs } = testCtx(host.fetch, env);
    const dir = await changedBundle();

    const result = await pullRequestTarget.publish(ctx, { dir }, recorded);

    expect(result).toEqual({ links: [], ids, skipped: SKIPPED.notOwn });
    expect(host.calls().filter((call) => WRITES.test(call))).toEqual([]);
    expect(logs.join("\n")).toMatch(/not a draft this target opened/);
  });

  it("does not count a pull request whose head repository is not named as its own", async () => {
    const data = await fixture("github");
    const orphan = pull(data, {
      head: {
        ref: "justshipped/1.4.0",
        sha: "3333333333333333333333333333333333333333",
        repo: null,
      },
    });
    const host = rerun(data, {
      [`GET ${PULLS}`]: { body: [orphan] },
      [`POST ${API}/pulls`]: { status: 201, body: data.pull },
    });

    await pullRequestTarget.publish(
      testCtx(host.fetch, env).ctx,
      { dir: await changedBundle() },
      recorded,
    );

    expect(host.calls()).not.toContain(`PATCH ${API}/pulls/12`);
  });

  it("takes the account from its own commit when the token cannot read its user", async () => {
    const data = await fixture("github");
    const bot = pull(data, { user: { login: "github-actions[bot]" } });
    const host = rerun(data, {
      [`GET ${USER}`]: { status: 403, body: { message: "Resource not accessible by integration" } },
      [`GET ${API}/commits/4444444444444444444444444444444444444444`]: {
        body: data.headCommitAuthor,
      },
      [`GET ${PULLS}`]: { body: [bot] },
    });

    const result = await pullRequestTarget.publish(
      testCtx(host.fetch, env).ctx,
      { dir: await changedBundle() },
      recorded,
    );

    expect(host.sent("PATCH", REF_UPDATE)).toHaveLength(1);
    expect(host.sent("PATCH", `${API}/pulls/12`)).toHaveLength(1);
    expect(result.links).toEqual([
      { label: "Draft pull request", url: "https://github.com/example/pebble/pull/12" },
    ]);
  });

  it("updates no pull request when the token cannot read its user and makes no commit", async () => {
    const data = await fixture("github");
    const other = pull(data, { user: { login: "someone-else" } });
    const host = rerun(data, {
      [`GET ${USER}`]: { status: 403, body: { message: "Resource not accessible by integration" } },
      [`POST ${API}/git/trees`]: { status: 201, body: data.tree },
      [`GET ${PULLS}`]: { body: [other] },
    });
    const { ctx, logs } = testCtx(host.fetch, env);

    const result = await pullRequestTarget.publish(ctx, { dir: await pebbleBundle() }, recorded);

    // A refusal keeps every id the earlier run recorded, its pull request included.
    expect(result).toEqual({ links: [], ids, skipped: SKIPPED.unknownAccount });
    expect(host.calls().filter((call) => /\/commits\//.test(call) && !/git\//.test(call))).toEqual(
      [],
    );
    expect(host.calls()).not.toContain(`PATCH ${API}/pulls/12`);
    expect(host.calls()).not.toContain(`POST ${API}/pulls`);
    expect(logs.join("\n")).toMatch(/does not say which account the token belongs to/);
  });

  it("labels the pull request a draft only when the host says it is one", async () => {
    const data = await fixture("github");
    const host = recorder({
      [`GET ${API}`]: { body: data.repo },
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
      [`POST ${API}/pulls`]: { status: 201, body: pull(data, { draft: false }) },
    });
    const { ctx, logs } = testCtx(host.fetch, env);

    const result = await pullRequestTarget.publish(ctx, { dir: await pebbleBundle() }, settings);

    expect(result.links).toEqual([
      { label: "Pull request", url: "https://github.com/example/pebble/pull/12" },
    ]);
    expect(logs.join("\n")).toMatch(/not a draft/);
  });

  it("leaves the branch where it was when its own commit shows another account's pull request", async () => {
    const data = await fixture("github");
    const other = pull(data, { user: { login: "someone-else" } });
    const host = rerun(data, {
      [`GET ${USER}`]: { status: 403, body: { message: "Resource not accessible by integration" } },
      [`GET ${API}/commits/4444444444444444444444444444444444444444`]: {
        body: data.headCommitAuthor,
      },
      [`GET ${PULLS}`]: { body: [other] },
    });
    const { ctx, logs } = testCtx(host.fetch, env);

    const result = await pullRequestTarget.publish(ctx, { dir: await changedBundle() }, recorded);

    expect(result).toEqual({ links: [], ids, skipped: SKIPPED.notOwn });
    // The commit is checked before any ref points at it, and then left unreferenced.
    expect(host.calls()).toContain(`GET ${API}/commits/4444444444444444444444444444444444444444`);
    expect(host.sent("PATCH", REF_UPDATE)).toEqual([]);
    expect(host.calls()).not.toContain(`POST ${API}/git/refs`);
    expect(host.calls()).not.toContain(`PATCH ${API}/pulls/12`);
    expect(host.calls()).not.toContain(`POST ${API}/pulls`);
    expect(logs.join("\n")).toMatch(/not a draft this target opened/);
  });
});
