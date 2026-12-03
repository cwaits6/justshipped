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
import { pullRequestTarget } from "../index";

const API = "https://api.github.com/repos/example/pebble";
const HEAD_REF = `${API}/git/ref/heads/justshipped/1.4.0`;
const PULLS = `${API}/pulls?state=open&head=example%3Ajustshipped%2F1.4.0&base=main`;
const settings = pullRequestTarget.settings.parse({ host: "github", repo: "example/pebble" });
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
    expect(host.sent("POST", `${API}/git/commits`)[0]?.body).toMatchObject({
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
      ids: { pull_request: "12", branch: "justshipped/1.4.0" },
    });
    for (const request of host.requests) {
      expect(request.headers.authorization).toBe("Bearer pebble-test-token");
    }
    expect(logs.join("\n")).not.toContain("pebble-test-token");
  });

  it("adds a commit and updates the description on a re-run", async () => {
    const data = await fixture("github");
    const host = recorder({
      [`GET ${API}`]: { body: data.repo },
      [`GET ${HEAD_REF}`]: { body: data.headRef },
      [`GET ${API}/git/commits/3333333333333333333333333333333333333333`]: {
        body: data.headCommit,
      },
      [`POST ${API}/git/blobs`]: { status: 201, body: data.blob },
      [`POST ${API}/git/trees`]: { status: 201, body: data.changedTree },
      [`POST ${API}/git/commits`]: { status: 201, body: data.commit },
      [`PATCH ${HEAD_REF.replace("/git/ref/", "/git/refs/")}`]: { body: data.headRef },
      [`GET ${PULLS}`]: { body: [data.pull] },
      [`PATCH ${API}/pulls/12`]: { body: data.pull },
    });
    const dir = await pebbleBundle({ "changelog.md": `${CHANGELOG}- Faster start.\n` });

    const result = await pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, settings);

    expect(host.calls()).not.toContain(`POST ${API}/pulls`);
    expect(host.calls()).not.toContain(`POST ${API}/git/refs`);
    expect(host.sent("POST", `${API}/git/commits`)[0]?.body).toMatchObject({
      tree: "cccccccccccccccccccccccccccccccccccccccc",
      parents: ["3333333333333333333333333333333333333333"],
    });
    expect(host.sent("PATCH", `${API}/git/refs/heads/justshipped/1.4.0`)[0]?.body).toEqual({
      sha: "3333333333333333333333333333333333333333",
      force: false,
    });
    const updates = host.sent("PATCH", `${API}/pulls/12`);
    expect(updates).toHaveLength(1);
    expect(Object.keys(updates[0]?.body as object)).toEqual(["body"]);
    expect(JSON.stringify(updates[0]?.body)).toContain("Faster start.");
    expect(result.ids.pull_request).toBe("12");
  });

  it("makes no commit when the branch already has the same files", async () => {
    const data = await fixture("github");
    const host = recorder({
      [`GET ${API}`]: { body: data.repo },
      [`GET ${HEAD_REF}`]: { body: data.headRef },
      [`GET ${API}/git/commits/3333333333333333333333333333333333333333`]: {
        body: data.headCommit,
      },
      [`POST ${API}/git/blobs`]: { status: 201, body: data.blob },
      [`POST ${API}/git/trees`]: { status: 201, body: data.tree },
      [`GET ${PULLS}`]: { body: [data.pull] },
      [`PATCH ${API}/pulls/12`]: { body: data.pull },
    });
    const dir = await pebbleBundle();

    await pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, settings);

    expect(host.calls().filter((call) => /git\/(commits|refs)/.test(call))).toEqual([
      `GET ${API}/git/commits/3333333333333333333333333333333333333333`,
    ]);
    expect(host.sent("PATCH", `${API}/pulls/12`)).toHaveLength(1);
    expect(host.calls()).not.toContain(`POST ${API}/pulls`);
  });
});
