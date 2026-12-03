// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundle, zipBundle } from "@justshipped/core";
import type { Ctx, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { githubReleaseTarget } from "./index";

const START = "<!-- justshipped:start -->";
const END = "<!-- justshipped:end -->";
const TOKEN = "pebble-test-token-value";
const ASSET = "Pebble-1.4.0-bundle.zip";
const TOOL_NOTES =
  "## [1.4.0](https://github.com/example/pebble/compare/v1.3.0...v1.4.0)\n\n### Features\n\n* streak reminders ([#12](https://github.com/example/pebble/issues/12))";

const pebble: ReleaseBundle = {
  schemaVersion: 1,
  app: "Pebble",
  version: "1.4.0",
  prerelease: false,
  languages: ["en"],
  range: { from: "v1.3.0", to: "v1.4.0" },
  generatedAt: "2026-11-30T12:00:00.000Z",
  generator: { name: "justshipped", version: "0.0.0" },
  model: null,
  changes: [
    {
      id: "pr:github:12",
      source: "github",
      title: "feat: streak reminders",
      labels: [],
      paths: [],
      author: "river",
      breaking: false,
      linked: [],
      hints: { prNumbers: [], ticketRefs: [] },
      classification: {
        audience: "public",
        kind: "new",
        importance: 3,
        decidedBy: "rule",
        reason: "A feature.",
        security: false,
        embargoed: false,
        excluded: false,
      },
      folded: false,
    },
  ],
  items: [],
  genericLine: null,
  securityLine: null,
  outputs: { changelog: { path: "changelog.md" }, social: [], images: [] },
  fileHashes: {},
  overrides: [],
};

function changelog(line: string): string {
  return `---\napp: Pebble\nversion: 1.4.0\n---\n\n## New\n\n- ${line}\n`;
}

interface Recorded {
  method: string;
  url: string;
  auth: string | null;
  json?: unknown;
  bytes?: Uint8Array;
}

/** An in-memory GitHub holding at most one release; every request is recorded. */
function fakeGitHub(initial: { body: string | null } | null) {
  const calls: Recorded[] = [];
  let nextAssetId = 100;
  const release =
    initial === null
      ? null
      : {
          id: 7,
          html_url: "https://github.com/example/pebble/releases/tag/v1.4.0",
          upload_url:
            "https://uploads.github.com/repos/example/pebble/releases/7/assets{?name,label}",
          body: initial.body,
          draft: false,
          prerelease: false,
          assets: [] as { id: number; name: string }[],
        };
  const reply = (status: number, value?: unknown) =>
    new Response(value === undefined ? null : JSON.stringify(value), { status });

  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const call: Recorded = {
      method,
      url: url.toString(),
      auth: new Headers(init.headers).get("authorization"),
    };
    if (typeof init.body === "string") call.json = JSON.parse(init.body);
    else if (init.body instanceof Uint8Array) call.bytes = init.body;
    calls.push(call);

    const route = `${method} ${url.host}${url.pathname}`;
    if (route === "GET api.github.com/repos/example/pebble/releases/tags/v1.4.0") {
      if (release === null) return reply(404, { message: "Not Found" });
      // The embedded list is not trusted to be complete; only the first page is shown here.
      return reply(200, { ...release, assets: release.assets.slice(0, 100) });
    }
    if (release !== null && route === "GET api.github.com/repos/example/pebble/releases/7/assets") {
      const perPage = Number(url.searchParams.get("per_page") ?? 30);
      const page = Number(url.searchParams.get("page") ?? 1);
      return reply(200, release.assets.slice((page - 1) * perPage, page * perPage));
    }
    if (release !== null && route === "PATCH api.github.com/repos/example/pebble/releases/7") {
      // Only the body is editable here; the plugin must never send anything else.
      const patch = call.json as { body?: unknown };
      if (typeof patch.body === "string") release.body = patch.body;
      return reply(200, release);
    }
    const asset = /^DELETE api\.github\.com\/repos\/example\/pebble\/releases\/assets\/(\d+)$/.exec(
      route,
    );
    if (release !== null && asset) {
      release.assets = release.assets.filter((a) => a.id !== Number(asset[1]));
      return reply(204);
    }
    if (
      release !== null &&
      route === "POST uploads.github.com/repos/example/pebble/releases/7/assets"
    ) {
      const name = url.searchParams.get("name") ?? "";
      if (release.assets.some((a) => a.name === name)) return reply(422, { message: "exists" });
      const created = { id: nextAssetId++, name };
      release.assets.push(created);
      return reply(201, created);
    }
    return reply(500, { message: `unexpected ${route}` });
  }) as typeof globalThis.fetch;

  return { fetch, calls, release };
}

let root: string;
let dir: string;
const logged: string[] = [];

function ctxFor(
  fetch: typeof globalThis.fetch,
  env: Record<string, string> = { GITHUB_TOKEN: TOKEN },
): Ctx {
  const log = (message: string) => void logged.push(message);
  return {
    logger: { debug: log, info: log, warn: log, error: log },
    fetch,
    env: (name) => env[name],
    cwd: root,
    signal: new AbortController().signal,
  };
}

function settings(overrides: Record<string, unknown> = {}) {
  return githubReleaseTarget.settings.parse({ repo: "example/pebble", ...overrides });
}

async function writePebble(line: string): Promise<void> {
  await writeBundle(dir, pebble, {
    "changelog.md": changelog(line),
    "social/x.md": "Pebble 1.4.0 is out.\n",
  });
}

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

/** No request may create a release or touch its draft, prerelease, tag or latest state. */
function expectNeverCreatesOrPublishes(calls: readonly Recorded[]): void {
  for (const call of calls) {
    const path = new URL(call.url).pathname;
    expect(call.method === "POST" && /\/releases\/?$/.test(path)).toBe(false);
    expect(["GET", "PATCH", "DELETE", "POST"]).toContain(call.method);
    if (call.method === "PATCH") expect(Object.keys(call.json as object)).toEqual(["body"]);
    if (call.json !== undefined) {
      for (const key of ["draft", "prerelease", "tag_name", "make_latest", "target_commitish"]) {
        expect(call.json).not.toHaveProperty(key);
      }
    }
    if (call.method === "POST") {
      expect(path).toBe("/repos/example/pebble/releases/7/assets");
      expect(call.bytes).toBeInstanceOf(Uint8Array);
    }
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-target-release-"));
  dir = join(root, "1.4.0");
  logged.length = 0;
  await writePebble("Streak reminders arrive on time.");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("githubReleaseTarget", () => {
  it("declares its id and capabilities", () => {
    expect(githubReleaseTarget.id).toBe("github-release");
    expect(githubReleaseTarget.capabilities).toEqual({
      drafts: false,
      approval: false,
      media: "upload",
      channels: [],
    });
    expect(settings()).toMatchObject({
      token_env: "GITHUB_TOKEN",
      api_url: "https://api.github.com",
      attach_zip: true,
      mode: "merge",
    });
  });

  it("first run: writes the body and uploads the zip", async () => {
    const github = fakeGitHub({ body: "" });
    const result = await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings());

    expect(github.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "GET /repos/example/pebble/releases/tags/v1.4.0",
      "PATCH /repos/example/pebble/releases/7",
      "GET /repos/example/pebble/releases/7/assets",
      "POST /repos/example/pebble/releases/7/assets",
    ]);
    const body = github.release?.body ?? "";
    expect(count(body, START)).toBe(1);
    expect(count(body, END)).toBe(1);
    expect(body).toContain("- Streak reminders arrive on time.");
    expect(body).not.toContain("app: Pebble");
    expect(body).toContain("Thanks to river.");
    expect(body).toContain("Release notes by [Just Shipped](");
    expect(github.release?.assets).toEqual([{ id: 100, name: ASSET }]);
    expect(github.calls[3]?.url).toContain(`name=${ASSET}`);
    expect(
      Buffer.from(github.calls[3]?.bytes as Uint8Array).equals(Buffer.from(await zipBundle(dir))),
    ).toBe(true);
    expect(result).toEqual({
      links: [{ label: "Release", url: "https://github.com/example/pebble/releases/tag/v1.4.0" }],
      ids: { release: "7", asset: "100" },
    });
    expect(github.calls.every((c) => c.auth === `Bearer ${TOKEN}`)).toBe(true);
    expectNeverCreatesOrPublishes(github.calls);
  });

  it("re-run: replaces the marked body and the asset, duplicating neither", async () => {
    const github = fakeGitHub({ body: "" });
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings());
    await writePebble("Reminders now follow your time zone.");
    const first = github.calls.length;
    const result = await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings());

    const body = github.release?.body ?? "";
    expect(count(body, START)).toBe(1);
    expect(count(body, END)).toBe(1);
    expect(body).toContain("Reminders now follow your time zone.");
    expect(body).not.toContain("Streak reminders arrive on time.");
    expect(github.release?.assets).toEqual([{ id: 101, name: ASSET }]);
    expect(github.calls.slice(first).map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "GET /repos/example/pebble/releases/tags/v1.4.0",
      "PATCH /repos/example/pebble/releases/7",
      "GET /repos/example/pebble/releases/7/assets",
      "DELETE /repos/example/pebble/releases/assets/100",
      "POST /repos/example/pebble/releases/7/assets",
    ]);
    expect(result.ids).toEqual({ release: "7", asset: "101" });
    expectNeverCreatesOrPublishes(github.calls);
  });

  it("merge mode keeps a release tool's notes across runs", async () => {
    const github = fakeGitHub({ body: TOOL_NOTES });
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings());
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings());

    const body = github.release?.body ?? "";
    expect(body.startsWith(`${TOOL_NOTES}\n\n${START}\n`)).toBe(true);
    expect(body.endsWith(END)).toBe(true);
    expect(count(body, START)).toBe(1);
    expect(count(body, END)).toBe(1);
    expect(github.release?.assets).toHaveLength(1);
    expectNeverCreatesOrPublishes(github.calls);
  });

  it("replace mode writes only our body", async () => {
    const github = fakeGitHub({ body: TOOL_NOTES });
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings({ mode: "replace" }));

    const body = github.release?.body ?? "";
    expect(body.startsWith(START)).toBe(true);
    expect(body).not.toContain("### Features");
    expectNeverCreatesOrPublishes(github.calls);
  });

  it("leaves the release's draft and prerelease state untouched", async () => {
    const github = fakeGitHub({ body: TOOL_NOTES });
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings());
    expect(github.release).toMatchObject({ draft: false, prerelease: false });
  });

  it("a missing release is an error and nothing is created", async () => {
    const github = fakeGitHub(null);
    await expect(
      githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings()),
    ).rejects.toThrow(
      'No published release for tag "v1.4.0" in example/pebble. Publish the release first; Just Shipped never creates one.',
    );
    expect(github.calls.map((c) => c.method)).toEqual(["GET"]);
    expectNeverCreatesOrPublishes(github.calls);
  });

  it("skips the asset when attach_zip is off, and honors tag and credits settings", async () => {
    const github = fakeGitHub({ body: "" });
    const result = await githubReleaseTarget.publish(
      ctxFor(github.fetch),
      { dir },
      settings({ attach_zip: false, tag: "v1.4.0", credits: false }),
    );
    expect(github.calls.map((c) => c.method)).toEqual(["GET", "PATCH"]);
    expect(github.release?.body).not.toContain("Thanks to");
    expect(result.ids).toEqual({ release: "7" });
  });

  it("plan says which release and whether the asset is new or replaced, with GETs only", async () => {
    const github = fakeGitHub({ body: "" });
    const ctx = ctxFor(github.fetch);
    expect(await githubReleaseTarget.plan(ctx, { dir }, settings())).toEqual({
      summary: "Update the release example/pebble v1.4.0",
      actions: ["update the Release body (merge)", `upload ${ASSET} (new)`],
    });
    await githubReleaseTarget.publish(ctx, { dir }, settings());
    const before = github.calls.length;
    expect((await githubReleaseTarget.plan(ctx, { dir }, settings())).actions).toEqual([
      "update the Release body (merge)",
      `replace ${ASSET}`,
    ]);
    expect(github.calls.slice(before).map((c) => c.method)).toEqual(["GET", "GET"]);
    expect(github.calls[0]?.method).toBe("GET");
  });

  it("needs a token to publish, named by its env var, and sends nothing without one", async () => {
    const github = fakeGitHub({ body: "" });
    await expect(
      githubReleaseTarget.publish(ctxFor(github.fetch, {}), { dir }, settings()),
    ).rejects.toThrow(/set the GITHUB_TOKEN environment variable/);
    expect(github.calls).toEqual([]);
  });

  it("never puts the token in an error or a log line", async () => {
    const failing = (async () =>
      new Response("{}", { status: 401, headers: { "x-echo": TOKEN } })) as typeof globalThis.fetch;
    const error = await githubReleaseTarget
      .publish(ctxFor(failing), { dir }, settings())
      .catch((e: unknown) => e);
    expect(String(error)).toContain("HTTP 401");
    expect(String(error)).toContain("GITHUB_TOKEN");
    expect(String(error)).not.toContain(TOKEN);
    expect(logged.join("\n")).not.toContain(TOKEN);
  });

  it("finds and replaces a same-named asset past the first page of assets", async () => {
    const github = fakeGitHub({ body: "" });
    const release = github.release;
    if (release === null) throw new Error("no release");
    for (let id = 1; id <= 150; id++) release.assets.push({ id, name: `other-${id}.bin` });
    release.assets.push({ id: 900, name: ASSET });

    expect(
      (await githubReleaseTarget.plan(ctxFor(github.fetch), { dir }, settings())).actions,
    ).toContain(`replace ${ASSET}`);
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings());
    expect(release.assets.filter((a) => a.name === ASSET)).toHaveLength(1);
    expect(release.assets).toHaveLength(151);
    expect(github.calls.some((c) => c.method === "DELETE" && c.url.endsWith("/assets/900"))).toBe(
      true,
    );
    expect(github.calls.filter((c) => c.url.includes("page=2")).length).toBeGreaterThan(0);
    expectNeverCreatesOrPublishes(github.calls);
  });

  it.each([
    ["..", undefined],
    ["v1/../../../releases", undefined],
    ["v1.4.0?x=1", undefined],
    ["v 1", undefined],
    [undefined, "../.."],
  ])("refuses tag %s or version %s that could steer the request path", async (tag, version) => {
    if (version !== undefined)
      await writeBundle(dir, { ...pebble, version }, { "changelog.md": "x\n" });
    const github = fakeGitHub({ body: "" });
    const run = githubReleaseTarget.publish(
      ctxFor(github.fetch),
      { dir },
      settings(tag === undefined ? {} : { tag }),
    );
    await expect(run).rejects.toThrow();
    expect(github.calls).toEqual([]);
  });

  it("refuses repo and api_url settings that could steer the request or leak the token", () => {
    for (const repo of ["../..", "example/..", "./pebble", "example/pebble/x"]) {
      expect(githubReleaseTarget.settings.safeParse({ repo }).success).toBe(false);
    }
    for (const api_url of [
      "http://api.github.com",
      "https://api.github.com?x=1",
      "https://api.github.com#x",
      "https://user:pass@api.github.com",
      "https://:pass@api.github.com",
      "https://api.github.com?",
      "https://api.github.com#",
      "file:///etc",
      "not-a-url",
    ]) {
      expect(
        githubReleaseTarget.settings.safeParse({ repo: "example/pebble", api_url }).success,
      ).toBe(false);
    }
    expect(
      githubReleaseTarget.settings.safeParse({
        repo: "example/pebble",
        api_url: "https://git.pebble.example.com/api/v3",
      }).success,
    ).toBe(true);
  });

  it("refuses to send the token to an upload address on another host", async () => {
    const github = fakeGitHub({ body: "" });
    if (github.release) {
      github.release.upload_url = "https://uploads.pebble.example.com/assets{?name,label}";
    }
    await expect(
      githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings()),
    ).rejects.toThrow(/unexpected host/);
    expect(github.calls.some((c) => c.method === "POST")).toBe(false);
  });
});
