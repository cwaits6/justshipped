// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundle, zipBundle } from "@justshipped/core";
import type { Ctx, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gitlabReleaseTarget } from "./index";

const START = "<!-- justshipped:start -->";
const END = "<!-- justshipped:end -->";
const TOKEN = "pebble-test-token-value";
const ZIP = "Pebble-1.4.0-bundle.zip";
const GITLAB = "https://gitlab.com";
const SELF_MANAGED = "https://gitlab.pebble.example.com";
const PROJECT = "/api/v4/projects/example%2Fpebble";
const RELEASE = `${PROJECT}/releases/v1.4.0`;
const PACKAGE_FOLDER = `${PROJECT}/packages/generic/justshipped-bundle/1.4.0`;
const PACKAGE = `${PACKAGE_FOLDER}/${ZIP}`;
const TOOL_NOTES =
  "## [1.4.0](https://gitlab.com/example/pebble/-/compare/v1.3.0...v1.4.0)\n\n### Features\n\n* streak reminders ([!12](https://gitlab.com/example/pebble/-/merge_requests/12))";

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
      id: "mr:gitlab:12",
      source: "gitlab",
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

/** A recorded payload, with gitlab.com addresses moved to the host under test. */
function recorded<T>(name: string, host: string): T {
  const text = readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8");
  return JSON.parse(text.replaceAll(GITLAB, host.replace(/\/+$/, ""))) as T;
}

interface Recorded {
  method: string;
  url: string;
  path: string;
  privateToken: string | null;
  jobToken: string | null;
  json?: unknown;
  bytes?: Uint8Array;
  type?: string | null;
}

interface FakeLink {
  id: number;
  name: string;
  url: string;
  link_type?: string;
}

interface FakeRelease {
  description: string | null;
  released_at: string;
  name: string;
  _links: { self: string };
}

/**
 * An in-memory GitLab at `host` holding at most one release, seeded from recorded payloads;
 * every request is recorded, and a request to any other host fails.
 */
function fakeGitLab(
  initial: { description: string | null } | null,
  host = GITLAB,
  /** How the project answers: its recorded payload changed, or `members` for a token only. */
  project: Record<string, unknown> | "members" = {},
) {
  const calls: Recorded[] = [];
  let nextLinkId = 100;
  const release: FakeRelease | null =
    initial === null
      ? null
      : { ...recorded<FakeRelease>("release", host), description: initial.description };
  const state = {
    links: release === null ? [] : recorded<FakeLink[]>("links", host),
    uploads: [] as string[],
  };
  const reply = (status: number, value?: unknown) =>
    new Response(value === undefined ? null : JSON.stringify(value), { status });

  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    const call: Recorded = {
      method,
      url: url.toString(),
      path: url.pathname,
      privateToken: headers.get("private-token"),
      jobToken: headers.get("job-token"),
    };
    if (typeof init.body === "string") call.json = JSON.parse(init.body);
    else if (init.body instanceof Uint8Array) {
      call.bytes = init.body;
      call.type = headers.get("content-type");
    }
    calls.push(call);
    if (url.origin !== new URL(host).origin) throw new Error(`Unexpected request to ${url}`);

    const prefix = new URL(host).pathname.replace(/\/+$/, "");
    const route = `${method} ${url.pathname.slice(prefix.length)}`;
    if (route === `GET ${RELEASE}`) {
      if (release === null) return reply(404, { message: "404 Not Found" });
      return reply(200, release);
    }
    if (route === `GET ${PROJECT}`) {
      // A job token may not read the project; nobody in particular may read a public one.
      if (call.jobToken !== null) return reply(403, { message: "403 Forbidden" });
      if (project === "members") {
        return call.privateToken === null
          ? reply(404, { message: "404 Project Not Found" })
          : reply(200, { ...recorded<object>("project", host), visibility: "private" });
      }
      return reply(200, { ...recorded<object>("project", host), ...project });
    }
    if (release === null) return reply(404, { message: "404 Not Found" });
    if (route === `PUT ${RELEASE}`) {
      // Only the description is editable here; the plugin must never send anything else.
      const put = call.json as { description?: unknown };
      if (typeof put.description === "string") release.description = put.description;
      return reply(200, release);
    }
    if (route === `GET ${RELEASE}/assets/links`) {
      const perPage = Number(url.searchParams.get("per_page") ?? 20);
      const page = Number(url.searchParams.get("page") ?? 1);
      return reply(200, state.links.slice((page - 1) * perPage, page * perPage));
    }
    if (route === `POST ${RELEASE}/assets/links`) {
      const link = call.json as Omit<FakeLink, "id">;
      if (state.links.some((l) => l.name === link.name)) {
        return reply(400, { message: { name: ["has already been taken"] } });
      }
      const created = { id: nextLinkId++, ...link };
      state.links.push(created);
      return reply(201, created);
    }
    const one = new RegExp(`^(PUT|DELETE) ${RELEASE.replaceAll(".", "\\.")}/assets/links/(\\d+)$`);
    const match = one.exec(route);
    if (match) {
      const existing = state.links.find((l) => l.id === Number(match[2]));
      if (existing === undefined) return reply(404, { message: "404 Not Found" });
      if (match[1] === "DELETE") {
        state.links = state.links.filter((l) => l !== existing);
        return reply(200, existing);
      }
      // Copy the editable fields one by one, as the real API does; the id is never taken from the body.
      const put = call.json as Partial<Omit<FakeLink, "id">>;
      if (typeof put.name === "string") existing.name = put.name;
      if (typeof put.url === "string") existing.url = put.url;
      if (typeof put.link_type === "string") existing.link_type = put.link_type;
      return reply(200, existing);
    }
    if (route === `PUT ${PACKAGE}` || route.startsWith(`PUT ${PACKAGE_FOLDER}/images-`)) {
      state.uploads.push(url.toString());
      return reply(201, { message: "201 Created" });
    }
    return reply(500, { message: `unexpected ${route}` });
  }) as typeof globalThis.fetch;

  return { fetch, calls, release, state };
}

let root: string;
let dir: string;
const logged: string[] = [];

function ctxFor(
  fetch: typeof globalThis.fetch,
  env: Record<string, string> = { GITLAB_TOKEN: TOKEN },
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
  return gitlabReleaseTarget.settings.parse({ project: "example/pebble", ...overrides });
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
  return calls.map((call) => `${call.method} ${call.path}`);
}

/** No request may create a release or change anything of one but its description. */
function expectNeverCreatesOrPublishes(calls: readonly Recorded[]): void {
  for (const call of calls) {
    expect(call.method === "POST" && /\/releases\/?$/.test(call.path)).toBe(false);
    expect(["GET", "PUT", "DELETE", "POST"]).toContain(call.method);
    if (call.method === "PUT" && call.path.endsWith("/releases/v1.4.0")) {
      expect(Object.keys(call.json as object)).toEqual(["description"]);
    }
    if (call.method === "POST")
      expect(call.path.endsWith("/releases/v1.4.0/assets/links")).toBe(true);
    if (call.json !== undefined) {
      for (const key of ["tag_name", "ref", "released_at", "milestones", "tag_message"]) {
        expect(call.json).not.toHaveProperty(key);
      }
    }
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-target-gitlab-release-"));
  dir = join(root, "1.4.0");
  logged.length = 0;
  await writePebble("Streak reminders arrive on time.");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("gitlabReleaseTarget", () => {
  it("declares its id and capabilities", () => {
    expect(gitlabReleaseTarget.id).toBe("gitlab-release");
    expect(gitlabReleaseTarget.capabilities).toEqual({
      drafts: false,
      approval: false,
      media: "upload",
      channels: [],
    });
    expect(settings()).toMatchObject({
      token_env: "GITLAB_TOKEN",
      host: "https://gitlab.com",
      attach_zip: true,
      mode: "merge",
    });
  });

  it("first run: writes the description, uploads the zip and links it", async () => {
    const gitlab = fakeGitLab({ description: "" });
    const result = await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, settings());

    expect(routes(gitlab.calls)).toEqual([
      `GET ${RELEASE}`,
      `PUT ${RELEASE}`,
      `PUT ${PACKAGE}`,
      `GET ${RELEASE}/assets/links`,
      `POST ${RELEASE}/assets/links`,
    ]);
    const body = gitlab.release?.description ?? "";
    expect(count(body, START)).toBe(1);
    expect(count(body, END)).toBe(1);
    expect(body).toContain("- Streak reminders arrive on time.");
    expect(body).not.toContain("app: Pebble");
    expect(body).toContain("Thanks to river.");
    expect(
      Buffer.from(gitlab.calls[2]?.bytes as Uint8Array).equals(Buffer.from(await zipBundle(dir))),
    ).toBe(true);
    expect(gitlab.state.links.at(-1)).toEqual({
      id: 100,
      name: ZIP,
      url: `${GITLAB}${PACKAGE}`,
      link_type: "package",
    });
    // The links the release already had are left alone.
    expect(gitlab.state.links.map((link) => link.id)).toEqual([41, 42, 100]);
    expect(result).toEqual({
      links: [{ label: "Release", url: "https://gitlab.com/example/pebble/-/releases/v1.4.0" }],
      ids: { release: "v1.4.0", link: "100" },
    });
    expect(gitlab.calls.every((c) => c.privateToken === TOKEN && c.jobToken === null)).toBe(true);
    expectNeverCreatesOrPublishes(gitlab.calls);
  });

  it("re-run: replaces the marked description and the link, duplicating neither", async () => {
    const gitlab = fakeGitLab({ description: "" });
    await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, settings());
    await writePebble("Reminders now follow your time zone.");
    const first = gitlab.calls.length;
    const result = await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, settings());

    const body = gitlab.release?.description ?? "";
    expect(count(body, START)).toBe(1);
    expect(count(body, END)).toBe(1);
    expect(body).toContain("Reminders now follow your time zone.");
    expect(body).not.toContain("Streak reminders arrive on time.");
    expect(gitlab.state.links.filter((link) => link.name === ZIP)).toEqual([
      { id: 100, name: ZIP, url: `${GITLAB}${PACKAGE}`, link_type: "package" },
    ]);
    expect(gitlab.state.links).toHaveLength(3);
    expect(routes(gitlab.calls.slice(first))).toEqual([
      `GET ${RELEASE}`,
      `PUT ${RELEASE}`,
      `PUT ${PACKAGE}`,
      `GET ${RELEASE}/assets/links`,
      `PUT ${RELEASE}/assets/links/100`,
    ]);
    expect(result.ids).toEqual({ release: "v1.4.0", link: "100" });
    expectNeverCreatesOrPublishes(gitlab.calls);
  });

  it("merge_layout collapse folds the release tool's notes, once across runs", async () => {
    const gitlab = fakeGitLab({ description: TOOL_NOTES });
    const collapse = settings({ merge_layout: "collapse" });
    await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, collapse);
    await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, collapse);

    const body = gitlab.release?.description ?? "";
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
    const gitlab = fakeGitLab({ description: TOOL_NOTES });
    const first = settings({ merge_layout: "public_first" });
    await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, first);
    await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, first);

    const body = gitlab.release?.description ?? "";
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
    const gitlab = fakeGitLab({ description: TOOL_NOTES });
    await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, settings());
    await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, settings());

    const body = gitlab.release?.description ?? "";
    expect(body.startsWith(`${TOOL_NOTES}\n\n${START}\n`)).toBe(true);
    expect(body.endsWith(END)).toBe(true);
    expect(count(body, START)).toBe(1);
    expect(count(body, END)).toBe(1);
    expect(gitlab.state.links.filter((link) => link.name === ZIP)).toHaveLength(1);
    expectNeverCreatesOrPublishes(gitlab.calls);
  });

  it("replace mode writes only our description", async () => {
    const gitlab = fakeGitLab({ description: TOOL_NOTES });
    await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, settings({ mode: "replace" }));

    const body = gitlab.release?.description ?? "";
    expect(body.startsWith(START)).toBe(true);
    expect(body).not.toContain("### Features");
    expectNeverCreatesOrPublishes(gitlab.calls);
  });

  it("leaves the release's name and date untouched", async () => {
    const gitlab = fakeGitLab({ description: null });
    await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, settings());
    expect(gitlab.release).toMatchObject({
      name: "Pebble 1.4.0",
      released_at: "2026-11-30T11:00:00.000Z",
    });
  });

  it("a tag that is not safe to paste is not put in the command", async () => {
    const fetch = (async () =>
      new Response(JSON.stringify({ message: "404 Not Found" }), {
        status: 404,
      })) as typeof globalThis.fetch;
    for (const tag of ["v1.4.0;id", "-v1.4.0", "v$(id)"]) {
      await expect(
        gitlabReleaseTarget.publish(ctxFor(fetch), { dir }, settings({ tag })),
      ).rejects.toThrow(/Create it with: glab release create <tag>$/);
    }
  });

  it("a missing release is an error and nothing is created or written", async () => {
    const gitlab = fakeGitLab(null);
    await expect(
      gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, settings()),
    ).rejects.toThrow(
      'No release for tag "v1.4.0" in example/pebble. Create it with: glab release create v1.4.0',
    );
    await expect(
      gitlabReleaseTarget.plan(ctxFor(gitlab.fetch), { dir }, settings()),
    ).rejects.toThrow(/Create it with: glab release create v1\.4\.0$/);
    expect(routes(gitlab.calls)).toEqual([`GET ${RELEASE}`, `GET ${RELEASE}`]);
    expect(gitlab.state.uploads).toEqual([]);
    expectNeverCreatesOrPublishes(gitlab.calls);
  });

  it.each([
    [SELF_MANAGED, SELF_MANAGED],
    ["https://pebble.example.com/gitlab/", "https://pebble.example.com/gitlab"],
  ])("sends every request, and the link, to the self-managed host %s", async (host, base) => {
    const gitlab = fakeGitLab({ description: "" }, host);
    const ctx = ctxFor(gitlab.fetch);
    await gitlabReleaseTarget.plan(ctx, { dir }, settings({ host }));
    const result = await gitlabReleaseTarget.publish(ctx, { dir }, settings({ host }));
    await gitlabReleaseTarget.publish(ctx, { dir }, settings({ host }));

    expect(gitlab.calls.length).toBeGreaterThan(10);
    for (const call of gitlab.calls) {
      expect(call.url.startsWith(`${base}${PROJECT}/`)).toBe(true);
      expect(call.url).not.toContain("gitlab.com");
    }
    expect(gitlab.state.uploads).toEqual([`${base}${PACKAGE}`, `${base}${PACKAGE}`]);
    expect(gitlab.state.links.filter((link) => link.name === ZIP)).toEqual([
      { id: 100, name: ZIP, url: `${base}${PACKAGE}`, link_type: "package" },
    ]);
    expect(result.links).toEqual([
      { label: "Release", url: `${base}/example/pebble/-/releases/v1.4.0` },
    ]);
    expectNeverCreatesOrPublishes(gitlab.calls);
  });

  it("builds the release address itself when the reported one is on another host", async () => {
    const gitlab = fakeGitLab({ description: "" });
    if (gitlab.release) gitlab.release._links.self = "https://pebble.example.com/elsewhere";
    const result = await gitlabReleaseTarget.publish(
      ctxFor(gitlab.fetch),
      { dir },
      settings({ attach_zip: false }),
    );
    expect(result.links[0]?.url).toBe("https://gitlab.com/example/pebble/-/releases/v1.4.0");
  });

  it("skips the zip when attach_zip is off, and honors tag and credits settings", async () => {
    const gitlab = fakeGitLab({ description: "" });
    const result = await gitlabReleaseTarget.publish(
      ctxFor(gitlab.fetch),
      { dir },
      settings({ attach_zip: false, tag: "v1.4.0", credits: false }),
    );
    expect(gitlab.calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
    expect(gitlab.release?.description).not.toContain("Thanks to");
    expect(result.ids).toEqual({ release: "v1.4.0" });
  });

  it("plan says which release and whether the link is new or replaced, with GETs only", async () => {
    const gitlab = fakeGitLab({ description: "" });
    const ctx = ctxFor(gitlab.fetch);
    expect(await gitlabReleaseTarget.plan(ctx, { dir }, settings())).toEqual({
      summary: "Update the release example/pebble v1.4.0",
      actions: ["update the Release description (merge)", `upload ${ZIP} (new)`],
    });
    await gitlabReleaseTarget.publish(ctx, { dir }, settings());
    const before = gitlab.calls.length;
    expect((await gitlabReleaseTarget.plan(ctx, { dir }, settings())).actions).toEqual([
      "update the Release description (merge)",
      `replace ${ZIP}`,
    ]);
    expect(gitlab.calls.slice(before).map((c) => c.method)).toEqual(["GET", "GET"]);
    expect(gitlab.calls.slice(0, 2).map((c) => c.method)).toEqual(["GET", "GET"]);
  });

  it("needs a token to publish, named by its env var, and sends nothing without one", async () => {
    const gitlab = fakeGitLab({ description: "" });
    await expect(
      gitlabReleaseTarget.publish(ctxFor(gitlab.fetch, {}), { dir }, settings()),
    ).rejects.toThrow(/set the GITLAB_TOKEN environment variable/);
    expect(gitlab.calls).toEqual([]);
  });

  it("sends a CI job token in the JOB-TOKEN header", async () => {
    const gitlab = fakeGitLab({ description: "" });
    await gitlabReleaseTarget.publish(
      ctxFor(gitlab.fetch, { CI_JOB_TOKEN: TOKEN }),
      { dir },
      settings({ token_env: "CI_JOB_TOKEN" }),
    );
    expect(gitlab.calls).toHaveLength(5);
    expect(gitlab.calls.every((c) => c.jobToken === TOKEN && c.privateToken === null)).toBe(true);
  });

  it("never puts the token in a log line, a result, a request address or body", async () => {
    const gitlab = fakeGitLab({ description: "" });
    const ctx = ctxFor(gitlab.fetch);
    const planned = await gitlabReleaseTarget.plan(ctx, { dir }, settings());
    const result = await gitlabReleaseTarget.publish(ctx, { dir }, settings());
    expect(JSON.stringify([planned, result, logged])).not.toContain(TOKEN);
    for (const call of gitlab.calls) {
      expect(call.url).not.toContain(TOKEN);
      expect(JSON.stringify(call.json ?? null)).not.toContain(TOKEN);
    }
    expect(gitlab.release?.description).not.toContain(TOKEN);
  });

  it("never puts the token in an error", async () => {
    for (const status of [401, 403, 500]) {
      const failing = (async () =>
        new Response("{}", { status, headers: { "x-echo": TOKEN } })) as typeof globalThis.fetch;
      const error = await gitlabReleaseTarget
        .publish(ctxFor(failing), { dir }, settings())
        .catch((e: unknown) => e);
      expect(String(error)).toContain(`HTTP ${status}`);
      if (status !== 500) expect(String(error)).toContain("GITLAB_TOKEN");
      expect(String(error)).not.toContain(TOKEN);
    }
    expect(logged.join("\n")).not.toContain(TOKEN);
  });

  it("finds and replaces a same-named link past the first page of links", async () => {
    const gitlab = fakeGitLab({ description: "" });
    for (let id = 1000; id < 1150; id++) {
      gitlab.state.links.push({ id, name: `other-${id}`, url: `https://pebble.example.com/${id}` });
    }
    gitlab.state.links.push({ id: 900, name: ZIP, url: "https://pebble.example.com/old.zip" });

    expect(
      (await gitlabReleaseTarget.plan(ctxFor(gitlab.fetch), { dir }, settings())).actions,
    ).toContain(`replace ${ZIP}`);
    const result = await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, settings());
    expect(gitlab.state.links.filter((link) => link.name === ZIP)).toEqual([
      { id: 900, name: ZIP, url: `${GITLAB}${PACKAGE}`, link_type: "package" },
    ]);
    expect(gitlab.state.links).toHaveLength(153);
    expect(result.ids.link).toBe("900");
    expect(gitlab.calls.filter((c) => c.url.includes("page=2")).length).toBeGreaterThan(0);
    expect(gitlab.calls.some((c) => c.method === "POST")).toBe(false);
    expectNeverCreatesOrPublishes(gitlab.calls);
  });

  it("collapses links that already share the name into one", async () => {
    const gitlab = fakeGitLab({ description: "" });
    gitlab.state.links.push(
      { id: 900, name: ZIP, url: "https://pebble.example.com/old.zip" },
      { id: 901, name: ZIP, url: "https://pebble.example.com/older.zip" },
    );
    await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, settings());
    expect(gitlab.state.links.filter((link) => link.name === ZIP)).toEqual([
      { id: 900, name: ZIP, url: `${GITLAB}${PACKAGE}`, link_type: "package" },
    ]);
    expect(gitlab.state.links).toHaveLength(3);
    expectNeverCreatesOrPublishes(gitlab.calls);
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
    const gitlab = fakeGitLab({ description: "" });
    const chosen = settings(tag === undefined ? {} : { tag });
    await expect(
      gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, chosen),
    ).rejects.toThrow();
    await expect(gitlabReleaseTarget.plan(ctxFor(gitlab.fetch), { dir }, chosen)).rejects.toThrow();
    expect(gitlab.calls).toEqual([]);
  });

  it("refuses project and host settings that could steer the request or leak the token", () => {
    for (const project of ["../..", "example/..", "./pebble", "pebble", "example/pebble?x"]) {
      expect(gitlabReleaseTarget.settings.safeParse({ project }).success).toBe(false);
    }
    for (const host of [
      "http://gitlab.com",
      "https://gitlab.com?x=1",
      "https://gitlab.com#x",
      "https://user:pass@gitlab.com",
      "https://:pass@gitlab.com",
      "https://gitlab.com?",
      "https://gitlab.com/#",
      "not-a-url",
      "file:///etc",
    ]) {
      expect(
        gitlabReleaseTarget.settings.safeParse({ project: "example/pebble", host }).success,
      ).toBe(false);
    }
    for (const project of ["77", "example/apps/pebble"]) {
      expect(gitlabReleaseTarget.settings.safeParse({ project, host: SELF_MANAGED }).success).toBe(
        true,
      );
    }
  });
});

describe("image_assets", () => {
  const withImages: ReleaseBundle = {
    ...pebble,
    outputs: {
      changelog: { path: "changelog.md" },
      social: [{ channel: "x", path: "social/x.md", images: ["images/social-x.png"] }],
      images: [{ path: "images/social-x.png", kind: "template" }],
      post: { path: "post.md", images: ["images/post.webp"] },
    },
  };
  const X = "images-social-x.png";
  const POST = "images-post.webp";
  const at = (name: string, host = GITLAB) => `${host}${PACKAGE_FOLDER}/${name}`;
  const on = (overrides: Record<string, unknown> = {}) =>
    settings({ image_assets: true, ...overrides });
  const uploads = (calls: readonly Recorded[]) =>
    calls
      .filter((call) => call.bytes !== undefined)
      .map((call) => [call.method, call.path.split("/").pop(), call.type]);
  const imageLinks = (links: readonly FakeLink[]) =>
    links.filter((link) => link.link_type === "image").map(({ name, url }) => ({ name, url }));

  beforeEach(async () => {
    await writeBundle(dir, withImages, {
      "changelog.md": changelog("Streak reminders arrive on time."),
      "social/x.md": "Pebble 1.4.0 is out.\n",
      "post.md": "# Pebble 1.4.0\n\nStreak reminders.\n",
    });
    await mkdir(join(dir, "images"), { recursive: true });
    await writeFile(join(dir, "images/social-x.png"), "x-png-bytes");
    await writeFile(join(dir, "images/post.webp"), "post-webp-bytes");
  });

  it("is off by default", async () => {
    const gitlab = fakeGitLab({ description: "" });
    const result = await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, settings());
    expect(uploads(gitlab.calls)).toEqual([["PUT", ZIP, "application/zip"]]);
    expect(result).not.toHaveProperty("images");
    expect(gitlab.calls.map((call) => call.path)).not.toContain(PROJECT);
  });

  it("stores each image as a package file, links it as an image, and returns the addresses", async () => {
    const gitlab = fakeGitLab({ description: "" });
    const result = await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, on());
    expect(uploads(gitlab.calls)).toEqual([
      ["PUT", ZIP, "application/zip"],
      ["PUT", POST, "image/webp"],
      ["PUT", X, "image/png"],
    ]);
    expect(imageLinks(gitlab.state.links)).toEqual([
      { name: POST, url: at(POST) },
      { name: X, url: at(X) },
    ]);
    expect(result.images).toEqual({
      urls: { "images/post.webp": at(POST), "images/social-x.png": at(X) },
    });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it("a re-run updates each image's link in place and adds none", async () => {
    const gitlab = fakeGitLab({ description: "" });
    await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, on());
    const first = gitlab.state.links.map((link) => link.id);
    gitlab.calls.length = 0;
    await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, on());
    expect(gitlab.state.links.map((link) => link.id)).toEqual(first);
    expect(gitlab.calls.filter((call) => call.method === "POST")).toEqual([]);
    expect(imageLinks(gitlab.state.links)).toHaveLength(2);
  });

  it("uses the configured host for the addresses", async () => {
    const gitlab = fakeGitLab({ description: "" }, SELF_MANAGED);
    const result = await gitlabReleaseTarget.publish(
      ctxFor(gitlab.fetch),
      { dir },
      on({ host: SELF_MANAGED }),
    );
    expect(result.images?.urls["images/social-x.png"]).toBe(at(X, SELF_MANAGED));
  });

  it("a project that is not public, or whose registry is members only, hands on no address", async () => {
    for (const project of [
      { visibility: "private" },
      { visibility: "internal" },
      { package_registry_access_level: "private" },
      { package_registry_access_level: "disabled" },
    ]) {
      const gitlab = fakeGitLab({ description: "" }, GITLAB, project);
      const result = await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, on());
      expect(result.images, JSON.stringify(project)).toEqual({ urls: {}, unavailable: "private" });
    }
  });

  it("a public project whose answer does not say how the registry is kept is not taken for public", async () => {
    for (const level of [undefined, null]) {
      const gitlab = fakeGitLab({ description: "" }, GITLAB, {
        package_registry_access_level: level,
      });
      const result = await gitlabReleaseTarget.publish(ctxFor(gitlab.fetch), { dir }, on());
      expect(result.images).toEqual({ urls: {}, unavailable: "unknown" });
    }
  });

  it("a job token that may not read the project: a public one is asked for without a token", async () => {
    const env = { CI_JOB_TOKEN: TOKEN };
    const open = fakeGitLab({ description: "" });
    const result = await gitlabReleaseTarget.publish(
      ctxFor(open.fetch, env),
      { dir },
      on({ token_env: "CI_JOB_TOKEN" }),
    );
    expect(Object.keys(result.images?.urls ?? {})).toHaveLength(2);
    const reads = open.calls.filter((call) => call.method === "GET" && call.path === PROJECT);
    expect(reads.map((call) => call.jobToken)).toEqual([TOKEN, null]);

    const closed = fakeGitLab({ description: "" }, GITLAB, "members");
    expect(
      (
        await gitlabReleaseTarget.publish(
          ctxFor(closed.fetch, env),
          { dir },
          on({ token_env: "CI_JOB_TOKEN" }),
        )
      ).images,
    ).toEqual({ urls: {}, unavailable: "unknown" });
  });

  it("plan counts the image assets and changes nothing", async () => {
    const gitlab = fakeGitLab({ description: "" });
    const plan = await gitlabReleaseTarget.plan(ctxFor(gitlab.fetch), { dir }, on());
    expect(plan.actions).toContain("upload 2 image asset(s) (2 new, 0 replaced)");
    expect(gitlab.calls.every((call) => call.method === "GET")).toBe(true);
  });
});
