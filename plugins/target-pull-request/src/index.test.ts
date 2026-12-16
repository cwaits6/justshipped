// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { ReleaseBundle } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import {
  b64,
  cleanBundles,
  fixture,
  pebbleBundle,
  recorder,
  releaseJson,
  testCtx,
} from "./__fixtures__/harness";
import { pullRequestTarget, sendPullRequest } from "./index";

const parse = (settings: Record<string, unknown>) =>
  pullRequestTarget.settings.parse({ host: "github", repo: "example/pebble", ...settings });
const env = { GITHUB_TOKEN: "pebble-test-token" };

afterEach(cleanBundles);

describe("pullRequestTarget", () => {
  it("is a target that only makes drafts", () => {
    expect(pullRequestTarget.id).toBe("pull-request");
    expect(pullRequestTarget.kind).toBe("target");
    expect(pullRequestTarget.capabilities).toEqual({
      drafts: true,
      approval: false,
      media: "none",
      channels: [],
    });
  });

  it("has defaults for the branch and the bundle folder, and no draft switch", () => {
    expect(parse({})).toEqual({
      host: "github",
      repo: "example/pebble",
      branch: "justshipped/{version}",
      bundle_dir: "releases/{version}",
      existing: {},
    });
    expect(Object.keys(pullRequestTarget.settings.shape)).not.toContain("draft");
    expect(() => parse({ host: "elsewhere" })).toThrow();
    expect(() => parse({ repo: "pebble" })).toThrow();
    expect(() => parse({ token_env: "not a name" })).toThrow();
    expect(() => parse({ api_url: "file:///etc" })).toThrow();
    // The token goes to api_url, so it must be https and carry nothing but a path.
    expect(() => parse({ api_url: "http://git.pebble.example.com/api/v1" })).toThrow();
    expect(() => parse({ api_url: "https://user:pass@git.pebble.example.com/api/v1" })).toThrow();
    expect(() => parse({ api_url: "https://git.pebble.example.com/api/v1?x=" })).toThrow();
    expect(() => parse({ api_url: "https://git.pebble.example.com/api/v1#x" })).toThrow();
    // Refused as a settings issue, not thrown from inside the check.
    for (const api_url of [
      "not-a-url",
      "https://git.pebble.example.com/api/v1?",
      "https://git.pebble.example.com/api/v1#",
    ]) {
      const result = pullRequestTarget.settings.safeParse({ repo: "example/pebble", api_url });
      expect(result.success).toBe(false);
    }
    expect(parse({ api_url: "https://git.pebble.example.com/api/v1" }).api_url).toBe(
      "https://git.pebble.example.com/api/v1",
    );
    for (const repo of ["../pebble", "example/..", "./pebble", "example/pebble/.."]) {
      expect(() => parse({ repo })).toThrow();
    }
  });

  it("takes a one-line title and a description that replace the release notes' own", () => {
    expect(
      parse({ title: "docs: update the docs for Pebble 1.4.0", body: "Edits." }),
    ).toMatchObject({ title: "docs: update the docs for Pebble 1.4.0", body: "Edits." });
    expect(() => parse({ title: "docs: one\ntwo" })).toThrow();
    expect(() => parse({ title: "x".repeat(201) })).toThrow();
    expect(() => parse({ body: "" })).toThrow();
  });

  it("plans without a request or a token", async () => {
    const host = recorder({});
    const dir = await pebbleBundle();
    const plan = await pullRequestTarget.plan(
      testCtx(host.fetch).ctx,
      { dir },
      parse({ copy: { "changelog.md": "docs/changelog/{version}.md" } }),
    );
    expect(host.requests).toEqual([]);
    expect(plan.summary).toBe(
      "Draft pull request on GitHub example/pebble: justshipped/1.4.0 into the default branch",
    );
    expect(plan.actions).toContain("Write docs/changelog/1.4.0.md");
    expect(plan.actions.at(-1)).toMatch(/draft pull request/);
  });

  it.each([
    [{ "changelog.md": "../../outside.md" }],
    [{ "changelog.md": "/etc/outside.md" }],
    [{ "../release.json": "docs/release.json" }],
  ])("refuses the copy entry %j before any request", async (copy) => {
    const host = recorder({});
    const dir = await pebbleBundle();
    const { ctx } = testCtx(host.fetch, env);
    await expect(pullRequestTarget.publish(ctx, { dir }, parse({ copy }))).rejects.toThrow(
      /Refusing/,
    );
    await expect(pullRequestTarget.plan(ctx, { dir }, parse({ copy }))).rejects.toThrow(/Refusing/);
    expect(host.requests).toEqual([]);
  });

  it("names the missing token variable and sends nothing", async () => {
    const host = recorder({});
    const dir = await pebbleBundle();
    const settings = parse({ token_env: "PEBBLE_SITE_TOKEN" });
    for (const value of [{}, { PEBBLE_SITE_TOKEN: "" }]) {
      await expect(
        pullRequestTarget.publish(testCtx(host.fetch, value).ctx, { dir }, settings),
      ).rejects.toThrow(/PEBBLE_SITE_TOKEN/);
    }
    expect(host.requests).toEqual([]);
  });

  it("needs api_url for Gitea and refuses an unusable branch", async () => {
    const host = recorder({});
    const dir = await pebbleBundle();
    const { ctx } = testCtx(host.fetch, env);
    await expect(pullRequestTarget.publish(ctx, { dir }, parse({ host: "gitea" }))).rejects.toThrow(
      /api_url/,
    );
    await expect(
      pullRequestTarget.publish(ctx, { dir }, parse({ branch: "notes/../{version}" })),
    ).rejects.toThrow(/branch name/);
    await expect(
      pullRequestTarget.publish(ctx, { dir }, parse({ base: "justshipped/1.4.0" })),
    ).rejects.toThrow(/both/);
    expect(host.requests).toEqual([]);
  });

  it("uses the configured base and keeps the token out of errors", async () => {
    const data = await fixture("github");
    const api = "https://api.github.com/repos/example/pebble";
    const host = recorder({
      [`GET ${api}`]: { body: data.repo },
      [`GET ${api}/git/ref/heads/justshipped/1.4.0`]: { status: 404, body: {} },
      [`GET ${api}/git/ref/heads/site`]: { body: data.baseRef },
      [`GET ${api}/git/commits/1111111111111111111111111111111111111111`]: {
        status: 403,
        body: { message: "Resource not accessible\nby integration" },
      },
    });
    const dir = await pebbleBundle();
    const { ctx, logs } = testCtx(host.fetch, env);
    const error = await pullRequestTarget
      .publish(ctx, { dir }, parse({ base: "site" }))
      .catch((caught: unknown) => caught);
    expect(String(error)).toContain(
      `GitHub answered 403 for GET ${api}/git/commits/1111111111111111111111111111111111111111: Resource not accessible by integration`,
    );
    expect(String(error)).not.toContain("pebble-test-token");
    expect(logs.join("\n")).not.toContain("pebble-test-token");
    expect(host.calls()).not.toContain(`GET ${api}/git/ref/heads/main`);
  });

  it("never commits to the default branch, even with another base", async () => {
    const data = await fixture("github");
    const api = "https://api.github.com/repos/example/pebble";
    const host = recorder({ [`GET ${api}`]: { body: data.repo } });
    const dir = await pebbleBundle();
    const { ctx } = testCtx(host.fetch, env);
    await expect(
      pullRequestTarget.publish(ctx, { dir }, parse({ base: "site", branch: "main" })),
    ).rejects.toThrow(/default branch/);
    await expect(
      pullRequestTarget.publish(ctx, { dir }, parse({ branch: "main" })),
    ).rejects.toThrow(/default branch/);
    expect(host.calls()).toEqual([`GET ${api}`, `GET ${api}`]);
  });

  it("opens nothing when the base already has the files", async () => {
    const data = await fixture("github");
    const api = "https://api.github.com/repos/example/pebble";
    const host = recorder({
      [`GET ${api}`]: { body: data.repo },
      [`GET ${api}/git/ref/heads/justshipped/1.4.0`]: { status: 404, body: {} },
      [`GET ${api}/git/ref/heads/main`]: { body: data.baseRef },
      [`GET ${api}/git/commits/1111111111111111111111111111111111111111`]: {
        body: data.baseCommit,
      },
      [`POST ${api}/git/blobs`]: { status: 201, body: data.blob },
      [`POST ${api}/git/trees`]: { status: 201, body: { sha: "a".repeat(40) } },
    });
    const dir = await pebbleBundle();
    const result = await pullRequestTarget.publish(
      testCtx(host.fetch, env).ctx,
      { dir },
      parse({}),
    );
    expect(result).toEqual({ links: [], ids: {} });
  });

  it("keeps hidden changes out of the description and the commit", async () => {
    const data = await fixture("github");
    const api = "https://api.github.com/repos/example/pebble-site";
    const host = recorder({
      [`GET ${api}`]: { body: data.repo },
      [`GET ${api}/git/ref/heads/justshipped/1.4.0`]: { status: 404, body: {} },
      [`GET ${api}/git/ref/heads/main`]: { body: data.baseRef },
      [`GET ${api}/git/commits/1111111111111111111111111111111111111111`]: {
        body: data.baseCommit,
      },
      [`POST ${api}/git/blobs`]: { status: 201, body: data.blob },
      [`POST ${api}/git/trees`]: { status: 201, body: data.tree },
      [`POST ${api}/git/commits`]: { status: 201, body: data.commit },
      [`POST ${api}/git/refs`]: { status: 201, body: data.headRef },
      [`GET ${api}/pulls?state=open&head=example%3Ajustshipped%2F1.4.0&base=main`]: { body: [] },
      [`POST ${api}/pulls`]: { status: 201, body: data.pull },
    });
    const { changes } = JSON.parse(releaseJson()) as { changes: Record<string, unknown>[] };
    const [shown] = changes;
    const hidden = (id: string, title: string, flags: Record<string, unknown>) => ({
      ...shown,
      id,
      title,
      classification: { ...(shown?.classification as object), ...flags },
    });
    const dir = await pebbleBundle(
      {},
      {
        changes: [
          shown,
          hidden("commit:9a8b7c6", "fix(auth): token refresh check PEBBLE-SEC-1", {
            security: true,
          }),
          hidden("commit:6c7b8a9", "feat: Pebble Pro subscriptions", {
            embargoed: true,
            excluded: true,
          }),
        ],
      },
    );
    const settings = parse({
      repo: "example/pebble-site",
      copy: { "changelog.md": "content/changelog/{version}.md" },
    });

    await pullRequestTarget.publish(testCtx(host.fetch, env).ctx, { dir }, settings);

    const sent = JSON.stringify(host.requests.map((request) => request.body));
    const blobs = host.sent("POST", `${api}/git/blobs`);
    expect(blobs).toHaveLength(1);
    const [upload] = blobs;
    if (upload === undefined) throw new Error("no blob sent");
    const blob = Buffer.from((upload.body as { content: string }).content, "base64").toString();
    expect(blob).not.toBe("");
    expect(blob).not.toContain("PEBBLE-SEC-1");
    expect(blob).not.toContain("Pebble Pro subscriptions");
    expect(JSON.stringify(host.sent("POST", `${api}/pulls`)[0]?.body)).toContain(
      "Streak reminders follow your time zone",
    );
    expect(sent).not.toContain("PEBBLE-SEC-1");
    expect(sent).not.toContain("Pebble Pro subscriptions");
  });
});

describe("sendPullRequest", () => {
  it("builds the files from the base branch, then commits them as a draft pull request", async () => {
    const data = await fixture("github");
    const api = "https://api.github.com/repos/example/pebble";
    const host = recorder({
      [`GET ${api}`]: { body: data.repo },
      [`GET ${api}/contents/docs/changelog.md?ref=main`]: {
        body: { type: "file", encoding: "base64", content: b64("# Changelog\n") },
      },
      [`GET ${api}/git/ref/heads/notes/1.4.0`]: { status: 404, body: {} },
      [`GET ${api}/git/ref/heads/main`]: { body: data.baseRef },
      [`GET ${api}/git/commits/1111111111111111111111111111111111111111`]: {
        body: data.baseCommit,
      },
      [`POST ${api}/git/blobs`]: { status: 201, body: data.blob },
      [`POST ${api}/git/trees`]: { status: 201, body: data.tree },
      [`POST ${api}/git/commits`]: { status: 201, body: data.commit },
      [`POST ${api}/git/refs`]: { status: 201, body: data.headRef },
      [`GET ${api}/pulls?state=open&head=example%3Anotes%2F1.4.0&base=main`]: { body: [] },
      [`POST ${api}/pulls`]: { status: 201, body: data.pull },
    });
    const bundle = ReleaseBundle.parse(JSON.parse(releaseJson()));
    const read: string[] = [];
    const result = await sendPullRequest(
      testCtx(host.fetch, env).ctx,
      { host: "github", repo: "example/pebble", existing: {} },
      {
        bundle,
        branch: "notes/1.4.0",
        title: "docs: changelog entry for Pebble 1.4.0",
        body: "The entry.",
        files: async (readFile) => {
          const bytes = await readFile("docs/changelog.md");
          const text = new TextDecoder().decode(bytes);
          read.push(text);
          return [
            { path: "docs/changelog.md", bytes: new TextEncoder().encode(`${text}\n## 1.4.0\n`) },
          ];
        },
      },
    );
    expect(read).toEqual(["# Changelog\n"]);
    const [blob] = host.sent("POST", `${api}/git/blobs`);
    expect(
      Buffer.from(
        ((blob as { body: unknown }).body as { content: string }).content,
        "base64",
      ).toString(),
    ).toBe("# Changelog\n\n## 1.4.0\n");
    expect(host.sent("POST", `${api}/pulls`)[0]?.body).toMatchObject({
      draft: true,
      head: "notes/1.4.0",
      title: "docs: changelog entry for Pebble 1.4.0",
    });
    expect(result.links).toEqual([expect.objectContaining({ label: "Draft pull request" })]);
    expect(result.ids).toMatchObject({ branch: "notes/1.4.0" });
  });

  it("refuses a branch name that is not usable before any request", async () => {
    const host = recorder({});
    const bundle = ReleaseBundle.parse(JSON.parse(releaseJson()));
    await expect(
      sendPullRequest(
        testCtx(host.fetch, env).ctx,
        { host: "github", repo: "example/pebble", existing: {} },
        { bundle, branch: "notes/../x", title: "t", body: "b", files: [] },
      ),
    ).rejects.toThrow(/branch name/);
    expect(host.requests).toEqual([]);
  });
});
