// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundle, zipBundle } from "@justshipped/core";
import type { Ctx, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assetDownloadUrl } from "./api";
import { giteaReleaseTarget } from "./index";

const START = "<!-- justshipped:start -->";
const END = "<!-- justshipped:end -->";
const TOKEN = "pebble-test-token-value";
const HOST = "https://git.pebble.example.com";
const REPO = "/api/v1/repos/example/pebble";
const ASSET = "Pebble-1.4.0-bundle.zip";
const TOOL_NOTES =
  "## [1.4.0](https://git.pebble.example.com/example/pebble/compare/v1.3.0...v1.4.0)\n\n### Features\n\n* streak reminders ([#12](https://git.pebble.example.com/example/pebble/issues/12))";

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
      id: "pr:gitea:12",
      source: "gitea",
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
  type?: string;
}

type Forge = "gitea" | "forgejo";
type Attachment = { id: number; name: string } & Record<string, unknown>;

/**
 * An in-memory instance holding at most one release, answering in the shape of the given forge;
 * every request is recorded. Like the real servers, it accepts a second attachment of a name.
 */
function fakeForge(
  forge: Forge,
  initial: { body: string | null; draft?: boolean } | null,
  repository: "public" | "private" | "internal" | "hidden" = "public",
) {
  const calls: Recorded[] = [];
  let nextAssetId = 100;
  const attachment = (id: number, name: string): Attachment => ({
    id,
    name,
    size: 2048,
    download_count: 0,
    created_at: "2026-11-30T12:05:00Z",
    uuid: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    // As the servers answer: an address that names the attachment, gone when it is replaced.
    browser_download_url: `${HOST}/attachments/00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    ...(forge === "forgejo" ? { type: "attachment" } : {}),
  });
  const make = (body: string | null, draft: boolean, name = "Pebble 1.4.0") => ({
    id: 7,
    tag_name: "v1.4.0",
    target_commitish: "main",
    name,
    body,
    url: `${HOST}${REPO}/releases/7`,
    html_url: `${HOST}/example/pebble/releases/tag/v1.4.0`,
    tarball_url: `${HOST}/example/pebble/archive/v1.4.0.tar.gz`,
    zipball_url: `${HOST}/example/pebble/archive/v1.4.0.zip`,
    upload_url: `${HOST}${REPO}/releases/7/assets`,
    draft,
    prerelease: false,
    created_at: "2026-11-30T12:00:00Z",
    published_at: "2026-11-30T12:00:00Z",
    author: { id: 501, login: "pebble-maintainer" },
    assets: [] as Attachment[],
    ...(forge === "forgejo" ? { hide_archive_links: false, archive_download_count: {} } : {}),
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
    else if (init.body instanceof FormData) {
      const file = init.body.get("attachment");
      if (file instanceof Blob) {
        call.bytes = new Uint8Array(await file.arrayBuffer());
        call.type = file.type;
      }
    }
    calls.push(call);

    if (method === "GET" && url.origin === HOST && url.pathname === REPO) {
      if (repository === "hidden") return reply(403, { message: "Forbidden" });
      return reply(200, {
        id: 12,
        name: "pebble",
        full_name: "example/pebble",
        private: repository === "private",
        internal: repository === "internal",
      });
    }

    if (url.origin !== HOST || !url.pathname.startsWith(`${REPO}/`)) {
      return reply(500, { message: `unexpected ${url}` });
    }
    const route = `${method} ${url.pathname.slice(REPO.length)}`;
    if (route.startsWith("GET /releases/tags/")) {
      // A draft is not answered for by its tag.
      return release === null || release.draft || route !== "GET /releases/tags/v1.4.0"
        ? reply(404, { message: "Not Found" })
        : reply(200, release);
    }
    if (route === "GET /releases") {
      // Drafts are listed only for a token that can write.
      const shown = release?.draft === true && call.auth !== null;
      return reply(200, shown && url.searchParams.get("page") === "1" ? [release] : []);
    }
    if (route === "POST /releases") {
      const asked = call.json as { name?: string; body?: string; draft?: boolean };
      // Answered as the server would: a draft only when one was asked for.
      release = make(asked.body ?? null, asked.draft === true, asked.name);
      return reply(201, release);
    }
    if (release === null) {
      return route === "GET /releases/7"
        ? reply(404, { message: "Not Found" })
        : reply(500, { message: `unexpected ${route}` });
    }
    if (route === "GET /releases/7") return reply(200, release);
    if (route === "GET /releases/7/assets") return reply(200, release.assets);
    if (route === "PATCH /releases/7") {
      // Only the body is editable here; the plugin must never send anything else.
      const patch = call.json as { body?: unknown };
      if (typeof patch.body === "string") release.body = patch.body;
      return reply(200, release);
    }
    const asset = /^DELETE \/releases\/7\/assets\/(\d+)$/.exec(route);
    if (asset) {
      const id = Number(asset[1]);
      release.assets = release.assets.filter((a) => a.id !== id);
      return reply(204);
    }
    if (route === "POST /releases/7/assets") {
      const created = attachment(nextAssetId++, url.searchParams.get("name") ?? "");
      release.assets.push(created);
      return reply(201, created);
    }
    return reply(500, { message: `unexpected ${route}` });
  }) as typeof globalThis.fetch;

  return {
    fetch,
    calls,
    attachment,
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
  env: Record<string, string> = { GITEA_TOKEN: TOKEN },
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
  return giteaReleaseTarget.settings.parse({ repo: "example/pebble", host: HOST, ...overrides });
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

function routes(calls: readonly Recorded[]): string[] {
  return calls.map((c) => `${c.method} ${new URL(c.url).pathname.replace(REPO, "")}`);
}

/** No request may create a release or touch its draft, prerelease, tag or target state. */
function expectNeverCreatesOrPublishes(calls: readonly Recorded[]): void {
  for (const call of calls) {
    const url = new URL(call.url);
    expect(url.origin).toBe(HOST);
    expect(call.method === "POST" && /\/releases\/?$/.test(url.pathname)).toBe(false);
    expect(["GET", "PATCH", "DELETE", "POST"]).toContain(call.method);
    if (call.method === "PATCH") expect(Object.keys(call.json as object)).toEqual(["body"]);
    if (call.json !== undefined) {
      for (const key of ["draft", "prerelease", "tag_name", "name", "target_commitish"]) {
        expect(call.json).not.toHaveProperty(key);
      }
    }
    if (call.method === "POST") {
      expect(url.pathname).toBe(`${REPO}/releases/7/assets`);
      expect(call.bytes).toBeInstanceOf(Uint8Array);
    }
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-target-gitea-release-"));
  dir = join(root, "1.4.0");
  logged.length = 0;
  await writePebble("Streak reminders arrive on time.");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("giteaReleaseTarget settings", () => {
  it("declares its id, capabilities and defaults", () => {
    expect(giteaReleaseTarget.id).toBe("gitea-release");
    expect(giteaReleaseTarget.capabilities).toEqual({
      drafts: false,
      approval: false,
      media: "upload",
      channels: [],
    });
    expect(settings()).toMatchObject({
      host: HOST,
      token_env: "GITEA_TOKEN",
      attach_zip: true,
      mode: "merge",
    });
  });

  it("refuses repo and host settings that could steer the request or leak the token", () => {
    const parse = (value: Record<string, unknown>) => giteaReleaseTarget.settings.safeParse(value);
    expect(parse({ repo: "example/pebble" }).success).toBe(false);
    for (const repo of ["../..", "example/..", "./pebble", "example/pebble/x"]) {
      expect(parse({ repo, host: HOST }).success).toBe(false);
    }
    for (const host of [
      "http://git.pebble.example.com",
      `${HOST}?x=1`,
      `${HOST}#x`,
      `${HOST}?`,
      `${HOST}#`,
      "not-a-url",
      "https://user:pass@git.pebble.example.com",
      "https://:pass@git.pebble.example.com",
      "file:///etc",
    ]) {
      expect(parse({ repo: "example/pebble", host }).success).toBe(false);
    }
    expect(parse({ repo: "example/pebble", host: "https://pebble.example.com/git/" }).success).toBe(
      true,
    );
  });
});

describe.each(["gitea", "forgejo"] as const)("giteaReleaseTarget on %s", (forge) => {
  it("first run: writes the body and uploads the zip", async () => {
    const server = fakeForge(forge, { body: "" });
    const result = await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, settings());

    expect(routes(server.calls)).toEqual([
      "GET /releases/tags/v1.4.0",
      "PATCH /releases/7",
      "GET /releases/7/assets",
      "POST /releases/7/assets",
    ]);
    const body = server.release?.body ?? "";
    expect(count(body, START)).toBe(1);
    expect(count(body, END)).toBe(1);
    expect(body).toContain("- Streak reminders arrive on time.");
    expect(body).not.toContain("app: Pebble");
    expect(body).toContain("Thanks to river.");
    expect(server.release?.assets.map((a) => [a.id, a.name])).toEqual([[100, ASSET]]);
    expect(server.calls[3]?.url).toContain(`name=${ASSET}`);
    expect(
      Buffer.from(server.calls[3]?.bytes as Uint8Array).equals(Buffer.from(await zipBundle(dir))),
    ).toBe(true);
    expect(result).toEqual({
      links: [{ label: "Release", url: `${HOST}/example/pebble/releases/tag/v1.4.0` }],
      ids: { release: "7", asset: "100" },
    });
    expect(server.calls.every((c) => c.auth === `token ${TOKEN}`)).toBe(true);
    expectNeverCreatesOrPublishes(server.calls);
  });

  it("re-run: replaces the marked body and the attachment, duplicating neither", async () => {
    const server = fakeForge(forge, { body: "" });
    await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, settings());
    await writePebble("Reminders now follow your time zone.");
    const first = server.calls.length;
    const result = await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, settings());

    const body = server.release?.body ?? "";
    expect(count(body, START)).toBe(1);
    expect(count(body, END)).toBe(1);
    expect(body).toContain("Reminders now follow your time zone.");
    expect(body).not.toContain("Streak reminders arrive on time.");
    expect(server.release?.assets.map((a) => [a.id, a.name])).toEqual([[101, ASSET]]);
    expect(routes(server.calls.slice(first))).toEqual([
      "GET /releases/tags/v1.4.0",
      "PATCH /releases/7",
      "GET /releases/7/assets",
      "POST /releases/7/assets",
      "DELETE /releases/7/assets/100",
    ]);
    expect(result.ids).toEqual({ release: "7", asset: "101" });
    expectNeverCreatesOrPublishes(server.calls);
  });

  it("removes every same-named attachment already there and leaves the others", async () => {
    const server = fakeForge(forge, { body: "" });
    const release = server.release;
    if (release === null) throw new Error("no release");
    release.assets.push(
      server.attachment(1, ASSET),
      server.attachment(2, "pebble-linux-x64"),
      server.attachment(3, ASSET),
    );
    await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, settings());
    expect(release.assets.map((a) => [a.id, a.name])).toEqual([
      [2, "pebble-linux-x64"],
      [100, ASSET],
    ]);
    expectNeverCreatesOrPublishes(server.calls);
  });

  it("keeps the attachment already there when the upload is refused", async () => {
    const server = fakeForge(forge, { body: "" });
    await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, settings());
    const refusing = (async (input: string | URL | Request, init: RequestInit = {}) =>
      init.method === "POST"
        ? new Response("{}", { status: 413 })
        : server.fetch(input, init)) as typeof globalThis.fetch;
    await expect(giteaReleaseTarget.publish(ctxFor(refusing), { dir }, settings())).rejects.toThrow(
      "HTTP 413",
    );
    expect(server.release?.assets.map((a) => [a.id, a.name])).toEqual([[100, ASSET]]);
    expect(server.calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("uses the listed name for an attachment renamed since the release was read", async () => {
    const server = fakeForge(forge, { body: "" });
    const release = server.release;
    if (release === null) throw new Error("no release");
    release.assets.push(server.attachment(1, ASSET));
    const renaming = (async (input: string | URL | Request, init: RequestInit = {}) => {
      const response = await server.fetch(input, init);
      // Renamed by someone else right after the release is read.
      if (String(input).endsWith("/releases/tags/v1.4.0")) {
        release.assets = [server.attachment(1, "Pebble-1.4.0-previous-bundle.zip")];
      }
      return response;
    }) as typeof globalThis.fetch;
    await giteaReleaseTarget.publish(ctxFor(renaming), { dir }, settings());
    expect(release.assets.map((a) => [a.id, a.name])).toEqual([
      [1, "Pebble-1.4.0-previous-bundle.zip"],
      [100, ASSET],
    ]);
  });

  it("merge_layout collapse folds the release tool's notes, once across runs", async () => {
    const server = fakeForge(forge, { body: TOOL_NOTES });
    const collapse = settings({ merge_layout: "collapse" });
    await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, collapse);
    await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, collapse);

    const body = server.release?.body ?? "";
    expect(
      body.startsWith(
        "<!-- justshipped:developer:start -->\n<details>\n<summary>Developer changelog</summary>\n\n",
      ),
    ).toBe(true);
    expect(body).toContain(`${TOOL_NOTES}\n\n</details>\n`);
    expect(count(body, "<details>")).toBe(1);
    expect(count(body, START)).toBe(1);
    expect(body.endsWith(END)).toBe(true);
  });

  it("merge_layout public_first puts ours first, once across runs", async () => {
    const server = fakeForge(forge, { body: TOOL_NOTES });
    const first = settings({ merge_layout: "public_first" });
    await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, first);
    await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, first);

    const body = server.release?.body ?? "";
    expect(body.startsWith(START)).toBe(true);
    expect(body.endsWith(`${END}\n\n${TOOL_NOTES}`)).toBe(true);
    expect(count(body, START)).toBe(1);
  });

  it("credits_maintainers_only defaults to skip and takes always", () => {
    expect(settings()).toMatchObject({
      merge_layout: "append",
      developer_notes_title: "Developer changelog",
      credits_maintainers_only: "skip",
    });
    expect(settings({ credits_maintainers_only: "always" }).credits_maintainers_only).toBe(
      "always",
    );
  });

  it("merge mode keeps a release tool's notes across runs", async () => {
    const server = fakeForge(forge, { body: TOOL_NOTES });
    await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, settings());
    await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, settings());

    const body = server.release?.body ?? "";
    expect(body.startsWith(`${TOOL_NOTES}\n\n${START}\n`)).toBe(true);
    expect(body.endsWith(END)).toBe(true);
    expect(count(body, START)).toBe(1);
    expect(count(body, END)).toBe(1);
    expect(server.release?.assets).toHaveLength(1);
    expect(server.release).toMatchObject({ draft: false, prerelease: false, tag_name: "v1.4.0" });
    expectNeverCreatesOrPublishes(server.calls);
  });

  it("replace mode writes only our body", async () => {
    const server = fakeForge(forge, { body: TOOL_NOTES });
    await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, settings({ mode: "replace" }));

    const body = server.release?.body ?? "";
    expect(body.startsWith(START)).toBe(true);
    expect(body).not.toContain("### Features");
    expectNeverCreatesOrPublishes(server.calls);
  });

  it("a missing release is an error and nothing is created", async () => {
    const server = fakeForge(forge, null);
    await expect(
      giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, settings()),
    ).rejects.toThrow(
      'No release for tag "v1.4.0" in example/pebble. Create it with: tea release create --tag v1.4.0 --draft (or set create_draft_release: true on this target).',
    );
    expect(routes(server.calls)).toEqual(["GET /releases/tags/v1.4.0", "GET /releases"]);
    expect(server.release).toBeNull();
    expectNeverCreatesOrPublishes(server.calls);
  });

  it("a tag that is not safe to paste is not put in the command", async () => {
    const server = fakeForge(forge, null);
    for (const tag of ["v1.4.0;id", "-v1.4.0", "v$(id)"]) {
      await expect(
        giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, settings({ tag })),
      ).rejects.toThrow("Create it with: tea release create --tag <tag> --draft (or set");
    }
    expectNeverCreatesOrPublishes(server.calls);
  });

  it("writes to a draft release a person made for the tag, and leaves it a draft", async () => {
    const server = fakeForge(forge, { body: null, draft: true });
    const result = await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, settings());

    expect(result.links).toEqual([
      { label: "Draft Release", url: `${HOST}/example/pebble/releases/tag/v1.4.0` },
    ]);
    expect(result.ids.release).toBe("7");
    expect(server.release).toMatchObject({ draft: true });
    expect(server.release?.body).toContain("Streak reminders arrive on time.");
    expectNeverCreatesOrPublishes(server.calls);
  });

  it("plan says which release and whether the attachment is new or replaced, with GETs only", async () => {
    const server = fakeForge(forge, { body: "" });
    const ctx = ctxFor(server.fetch);
    expect(await giteaReleaseTarget.plan(ctx, { dir }, settings())).toEqual({
      summary: "Update the release example/pebble v1.4.0",
      actions: ["update the Release body (merge)", `upload ${ASSET} (new)`],
    });
    expect(server.calls.map((c) => c.method)).toEqual(["GET", "GET"]);
    expect(server.release?.body).toBe("");
    await giteaReleaseTarget.publish(ctx, { dir }, settings());
    const before = server.calls.length;
    expect((await giteaReleaseTarget.plan(ctx, { dir }, settings())).actions).toEqual([
      "update the Release body (merge)",
      `replace ${ASSET}`,
    ]);
    expect(server.calls.slice(before).map((c) => c.method)).toEqual(["GET", "GET"]);
  });
});

describe("giteaReleaseTarget safety", () => {
  it("skips the attachment when attach_zip is off, and honors tag and credits settings", async () => {
    const server = fakeForge("gitea", { body: "" });
    const result = await giteaReleaseTarget.publish(
      ctxFor(server.fetch),
      { dir },
      settings({ attach_zip: false, tag: "v1.4.0", credits: false }),
    );
    expect(server.calls.map((c) => c.method)).toEqual(["GET", "PATCH"]);
    expect(server.release?.body).not.toContain("Thanks to");
    expect(result.ids).toEqual({ release: "7" });
  });

  it("uses an instance served under a subpath", async () => {
    const urls: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      urls.push(String(input));
      return new Response("{}", { status: 500 });
    }) as typeof globalThis.fetch;
    await expect(
      giteaReleaseTarget.publish(
        ctxFor(fetch),
        { dir },
        settings({ host: "https://pebble.example.com/git/" }),
      ),
    ).rejects.toThrow("HTTP 500");
    expect(urls).toEqual([
      "https://pebble.example.com/git/api/v1/repos/example/pebble/releases/tags/v1.4.0",
    ]);
  });

  it("needs a token to publish, named by its env var, and sends nothing without one", async () => {
    const server = fakeForge("gitea", { body: "" });
    await expect(
      giteaReleaseTarget.publish(ctxFor(server.fetch, {}), { dir }, settings()),
    ).rejects.toThrow(/set the GITEA_TOKEN environment variable/);
    expect(server.calls).toEqual([]);
  });

  it("never puts the token in an error or a log line", async () => {
    const failing = (async () =>
      new Response("{}", { status: 401, headers: { "x-echo": TOKEN } })) as typeof globalThis.fetch;
    const error = await giteaReleaseTarget
      .publish(ctxFor(failing), { dir }, settings())
      .catch((e: unknown) => e);
    expect(String(error)).toContain("HTTP 401");
    expect(String(error)).toContain("GITEA_TOKEN");
    expect(String(error)).not.toContain(TOKEN);
    expect(logged.join("\n")).not.toContain(TOKEN);
  });

  it.skipIf(process.platform === "win32")(
    "sends nothing when the bundle can't be zipped",
    async () => {
      await symlink(join(dir, "changelog.md"), join(dir, "social", "link.md"));
      const server = fakeForge("gitea", { body: "" });
      await expect(
        giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, settings()),
      ).rejects.toThrow(/symlink/);
      expect(server.calls).toEqual([]);
    },
  );

  it.each([
    ["..", undefined],
    ["v1/../../../releases", undefined],
    ["v1.4.0?x=1", undefined],
    ["v 1", undefined],
    [undefined, "../.."],
  ])("refuses tag %s or version %s that could steer the request path", async (tag, version) => {
    if (version !== undefined)
      await writeBundle(dir, { ...pebble, version }, { "changelog.md": "x\n" });
    const server = fakeForge("gitea", { body: "" });
    const run = giteaReleaseTarget.publish(
      ctxFor(server.fetch),
      { dir },
      settings(tag === undefined ? {} : { tag }),
    );
    await expect(run).rejects.toThrow();
    expect(server.calls).toEqual([]);
  });
});

describe.each(["gitea", "forgejo"] as const)("create_draft_release on %s", (forge) => {
  const on = (overrides: Record<string, unknown> = {}) =>
    settings({ create_draft_release: true, ...overrides });
  const creates = (calls: readonly Recorded[]) =>
    calls.filter((c) => c.method === "POST" && /\/releases\/?$/.test(new URL(c.url).pathname));
  /** Nothing may write a tag or a ref, publish, or change a release's draft state. */
  function expectOnlyADraft(calls: readonly Recorded[]): void {
    for (const call of calls) {
      const url = new URL(call.url);
      expect(url.origin).toBe(HOST);
      expect(url.pathname).not.toMatch(/\/git(\/|$)/);
      // The tag is only ever read.
      if (call.method !== "GET") expect(url.pathname).not.toMatch(/\/(tags|refs)(\/|$)/);
      expect(["GET", "PATCH", "DELETE", "POST"]).toContain(call.method);
      if (call.method === "PATCH") expect(Object.keys(call.json as object)).toEqual(["body"]);
    }
    for (const call of creates(calls)) {
      expect(call.json).toEqual({ tag_name: "v1.4.0", name: "v1.4.0", draft: true });
    }
  }

  it("is off by default", () => {
    expect(settings().create_draft_release).toBe(false);
  });

  it("creates one draft release, writes the body and the zip to it, and records its id", async () => {
    const server = fakeForge(forge, null);
    const result = await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, on());

    expect(creates(server.calls)).toHaveLength(1);
    expectOnlyADraft(server.calls);
    expect(server.release).toMatchObject({ draft: true, prerelease: false });
    expect(server.release?.body).toContain("Streak reminders arrive on time.");
    expect(server.release?.assets.map((a) => a.name)).toEqual([ASSET]);
    expect(result.links).toEqual([
      { label: "Draft Release", url: `${HOST}/example/pebble/releases/tag/v1.4.0` },
    ]);
    expect(result.ids).toEqual({ release: "7", asset: "100" });
  });

  it("a re-run with the recorded id updates the same draft and creates none", async () => {
    const server = fakeForge(forge, null);
    const first = await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, on());
    server.calls.length = 0;
    await writePebble("Reminders respect quiet hours.");
    const second = await giteaReleaseTarget.publish(
      ctxFor(server.fetch),
      { dir },
      on({ existing: first.ids }),
    );

    expect(creates(server.calls)).toEqual([]);
    expectOnlyADraft(server.calls);
    // Found by its recorded id: the release list is not read.
    expect(routes(server.calls)).not.toContain("GET /releases");
    expect(second.ids.release).toBe("7");
    expect(server.release?.body).toContain("Reminders respect quiet hours.");
    expect(server.release?.assets.map((a) => a.name)).toEqual([ASSET]);
    expect(server.release).toMatchObject({ draft: true });
  });

  it("a draft already there for the tag is found in the list and none is created", async () => {
    const server = fakeForge(forge, { body: null, draft: true });
    const result = await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, on());

    expect(creates(server.calls)).toEqual([]);
    expectOnlyADraft(server.calls);
    expect(routes(server.calls)).toContain("GET /releases");
    expect(new URL(server.calls[1]?.url ?? HOST).search).toBe("?draft=true&limit=50&page=1");
    expect(result.links[0]?.label).toBe("Draft Release");
  });

  it("a published release is updated as before, and none is created", async () => {
    const server = fakeForge(forge, { body: TOOL_NOTES });
    const result = await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, on());

    expectNeverCreatesOrPublishes(server.calls);
    expect(result.links[0]?.label).toBe("Release");
    expect(server.release).toMatchObject({ draft: false });
  });

  it("a recorded id of a release for another tag is not used", async () => {
    const server = fakeForge(forge, null);
    await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, on());
    server.calls.length = 0;
    await expect(
      giteaReleaseTarget.publish(
        ctxFor(server.fetch),
        { dir },
        settings({ tag: "v9.9.9", existing: { release: "7" } }),
      ),
    ).rejects.toThrow('No release for tag "v9.9.9" in example/pebble.');
    expect(server.calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("stops, creating nothing, when the release list cannot be read", async () => {
    const calls: string[] = [];
    const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
      calls.push(init.method ?? "GET");
      return new Response(JSON.stringify({ message: "x" }), {
        status: String(input).includes("/releases/tags/") ? 404 : 500,
      });
    }) as typeof globalThis.fetch;
    await expect(giteaReleaseTarget.publish(ctxFor(fetch), { dir }, on())).rejects.toThrow(
      "Gitea request failed with HTTP 500 for /api/v1/repos/example/pebble/releases.",
    );
    expect(calls).toEqual(["GET", "GET"]);
    // With the setting off the same failure is the plain answer that names the command.
    await expect(giteaReleaseTarget.publish(ctxFor(fetch), { dir }, settings())).rejects.toThrow(
      'No release for tag "v1.4.0" in example/pebble.',
    );
    // The look that failed is said, so the cause is not hidden behind the plain error.
    expect(logged).toContain(
      "Could not look for a draft release: Gitea request failed with HTTP 500 for /api/v1/repos/example/pebble/releases.",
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
      giteaReleaseTarget.publish({ ...ctxFor(fetch), signal: stop.signal }, { dir }, settings()),
    ).rejects.toThrow("cancelled");
  });

  it("a plan without a token says a draft cannot be seen", async () => {
    const server = fakeForge(forge, { body: null, draft: true });
    const plan = await giteaReleaseTarget.plan(ctxFor(server.fetch, {}), { dir }, on());
    expect(plan.summary).toBe("Create a draft release example/pebble v1.4.0");
    expect(logged).toContain(
      "GITEA_TOKEN is not set, so a draft release for v1.4.0 cannot be seen: publish may find and update one.",
    );
    logged.length = 0;
    await giteaReleaseTarget.plan(ctxFor(server.fetch), { dir }, on());
    expect(logged).toEqual([]);
  });

  it("refuses to go on when the server answers with a release that is not a draft", async () => {
    const server = fakeForge(forge, null);
    const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
      // A server that ignores the draft flag that was asked for.
      const asked = init.method === "POST" && typeof init.body === "string";
      return server.fetch(
        input,
        asked
          ? { ...init, body: JSON.stringify({ ...JSON.parse(String(init.body)), draft: false }) }
          : init,
      );
    }) as typeof globalThis.fetch;
    await expect(giteaReleaseTarget.publish(ctxFor(fetch), { dir }, on())).rejects.toThrow(
      "Gitea answered with a release that is not a draft",
    );
    expect(server.calls.filter((c) => c.method === "PATCH")).toEqual([]);
  });

  it("plan says a draft would be created, and creates nothing", async () => {
    const server = fakeForge(forge, null);
    expect(await giteaReleaseTarget.plan(ctxFor(server.fetch), { dir }, on())).toEqual({
      summary: "Create a draft release example/pebble v1.4.0",
      actions: [
        "create a draft Release (new)",
        "write the Release body (merge)",
        `upload ${ASSET} (new)`,
      ],
    });
    expect(server.calls.every((c) => c.method === "GET")).toBe(true);
    expect(server.release).toBeNull();

    await expect(
      giteaReleaseTarget.plan(ctxFor(server.fetch), { dir }, settings()),
    ).rejects.toThrow("Create it with: tea release create --tag v1.4.0 --draft");
  });
});

describe.each(["gitea", "forgejo"] as const)("image_assets on %s", (forge) => {
  const withImages: ReleaseBundle = {
    ...pebble,
    outputs: {
      changelog: { path: "changelog.md" },
      social: [{ channel: "x", path: "social/x.md", images: ["images/social-x.png"] }],
      images: [{ path: "images/social-x.png", kind: "template" }],
      email: { path: "email.md", images: ["images/email-header.png"] },
    },
  };
  const X = "images-social-x.png";
  const HEADER = "images-email-header.png";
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
      "email.md": "# Pebble 1.4.0\n\nStreak reminders.\n",
    });
    await mkdir(join(dir, "images"), { recursive: true });
    await writeFile(join(dir, "images/social-x.png"), "x-png-bytes");
    await writeFile(join(dir, "images/email-header.png"), "header-png-bytes");
  });

  it("is off by default", async () => {
    const server = fakeForge(forge, { body: "" });
    const result = await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, settings());
    expect(uploads(server.calls)).toEqual([[ASSET, "application/zip"]]);
    expect(result).not.toHaveProperty("images");
  });

  it("uploads each image as an attachment and returns an address by tag and name", async () => {
    const server = fakeForge(forge, { body: "" });
    const result = await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, on());
    expect(uploads(server.calls)).toEqual([
      [ASSET, "application/zip"],
      [HEADER, "image/png"],
      [X, "image/png"],
    ]);
    expect(result.images).toEqual({
      urls: {
        "images/email-header.png": `${HOST}/example/pebble/releases/download/v1.4.0/${HEADER}`,
        "images/social-x.png": `${HOST}/example/pebble/releases/download/v1.4.0/${X}`,
      },
    });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("builds the address under the host's subpath, with the tag and the name escaped", () => {
    const client = {
      apiUrl: "https://pebble.example.com/git/api/v1",
      owner: "example",
      repo: "pebble",
      token: undefined,
      tokenEnv: "GITEA_TOKEN",
    };
    expect(assetDownloadUrl(client, "web/v1.4.0", "images-social x.png")).toBe(
      "https://pebble.example.com/git/example/pebble/releases/download/web%2Fv1.4.0/images-social%20x.png",
    );
  });

  it("a re-run ends with one attachment of each name", async () => {
    const server = fakeForge(forge, { body: "" });
    const before = await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, on());
    const first = server.release?.assets.map((asset) => asset.id) ?? [];
    const after = await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, on());
    // The address a draft made by the first run links still answers after the second.
    expect(after.images).toEqual(before.images);
    expect(server.release?.assets.map((asset) => asset.name).sort()).toEqual(
      [ASSET, HEADER, X].sort(),
    );
    expect(server.release?.assets.some((asset) => first.includes(asset.id))).toBe(false);
  });

  it("a draft Release gets the attachments, stays a draft, and hands on no address", async () => {
    const server = fakeForge(forge, { body: "", draft: true });
    const result = await giteaReleaseTarget.publish(ctxFor(server.fetch), { dir }, on());
    expect(server.release?.assets.map((asset) => asset.name).sort()).toEqual(
      [ASSET, HEADER, X].sort(),
    );
    expect(result.images).toEqual({ urls: {}, unavailable: "draft" });
    expect(server.release?.draft).toBe(true);
    for (const call of server.calls) expect(call.json ?? {}).not.toHaveProperty("draft");
  });

  it("a repository that is not public, or cannot be read, hands on no address", async () => {
    const closed = fakeForge(forge, { body: "" }, "private");
    expect((await giteaReleaseTarget.publish(ctxFor(closed.fetch), { dir }, on())).images).toEqual({
      urls: {},
      unavailable: "private",
    });
    // Not private itself, but its owner is: it answers only to a login.
    const internal = fakeForge(forge, { body: "" }, "internal");
    expect(
      (await giteaReleaseTarget.publish(ctxFor(internal.fetch), { dir }, on())).images,
    ).toEqual({ urls: {}, unavailable: "private" });
    const unread = fakeForge(forge, { body: "" }, "hidden");
    expect((await giteaReleaseTarget.publish(ctxFor(unread.fetch), { dir }, on())).images).toEqual({
      urls: {},
      unavailable: "unknown",
    });
  });

  it("plan counts the image assets and changes nothing", async () => {
    const server = fakeForge(forge, { body: "" });
    const plan = await giteaReleaseTarget.plan(ctxFor(server.fetch), { dir }, on());
    expect(plan.actions).toContain("upload 2 image asset(s) (2 new, 0 replaced)");
    expect(server.calls.every((call) => call.method === "GET")).toBe(true);
  });
});
