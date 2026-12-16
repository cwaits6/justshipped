// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
  type?: string | null;
}

/**
 * An in-memory GitHub holding at most one release; every request is recorded. `repository`
 * says how the repository itself answers: `private`, or `hidden` for a token that may not read it.
 */
function fakeGitHub(
  initial: { body: string | null; draft?: boolean } | null,
  repository: "public" | "private" | "hidden" = "public",
) {
  const calls: Recorded[] = [];
  /** HTTP statuses an asset upload or rename answers with instead of succeeding. */
  const failures: { upload?: number; rename?: number } = {};
  let nextAssetId = 100;
  const make = (body: string | null, draft: boolean, name = "v1.4.0") => ({
    id: 7,
    tag_name: "v1.4.0",
    name,
    html_url: draft
      ? "https://github.com/example/pebble/releases/tag/untagged-0f3a9c1d2b4e5f6a7b8c"
      : "https://github.com/example/pebble/releases/tag/v1.4.0",
    upload_url: "https://uploads.github.com/repos/example/pebble/releases/7/assets{?name,label}",
    body,
    draft,
    prerelease: false,
    assets: [] as { id: number; name: string; browser_download_url?: string }[],
  });
  let release = initial === null ? null : make(initial.body, initial.draft === true);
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
    else if (init.body instanceof Uint8Array) {
      call.bytes = init.body;
      call.type = new Headers(init.headers).get("content-type");
    }
    calls.push(call);

    const route = `${method} ${url.host}${url.pathname}`;
    if (route === "GET api.github.com/repos/example/pebble") {
      if (repository === "hidden") return reply(403, { message: "Forbidden" });
      return reply(200, {
        id: 1296269,
        name: "pebble",
        full_name: "example/pebble",
        private: repository === "private",
        visibility: repository,
      });
    }
    if (route === "GET api.github.com/repos/example/pebble/releases/tags/v1.4.0") {
      // Like GitHub, the by-tag address does not answer for a draft.
      if (release === null || release.draft) return reply(404, { message: "Not Found" });
      // The embedded list is not trusted to be complete; only the first page is shown here.
      return reply(200, { ...release, assets: release.assets.slice(0, 100) });
    }
    if (route.startsWith("GET api.github.com/repos/example/pebble/releases/tags/")) {
      return reply(404, { message: "Not Found" });
    }
    if (route === "GET api.github.com/repos/example/pebble/releases") {
      // Drafts are listed only for a token that can write.
      const shown = release !== null && (!release.draft || call.auth !== null);
      return reply(200, shown && url.searchParams.get("page") === "1" ? [release] : []);
    }
    if (route === "GET api.github.com/repos/example/pebble/releases/7") {
      return release === null ? reply(404, { message: "Not Found" }) : reply(200, release);
    }
    if (route === "POST api.github.com/repos/example/pebble/releases") {
      const asked = call.json as { name?: string; body?: string; draft?: boolean };
      // Answered as GitHub would: a draft only when one was asked for.
      release = make(asked.body ?? null, asked.draft === true, asked.name);
      return reply(201, release);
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
    const renamed =
      /^PATCH api\.github\.com\/repos\/example\/pebble\/releases\/assets\/(\d+)$/.exec(route);
    if (release !== null && renamed) {
      if (failures.rename !== undefined) return reply(failures.rename, { message: "failed" });
      const target = release.assets.find((a) => a.id === Number(renamed[1]));
      const name = (call.json as { name?: string }).name ?? "";
      if (target === undefined) return reply(404, { message: "Not Found" });
      if (release.assets.some((a) => a.name === name)) return reply(422, { message: "exists" });
      target.name = name;
      if (target.browser_download_url !== undefined) {
        target.browser_download_url = target.browser_download_url.replace(/[^/]+$/, name);
      }
      return reply(200, target);
    }
    const asset = /^DELETE api\.github\.com\/repos\/example\/pebble\/releases\/assets\/(\d+)$/.exec(
      route,
    );
    if (release !== null && asset) {
      const id = Number(asset[1]);
      release.assets = release.assets.filter((a) => a.id !== id);
      return reply(204);
    }
    if (
      release !== null &&
      route === "POST uploads.github.com/repos/example/pebble/releases/7/assets"
    ) {
      const name = url.searchParams.get("name") ?? "";
      if (failures.upload !== undefined) return reply(failures.upload, { message: "failed" });
      if (release.assets.some((a) => a.name === name)) return reply(422, { message: "exists" });
      // As GitHub answers: a draft's asset sits under an untagged address only a login opens.
      const at = release.draft ? "untagged-0f3a9c1d2b4e5f6a7b8c" : "v1.4.0";
      const created = {
        id: nextAssetId++,
        name,
        browser_download_url: `https://github.com/example/pebble/releases/download/${at}/${name}`,
      };
      release.assets.push(created);
      return reply(201, created);
    }
    return reply(500, { message: `unexpected ${route}` });
  }) as typeof globalThis.fetch;

  return {
    fetch,
    calls,
    failures,
    get release() {
      return release;
    },
  };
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
    if (call.method === "PATCH") {
      // An asset may be renamed; a release only ever gets its body.
      const keys = /\/releases\/assets\/\d+$/.test(path) ? ["name"] : ["body"];
      expect(Object.keys(call.json as object)).toEqual(keys);
    }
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
    expect(github.release?.assets).toMatchObject([{ id: 100, name: ASSET }]);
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
    expect(github.release?.assets).toMatchObject([{ id: 101, name: ASSET }]);
    expect(github.calls.slice(first).map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "GET /repos/example/pebble/releases/tags/v1.4.0",
      "PATCH /repos/example/pebble/releases/7",
      "GET /repos/example/pebble/releases/7/assets",
      "POST /repos/example/pebble/releases/7/assets",
      "DELETE /repos/example/pebble/releases/assets/100",
      "PATCH /repos/example/pebble/releases/assets/101",
    ]);
    expect(new URL(github.calls[first + 3]?.url ?? "").searchParams.get("name")).toBe(
      `justshipped-upload-${ASSET}`,
    );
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
      'No release for tag "v1.4.0" in example/pebble. Create it with: gh release create v1.4.0 --draft (or set create_draft_release: true on this target).',
    );
    expect(github.calls.map((c) => c.method)).toEqual(["GET", "GET"]);
    expect(github.release).toBeNull();
    expectNeverCreatesOrPublishes(github.calls);
  });

  it("a tag that is not safe to paste is not put in the command", async () => {
    const github = fakeGitHub(null);
    for (const tag of ["v1.4.0;id", "-v1.4.0", "v$(id)"]) {
      await expect(
        githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings({ tag })),
      ).rejects.toThrow("Create it with: gh release create <tag> --draft (or set");
    }
    expectNeverCreatesOrPublishes(github.calls);
  });

  it("a missing release is still the plain error when the release list cannot be read", async () => {
    const fetch = (async (input: string | URL | Request) =>
      new Response(JSON.stringify({ message: "x" }), {
        status: String(input).includes("/releases/tags/") ? 404 : 500,
      })) as typeof globalThis.fetch;
    await expect(githubReleaseTarget.publish(ctxFor(fetch), { dir }, settings())).rejects.toThrow(
      'No release for tag "v1.4.0" in example/pebble.',
    );
    // The look that failed is said, so the cause is not hidden behind the plain error.
    expect(logged).toContain(
      "Could not look for a draft release: GitHub request failed with HTTP 500 for /repos/example/pebble/releases.",
    );
  });

  it("stops on a cancelled run, not on a missing release", async () => {
    const stop = new AbortController();
    const fetch = (async (input: string | URL | Request) => {
      if (String(input).includes("/releases/tags/")) return new Response("{}", { status: 404 });
      stop.abort();
      throw new Error("cancelled");
    }) as typeof globalThis.fetch;
    await expect(
      githubReleaseTarget.publish({ ...ctxFor(fetch), signal: stop.signal }, { dir }, settings()),
    ).rejects.toThrow("cancelled");
  });

  it("a plan without a token says a draft cannot be seen", async () => {
    const github = fakeGitHub({ body: null, draft: true });
    const plan = await githubReleaseTarget.plan(
      ctxFor(github.fetch, {}),
      { dir },
      settings({ create_draft_release: true }),
    );
    expect(plan.summary).toBe("Create a draft release example/pebble v1.4.0");
    expect(logged).toContain(
      "GITHUB_TOKEN is not set, so a draft release for v1.4.0 cannot be seen: publish may find and update one.",
    );
    logged.length = 0;
    await githubReleaseTarget.plan(ctxFor(github.fetch), { dir }, settings());
    expect(logged).toEqual([]);
  });

  it("writes to a draft release a person made for the tag, and leaves it a draft", async () => {
    const github = fakeGitHub({ body: null, draft: true });
    const result = await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings());

    expect(result.links).toEqual([
      {
        label: "Draft Release",
        url: "https://github.com/example/pebble/releases/tag/untagged-0f3a9c1d2b4e5f6a7b8c",
      },
    ]);
    expect(result.ids.release).toBe("7");
    expect(github.release).toMatchObject({ draft: true });
    expect(github.release?.body).toContain("Streak reminders arrive on time.");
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

describe("create_draft_release", () => {
  const on = (overrides: Record<string, unknown> = {}) =>
    settings({ create_draft_release: true, ...overrides });
  const creates = (calls: readonly Recorded[]) =>
    calls.filter((c) => c.method === "POST" && /\/releases\/?$/.test(new URL(c.url).pathname));
  /** Nothing may write a tag or a ref, publish, or change a release's draft state. */
  function expectOnlyADraft(calls: readonly Recorded[]): void {
    for (const call of calls) {
      const path = new URL(call.url).pathname;
      expect(path).not.toMatch(/\/git(\/|$)/);
      // The tag is only ever read.
      if (call.method !== "GET") expect(path).not.toMatch(/\/(tags|refs)(\/|$)/);
      expect(["GET", "PATCH", "DELETE", "POST"]).toContain(call.method);
      if (call.method === "PATCH") {
        // An asset may be renamed; a release only ever gets its body.
        const keys = /\/releases\/assets\/\d+$/.test(path) ? ["name"] : ["body"];
        expect(Object.keys(call.json as object)).toEqual(keys);
      }
    }
    for (const call of creates(calls)) {
      expect(call.json).toEqual({ tag_name: "v1.4.0", name: "v1.4.0", draft: true });
    }
  }

  it("is off by default", () => {
    expect(settings().create_draft_release).toBe(false);
  });

  it("creates one draft release, writes the body and the zip to it, and records its id", async () => {
    const github = fakeGitHub(null);
    const result = await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, on());

    expect(creates(github.calls)).toHaveLength(1);
    expectOnlyADraft(github.calls);
    expect(github.release).toMatchObject({ draft: true, prerelease: false });
    expect(github.release?.body).toContain("Streak reminders arrive on time.");
    expect(github.release?.assets.map((a) => a.name)).toEqual([ASSET]);
    expect(result.links).toEqual([
      {
        label: "Draft Release",
        url: "https://github.com/example/pebble/releases/tag/untagged-0f3a9c1d2b4e5f6a7b8c",
      },
    ]);
    expect(result.ids).toEqual({ release: "7", asset: "100" });
  });

  it("a re-run with the recorded id updates the same draft and creates none", async () => {
    const github = fakeGitHub(null);
    const first = await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, on());
    github.calls.length = 0;
    await writePebble("Reminders respect quiet hours.");
    const second = await githubReleaseTarget.publish(
      ctxFor(github.fetch),
      { dir },
      on({ existing: first.ids }),
    );

    expect(creates(github.calls)).toEqual([]);
    expectOnlyADraft(github.calls);
    // Found by its recorded id: the release list is not read.
    expect(github.calls.map((c) => new URL(c.url).pathname)).not.toContain(
      "/repos/example/pebble/releases",
    );
    expect(second.ids.release).toBe("7");
    expect(github.release?.body).toContain("Reminders respect quiet hours.");
    expect(github.release?.assets.map((a) => a.name)).toEqual([ASSET]);
    expect(github.release).toMatchObject({ draft: true });
  });

  it("a draft already there for the tag is found in the list and none is created", async () => {
    const github = fakeGitHub({ body: null, draft: true });
    const result = await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, on());

    expect(creates(github.calls)).toEqual([]);
    expectOnlyADraft(github.calls);
    expect(result.links[0]?.label).toBe("Draft Release");
  });

  it("a published release is updated as before, and none is created", async () => {
    const github = fakeGitHub({ body: TOOL_NOTES });
    const result = await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, on());

    expectNeverCreatesOrPublishes(github.calls);
    expect(result.links[0]?.label).toBe("Release");
    expect(github.release).toMatchObject({ draft: false });
  });

  it("a recorded id of a release for another tag is not used", async () => {
    const github = fakeGitHub(null);
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, on());
    github.calls.length = 0;
    await expect(
      githubReleaseTarget.publish(
        ctxFor(github.fetch),
        { dir },
        settings({ tag: "v9.9.9", existing: { release: "7" } }),
      ),
    ).rejects.toThrow('No release for tag "v9.9.9" in example/pebble.');
    expect(github.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("stops, creating nothing, when the release list cannot be read", async () => {
    const calls: string[] = [];
    const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
      calls.push(init.method ?? "GET");
      return new Response(JSON.stringify({ message: "x" }), {
        status: String(input).includes("/releases/tags/") ? 404 : 500,
      });
    }) as typeof globalThis.fetch;
    await expect(githubReleaseTarget.publish(ctxFor(fetch), { dir }, on())).rejects.toThrow(
      "GitHub request failed with HTTP 500 for /repos/example/pebble/releases.",
    );
    expect(calls).toEqual(["GET", "GET"]);
  });

  it("refuses to go on when the forge answers with a release that is not a draft", async () => {
    const github = fakeGitHub(null);
    const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
      // A server that ignores the draft flag that was asked for.
      const asked = init.method === "POST" && typeof init.body === "string";
      return github.fetch(
        input,
        asked
          ? { ...init, body: JSON.stringify({ ...JSON.parse(String(init.body)), draft: false }) }
          : init,
      );
    }) as typeof globalThis.fetch;
    await expect(githubReleaseTarget.publish(ctxFor(fetch), { dir }, on())).rejects.toThrow(
      "GitHub answered with a release that is not a draft",
    );
    expect(github.calls.filter((c) => c.method === "PATCH")).toEqual([]);
  });

  it("plan says a draft would be created, and creates nothing", async () => {
    const github = fakeGitHub(null);
    expect(await githubReleaseTarget.plan(ctxFor(github.fetch), { dir }, on())).toEqual({
      summary: "Create a draft release example/pebble v1.4.0",
      actions: [
        "create a draft Release (new)",
        "write the Release body (merge)",
        `upload ${ASSET} (new)`,
      ],
    });
    expect(github.calls.every((c) => c.method === "GET")).toBe(true);
    expect(github.release).toBeNull();

    await expect(
      githubReleaseTarget.plan(ctxFor(github.fetch), { dir }, settings()),
    ).rejects.toThrow("Create it with: gh release create v1.4.0 --draft");
  });
});

describe("image_assets", () => {
  const withImages: ReleaseBundle = {
    ...pebble,
    outputs: {
      changelog: { path: "changelog.md" },
      social: [{ channel: "x", path: "social/x.md", images: ["images/social-x.png"] }],
      images: [{ path: "images/social-x.png", kind: "template" }],
      post: { path: "post.md", images: ["images/post.jpg"] },
    },
  };
  const X = "images-social-x.png";
  const POST = "images-post.jpg";
  const on = (overrides: Record<string, unknown> = {}) =>
    settings({ image_assets: true, ...overrides });
  const uploads = (calls: readonly Recorded[]) =>
    calls
      .filter((call) => call.method === "POST" && call.bytes !== undefined)
      .map((call) => [new URL(call.url).searchParams.get("name"), call.type]);

  beforeEach(async () => {
    await writeBundle(dir, withImages, {
      "changelog.md": changelog("Streak reminders arrive on time."),
      "social/x.md": "Pebble 1.4.0 is out.\n",
      "post.md": "# Pebble 1.4.0\n\nStreak reminders.\n",
    });
    await mkdir(join(dir, "images"), { recursive: true });
    await writeFile(join(dir, "images/social-x.png"), "x-png-bytes");
    await writeFile(join(dir, "images/post.jpg"), "post-jpg-bytes");
  });

  it("is off by default: no image is uploaded and the result names none", async () => {
    const github = fakeGitHub({ body: "" });
    const result = await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings());
    expect(uploads(github.calls)).toEqual([[ASSET, "application/zip"]]);
    expect(result).not.toHaveProperty("images");
    expect(github.calls.map((c) => new URL(c.url).pathname)).not.toContain("/repos/example/pebble");
  });

  it("uploads each image as an asset with its own type and returns the assets' addresses", async () => {
    const github = fakeGitHub({ body: "" });
    const result = await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, on());
    expect(uploads(github.calls)).toEqual([
      [ASSET, "application/zip"],
      [POST, "image/jpeg"],
      [X, "image/png"],
    ]);
    const sent = github.calls.find(
      (call) => new URL(call.url).searchParams.get("name") === X,
    )?.bytes;
    expect(new TextDecoder().decode(sent)).toBe("x-png-bytes");
    expect(result.images).toEqual({
      urls: {
        "images/post.jpg": `https://github.com/example/pebble/releases/download/v1.4.0/${POST}`,
        "images/social-x.png": `https://github.com/example/pebble/releases/download/v1.4.0/${X}`,
      },
    });
    // Asset names come from the bundle's file list; the token is in no address.
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expectNeverCreatesOrPublishes(github.calls);
  });

  it("a re-run replaces an asset of the same name instead of adding a second", async () => {
    const github = fakeGitHub({ body: "" });
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, on());
    const first = github.release?.assets.map((asset) => asset.id) ?? [];
    await writeFile(join(dir, "images/social-x.png"), "x-png-bytes-v2");
    github.calls.length = 0;
    const result = await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, on());

    expect(github.calls.filter((call) => call.method === "DELETE")).toHaveLength(3);
    expect(github.release?.assets.map((asset) => asset.name).sort()).toEqual(
      [ASSET, POST, X].sort(),
    );
    expect(github.release?.assets.some((asset) => first.includes(asset.id))).toBe(false);
    expect(Object.keys(result.images?.urls ?? {})).toEqual([
      "images/post.jpg",
      "images/social-x.png",
    ]);
  });

  it("a draft Release gets the assets, stays a draft, and hands on no address", async () => {
    const github = fakeGitHub({ body: "", draft: true });
    const result = await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, on());
    expect(github.release?.assets.map((asset) => asset.name).sort()).toEqual(
      [ASSET, POST, X].sort(),
    );
    expect(result.images).toEqual({ urls: {}, unavailable: "draft" });
    expect(github.release?.draft).toBe(true);
    for (const call of github.calls) expect(call.json ?? {}).not.toHaveProperty("draft");
  });

  it("a repository that is not public, or cannot be read, hands on no address", async () => {
    const hidden = fakeGitHub({ body: "" }, "private");
    expect((await githubReleaseTarget.publish(ctxFor(hidden.fetch), { dir }, on())).images).toEqual(
      { urls: {}, unavailable: "private" },
    );
    const unread = fakeGitHub({ body: "" }, "hidden");
    expect((await githubReleaseTarget.publish(ctxFor(unread.fetch), { dir }, on())).images).toEqual(
      { urls: {}, unavailable: "unknown" },
    );
  });

  it("works without the zip, and leaves out an image that is not there, with a warning", async () => {
    await rm(join(dir, "images/post.jpg"));
    const github = fakeGitHub({ body: "" });
    const result = await githubReleaseTarget.publish(
      ctxFor(github.fetch),
      { dir },
      on({ attach_zip: false }),
    );
    expect(uploads(github.calls)).toEqual([[X, "image/png"]]);
    expect(Object.keys(result.images?.urls ?? {})).toEqual(["images/social-x.png"]);
    expect(logged.join("\n")).toContain("The image images/post.jpg is not uploaded");
  });

  it("plan counts the image assets, new and replaced, and says when the Release is a draft", async () => {
    const github = fakeGitHub({ body: "" });
    const plan = await githubReleaseTarget.plan(ctxFor(github.fetch), { dir }, on());
    expect(plan.actions).toContain("upload 2 image asset(s) (2 new, 0 replaced)");
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, on());
    const again = await githubReleaseTarget.plan(ctxFor(github.fetch), { dir }, on());
    expect(again.actions).toContain("upload 2 image asset(s) (0 new, 2 replaced)");

    const draft = fakeGitHub({ body: "", draft: true });
    const planned = await githubReleaseTarget.plan(ctxFor(draft.fetch), { dir }, on());
    expect(planned.actions).toContain(
      "the Release is a draft, so its image assets have no public address until it is published",
    );
    expect(draft.calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("a failed upload leaves the earlier asset and its address in place", async () => {
    const github = fakeGitHub({ body: "" });
    const noZip = on({ attach_zip: false });
    const first = await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, noZip);
    const before = structuredClone(github.release?.assets);
    github.failures.upload = 413;
    github.calls.length = 0;
    await expect(githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, noZip)).rejects.toThrow(
      "HTTP 413",
    );
    expect(github.calls.filter((call) => call.method === "DELETE")).toEqual([]);
    expect(github.release?.assets).toEqual(before);
    const kept = github.release?.assets.find((asset) => asset.name === X);
    expect(kept?.browser_download_url).toBe(first.images?.urls["images/social-x.png"]);
  });

  it("a successful re-run ends with one asset of each name, at the same address", async () => {
    const github = fakeGitHub({ body: "" });
    const first = await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, on());
    await writeFile(join(dir, "images/social-x.png"), "x-png-bytes-v2");
    const again = await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, on());
    expect(github.release?.assets.map((asset) => asset.name).sort()).toEqual(
      [ASSET, POST, X].sort(),
    );
    expect(again.images).toEqual(first.images);
    expectNeverCreatesOrPublishes(github.calls);
  });

  it("a failed rename says what happened, and the next run repairs the Release", async () => {
    const github = fakeGitHub({ body: "" });
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, on({ attach_zip: false }));
    github.failures.rename = 500;
    const failed = githubReleaseTarget.publish(
      ctxFor(github.fetch),
      { dir },
      on({ attach_zip: false }),
    );
    await expect(failed).rejects.toThrow(
      `The new ${POST} was uploaded as justshipped-upload-${POST} and the earlier ${POST} removed, but renaming it failed`,
    );
    await expect(failed).rejects.toThrow("Run publish again");
    expect(github.release?.assets.map((asset) => asset.name).sort()).toEqual(
      [`justshipped-upload-${POST}`, X].sort(),
    );

    delete github.failures.rename;
    const repaired = await githubReleaseTarget.publish(
      ctxFor(github.fetch),
      { dir },
      on({ attach_zip: false }),
    );
    expect(github.release?.assets.map((asset) => asset.name).sort()).toEqual([POST, X].sort());
    expect(repaired.images?.urls["images/post.jpg"]).toBe(
      `https://github.com/example/pebble/releases/download/v1.4.0/${POST}`,
    );
  });

  it("removes a temporary asset an earlier run left beside the asset it replaces", async () => {
    const github = fakeGitHub({ body: "" });
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, on());
    github.release?.assets.push({
      id: 900,
      name: `justshipped-upload-${X}`,
      browser_download_url: `https://github.com/example/pebble/releases/download/v1.4.0/justshipped-upload-${X}`,
    });
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, on());
    expect(github.release?.assets.map((asset) => asset.name).sort()).toEqual(
      [ASSET, POST, X].sort(),
    );
  });
});

describe("zip asset replacement", () => {
  it("a failed upload of the zip leaves the earlier zip in place", async () => {
    const github = fakeGitHub({ body: "" });
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings());
    github.failures.upload = 413;
    await expect(
      githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings()),
    ).rejects.toThrow("HTTP 413");
    expect(github.release?.assets).toMatchObject([{ id: 100, name: ASSET }]);
    expect(github.calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("a failed rename of the zip is repaired by the next run", async () => {
    const github = fakeGitHub({ body: "" });
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings());
    github.failures.rename = 502;
    await expect(
      githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings()),
    ).rejects.toThrow(`uploaded as justshipped-upload-${ASSET}`);
    delete github.failures.rename;
    const result = await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings());
    expect(github.release?.assets.map((asset) => asset.name)).toEqual([ASSET]);
    expect(result.ids?.asset).toBe(String(github.release?.assets[0]?.id));
  });
});

describe("merge_layout", () => {
  it("defaults to append, the Developer changelog title, and skipping maintainer-only credits", () => {
    expect(settings()).toMatchObject({
      merge_layout: "append",
      developer_notes_title: "Developer changelog",
      credits_maintainers_only: "skip",
    });
  });

  it("collapse folds the release tool's notes, and a re-run keeps one wrapper", async () => {
    const github = fakeGitHub({ body: TOOL_NOTES });
    const collapse = settings({ merge_layout: "collapse", developer_notes_title: "Commits" });
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, collapse);
    await writePebble("Reminders now follow your time zone.");
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, collapse);

    const body = github.release?.body ?? "";
    expect(
      body.startsWith(
        "<!-- justshipped:developer:start -->\n<details>\n<summary>Commits</summary>\n\n",
      ),
    ).toBe(true);
    expect(body).toContain(`\n\n${TOOL_NOTES}\n\n</details>\n`);
    expect(body.endsWith(END)).toBe(true);
    expect(count(body, "<details>")).toBe(1);
    expect(count(body, START)).toBe(1);
    expect(body).toContain("Reminders now follow your time zone.");
    expect(body).not.toContain("Streak reminders arrive on time.");
  });

  it("public_first puts ours first, and a re-run keeps the notes once", async () => {
    const github = fakeGitHub({ body: TOOL_NOTES });
    const first = settings({ merge_layout: "public_first" });
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, first);
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, first);

    const body = github.release?.body ?? "";
    expect(body.startsWith(START)).toBe(true);
    expect(body.endsWith(`${END}\n\n${TOOL_NOTES}`)).toBe(true);
    expect(count(body, "### Features")).toBe(1);
  });

  it("append keeps today's layout", async () => {
    const github = fakeGitHub({ body: TOOL_NOTES });
    await githubReleaseTarget.publish(
      ctxFor(github.fetch),
      { dir },
      settings({ merge_layout: "append" }),
    );
    expect(github.release?.body?.startsWith(`${TOOL_NOTES}\n\n${START}\n`)).toBe(true);
  });
});

describe("credits_maintainers_only", () => {
  const byMaintainer: ReleaseBundle = {
    ...pebble,
    changes: pebble.changes.map((change) => ({ ...change, authorRole: "maintainer" as const })),
  };

  beforeEach(async () => {
    await writeBundle(dir, byMaintainer, {
      "changelog.md": changelog("Streak reminders arrive on time."),
      "social/x.md": "Pebble 1.4.0 is out.\n",
    });
  });

  it("skips the credits line when the maintainer is everyone to thank", async () => {
    const github = fakeGitHub({ body: "" });
    await githubReleaseTarget.publish(ctxFor(github.fetch), { dir }, settings());
    expect(github.release?.body).not.toContain("Thanks to");
  });

  it("keeps the line with always", async () => {
    const github = fakeGitHub({ body: "" });
    await githubReleaseTarget.publish(
      ctxFor(github.fetch),
      { dir },
      settings({ credits_maintainers_only: "always" }),
    );
    expect(github.release?.body).toContain("Thanks to river.");
  });
});
