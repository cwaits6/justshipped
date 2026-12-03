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
import { pullRequestTarget } from "../index";

const API = "https://git.pebble.example.com/api/v1/repos/example/pebble";
const BRANCH = `${API}/branches/justshipped/1.4.0`;
const file = (name: string, ref: string) => `${API}/contents/releases/1.4.0/${name}?ref=${ref}`;
const pulls = (page: number) => `${API}/pulls?state=open&page=${page}&limit=50`;
const settings = pullRequestTarget.settings.parse({
  host: "gitea",
  repo: "example/pebble",
  api_url: "https://git.pebble.example.com/api/v1/",
});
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
      message: "docs: release notes for Pebble 1.4.0",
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
      ids: { pull_request: "12", branch: "justshipped/1.4.0" },
    });
    for (const request of host.requests) {
      expect(request.headers.authorization).toBe("token pebble-test-token");
    }
    expect(logs.join("\n")).not.toContain("pebble-test-token");
  });

  it("commits only changed files and updates the description on a re-run", async () => {
    const data = await fixture("gitea");
    const ref = "justshipped%2F1.4.0";
    const host = recorder({
      [`GET ${API}`]: { body: data.repo },
      [`GET ${BRANCH}`]: { body: data.branch },
      [`GET ${file("changelog.md", ref)}`]: { body: { sha: blobSha(CHANGELOG) } },
      [`GET ${file("release.json", ref)}`]: { body: { sha: blobSha(releaseJson()) } },
      [`POST ${API}/contents`]: { status: 201, body: data.commit },
      [`GET ${pulls(1)}`]: { body: [data.otherPull, data.pull] },
      [`PATCH ${API}/pulls/12`]: { status: 201, body: data.pull },
    });
    const changed = `${CHANGELOG}- Faster start.\n`;
    const dir = await pebbleBundle({ "changelog.md": changed });

    await pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, settings);

    expect(host.calls()).not.toContain(`POST ${API}/pulls`);
    expect(host.sent("POST", `${API}/contents`)[0]?.body).toEqual({
      branch: "justshipped/1.4.0",
      message: "docs: release notes for Pebble 1.4.0",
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
  });

  it("finds its own pull request when the repo setting differs in case", async () => {
    const data = await fixture("gitea");
    const api = "https://git.pebble.example.com/api/v1/repos/Example/Pebble";
    const ref = "justshipped%2F1.4.0";
    const host = recorder({
      [`GET ${api}`]: { body: data.repo },
      [`GET ${api}/branches/justshipped/1.4.0`]: { body: data.branch },
      [`GET ${api}/contents/releases/1.4.0/changelog.md?ref=${ref}`]: {
        body: { sha: blobSha(CHANGELOG) },
      },
      [`GET ${api}/contents/releases/1.4.0/release.json?ref=${ref}`]: {
        body: { sha: blobSha(releaseJson()) },
      },
      [`GET ${api}/pulls?state=open&page=1&limit=50`]: { body: [data.pull] },
      [`PATCH ${api}/pulls/12`]: { status: 201, body: data.pull },
    });
    const dir = await pebbleBundle();
    const upper = pullRequestTarget.settings.parse({ ...settings, repo: "Example/Pebble" });

    await pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, upper);

    expect(host.calls()).not.toContain(`POST ${api}/pulls`);
    expect(host.sent("PATCH", `${api}/pulls/12`)).toHaveLength(1);
  });

  it("makes no commit when the branch already has the same files", async () => {
    const data = await fixture("gitea");
    const ref = "justshipped%2F1.4.0";
    const host = recorder({
      [`GET ${API}`]: { body: data.repo },
      [`GET ${BRANCH}`]: { body: data.branch },
      [`GET ${file("changelog.md", ref)}`]: { body: { sha: blobSha(CHANGELOG) } },
      [`GET ${file("release.json", ref)}`]: { body: { sha: blobSha(releaseJson()) } },
      [`GET ${pulls(1)}`]: { body: [data.pull] },
      [`PATCH ${API}/pulls/12`]: { status: 201, body: data.pull },
    });
    const dir = await pebbleBundle();

    await pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, settings);

    expect(host.calls().filter((call) => call.startsWith("POST"))).toEqual([]);
    expect(host.sent("PATCH", `${API}/pulls/12`)).toHaveLength(1);
  });
});
