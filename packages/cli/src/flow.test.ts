// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createGitRunner, type GitRunner, NO_ORIGIN_REMOTE } from "@justshipped/core";
import { fakeModel, fakeVoice, isolatedGitEnv } from "@justshipped/core/testing";
import { defineRendererPlugin, defineVideoPlugin, type VideoRequest } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { VISUALS } from "./registry";
import { type RunEnv, run } from "./run";

const EVENTS = fileURLToPath(new URL("../../core/src/flow/fixtures/events/", import.meta.url));
const NOW = new Date("2026-05-04T12:00:00.000Z");
const REPO = "example/pebble";
const BOT = "github-actions[bot]";
const TOKEN = "pebble-test-token-value";
const BRANCH = "justshipped/1.2.0";
const TOOL_BRANCH = "release-please--branches--main--components--pebble";
const EDIT = "Reminders now arrive in the evening, when you are most likely to forget.";
const author = { name: "Pebble Maintainer", email: "maintainer@pebble.example.com" };

const CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
release:
  tool: release-please
sources:
  - plugin: git
  - plugin: github
outputs:
  social: { channels: [bluesky] }
targets:
  - plugin: github-release
`;
const TOOL_NOTES = `# Changelog

## [1.2.0](https://github.com/example/pebble/compare/v1.1.0...v1.2.0) (2026-05-04)

### Features

* add streak reminders ([#12](https://github.com/example/pebble/issues/12))
`;

interface Comment {
  id: number;
  body: string;
  user: { login: string };
  html_url: string;
}

interface Sent {
  method: string;
  path: string;
}

/** An in-memory GitHub: one pull request's comments, commit lookups, and one release. */
function fakeGitHub(pullsBySha: Map<string, unknown[]>) {
  const requests: Sent[] = [];
  const comments: Comment[] = [
    // Someone else's comment that copies the marker must never be read or taken over.
    {
      id: 1,
      body: "<!-- justshipped:preview -->\n- [x] Regenerate `changelog.md`",
      user: { login: "mallory" },
      html_url: "https://github.com/example/pebble/pull/41#issuecomment-1",
    },
  ];
  const release = {
    id: 7001,
    html_url: "https://github.com/example/pebble/releases/tag/v1.2.0",
    upload_url: `https://uploads.github.com/repos/${REPO}/releases/7001/assets{?name,label}`,
    body: "## What's new\n\n- Streak reminders" as string | null,
    assets: [] as { id: number; name: string }[],
  };
  const uploads: { name: string; bytes: number }[] = [];
  const json = (value: unknown, status = 200) => Response.json(value, { status });

  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    if (headers.get("authorization") !== `Bearer ${TOKEN}`) return json({}, 401);
    const path = url.pathname.replace(`/repos/${REPO}`, "");
    requests.push({ method, path });
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as { body: string; name?: string })
        : null;

    const pulls = /^\/commits\/([0-9a-f]+)\/pulls$/.exec(path);
    if (pulls) return json(pullsBySha.get(pulls[1] ?? "") ?? []);
    if (path === "/issues/41/comments" && method === "GET") return json(comments);
    if (path === "/issues/41/comments" && method === "POST" && body) {
      const id = comments.length + 1;
      const comment = {
        id,
        body: body.body,
        user: { login: BOT },
        html_url: `https://github.com/example/pebble/pull/41#issuecomment-${id}`,
      };
      comments.push(comment);
      return json(comment, 201);
    }
    const edited = /^\/issues\/comments\/(\d+)$/.exec(path);
    if (edited && method === "PATCH" && body) {
      const comment = comments.find((candidate) => candidate.id === Number(edited[1]));
      if (comment === undefined) return json({}, 404);
      comment.body = body.body;
      return json(comment);
    }
    if (path === "/releases/tags/v1.2.0") return json(release);
    if (path === "/releases/7001" && method === "PATCH" && body) {
      release.body = body.body;
      return json(release);
    }
    if (path === "/releases/7001/assets" && method === "GET") return json(release.assets);
    const asset = /^\/releases\/assets\/(\d+)$/.exec(path);
    if (asset && method === "DELETE") {
      release.assets = release.assets.filter((a) => a.id !== Number(asset[1]));
      return new Response(null, { status: 204 });
    }
    const renamed = asset ? release.assets.find((a) => a.id === Number(asset[1])) : undefined;
    if (renamed && method === "PATCH" && body?.name !== undefined) {
      renamed.name = body.name;
      return json(renamed);
    }
    if (url.hostname === "uploads.github.com" && method === "POST") {
      const asset = { id: 500 + uploads.length, name: url.searchParams.get("name") ?? "" };
      uploads.push({
        name: asset.name,
        bytes: init?.body instanceof Uint8Array ? init.body.byteLength : 0,
      });
      release.assets.push(asset);
      return json(asset, 201);
    }
    return json({}, 404);
  }) as typeof globalThis.fetch;

  return {
    fetch,
    requests,
    comments,
    release,
    uploads,
    ours: () => comments.filter((comment) => comment.user.login === BOT),
    sent: (method: string, path: RegExp) =>
      requests.filter((request) => request.method === method && path.test(request.path)),
  };
}

interface World {
  root: string;
  work: string;
  git: GitRunner;
  remote: GitRunner;
  gitEnv: NodeJS.ProcessEnv;
  github: ReturnType<typeof fakeGitHub>;
  previewEvent: string;
  shipEvent: string;
  env: RunEnv;
  cli: (args: string[]) => ReturnType<typeof run>;
}

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/**
 * The Pebble repository with a bare `origin`: v1.1.0 is out, two squash-merged pull requests
 * follow, and release-please has pushed its release branch for 1.2.0.
 */
async function world(): Promise<World> {
  const root = await mkdtemp(join(tmpdir(), "justshipped-cli-flow-"));
  roots.push(root);
  const gitEnv = await isolatedGitEnv(join(root, "home"));
  const remoteDir = join(root, "remote.git");
  const work = join(root, "work");
  await mkdir(remoteDir);
  await mkdir(work);
  const remote = createGitRunner(remoteDir, gitEnv);
  const git = createGitRunner(work, gitEnv);
  await remote(["init", "--quiet", "--bare", "--template=", "--initial-branch=main"]);
  await git(["init", "--quiet", "--template=", "--initial-branch=main"]);
  await git(["config", "user.name", author.name]);
  await git(["config", "user.email", author.email]);
  await git(["config", "commit.gpgsign", "false"]);
  await git(["config", "tag.gpgsign", "false"]);
  await git(["remote", "add", "origin", remoteDir]);

  const commit = async (subject: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) await writeFile(join(work, path), text);
    await git(["add", "--all"]);
    await git(["commit", "--quiet", "-m", subject]);
    return (await git(["rev-parse", "HEAD"])).trim();
  };
  await commit("feat: add habit streaks", {
    "justshipped.config.yaml": CONFIG,
    ".gitignore": "releases/\n",
    "habits.ts": "streaks\n",
  });
  await git(["tag", "v1.1.0"]);
  const reminders = await commit("feat: add streak reminders (#12)", {
    "habits.ts": "reminders\n",
  });
  const restart = await commit("fix: keep reminders after a restart (#13)", {
    "habits.ts": "reminders, kept\n",
  });
  await git(["switch", "--quiet", "--create", TOOL_BRANCH]);
  const head = await commit("chore: release 1.2.0", { "CHANGELOG.md": TOOL_NOTES });
  await git(["push", "--quiet", "origin", "main", TOOL_BRANCH, "v1.1.0"]);

  const pull = (number: number, title: string) => ({
    number,
    title,
    body: null,
    html_url: `https://github.com/example/pebble/pull/${number}`,
    merged_at: "2026-05-03T10:00:00Z",
    user: { login: "river" },
    labels: [],
  });
  const github = fakeGitHub(
    new Map([
      [reminders, [pull(12, "feat: add streak reminders")]],
      [restart, [pull(13, "fix: keep reminders after a restart")]],
    ]),
  );

  const payload = JSON.parse(
    await readFile(join(EVENTS, "pull_request.release-please.json"), "utf8"),
  );
  payload.pull_request.head.sha = head;
  payload.pull_request.merge_commit_sha = head;
  const previewEvent = join(root, "pull_request.json");
  await writeFile(previewEvent, JSON.stringify(payload));
  const shipEvent = join(EVENTS, "release.published.json");

  const values: Record<string, string> = { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: REPO };
  const env: RunEnv = {
    cwd: work,
    now: () => NOW,
    fetch: github.fetch,
    getEnv: (name) => values[name],
    git,
  };
  return {
    root,
    work,
    git,
    remote,
    gitEnv,
    github,
    previewEvent,
    shipEvent,
    env,
    cli: (args) => run(args, env),
  };
}

/** A workflow run starts from a checkout with no bundle folder in it. */
function preview(w: World) {
  return rm(join(w.work, "releases"), { recursive: true, force: true }).then(() =>
    w.cli(["preview", "--event", w.previewEvent, "--event-name", "pull_request", "--no-ai"]),
  );
}

const branchFile = (w: World, path: string) =>
  w.remote(["show", `refs/heads/${BRANCH}:releases/1.2.0/${path}`]);
const branchCommits = async (w: World) =>
  Number((await w.remote(["rev-list", "--count", `refs/heads/${BRANCH}`])).trim());

/** A person edits the changelog on the bundle branch from their own clone. */
async function editOnBranch(w: World, name: string): Promise<void> {
  const clone = join(w.root, name);
  await createGitRunner(
    w.root,
    w.gitEnv,
  )(["clone", "--quiet", "--branch", BRANCH, join(w.root, "remote.git"), clone]);
  const git = createGitRunner(clone, w.gitEnv);
  const file = join(clone, "releases", "1.2.0", "changelog.md");
  await writeFile(file, `${await readFile(file, "utf8")}\n${EDIT}\n`);
  await git([
    "-c",
    `user.name=${author.name}`,
    "-c",
    `user.email=${author.email}`,
    "commit",
    "--quiet",
    "--all",
    "-m",
    "docs: say when reminders arrive",
  ]);
  await git(["push", "--quiet", "origin", BRANCH]);
}

describe("preview and ship", () => {
  it("previews twice, keeps a person's edit, and ships it in the Release body", async () => {
    const w = await world();

    const first = await preview(w);
    expect(first.stderr).toBe("");
    expect(first.code).toBe(0);
    expect(first.stdout).toContain(`Created ${BRANCH}`);
    expect(first.stdout).toContain("Created the preview comment");
    expect(await branchCommits(w)).toBe(1);
    expect(w.github.sent("POST", /^\/issues\/41\/comments$/)).toHaveLength(1);
    expect(w.github.ours()).toHaveLength(1);
    const changelog = await branchFile(w, "changelog.md");
    expect(changelog).toContain("Add streak reminders");
    expect(w.github.ours()[0]?.body).toContain("## Release preview: Pebble 1.2.0");
    expect(w.github.ours()[0]?.body).toContain("Add streak reminders");
    // The same list as `justshipped check`: the Release target's token is set here.
    expect(w.github.ours()[0]?.body).toContain("### Is it ready?");
    expect(w.github.ours()[0]?.body).not.toContain("destination-credentials");
    // The outsider's ticked box was not honored, and the tool's branch is as it was.
    expect(w.github.ours()[0]?.body).not.toContain("Regenerate");
    expect(w.github.comments[0]?.user.login).toBe("mallory");

    // Each pull request is listed once: the commit it covers is kept, out of every output.
    const bundle = JSON.parse(await branchFile(w, "release.json"));
    const byId = new Map<string, { classification: { excluded: boolean; rule?: string } }>(
      bundle.changes.map((change: { id: string }) => [change.id, change]),
    );
    expect(byId.get("pr:github:12")?.classification.excluded).toBe(false);
    expect(
      bundle.changes.filter(
        (change: { classification: { rule?: string } }) =>
          change.classification.rule === "covered-by-pr",
      ),
    ).toHaveLength(2);
    expect(changelog.match(/Add streak reminders/g)).toHaveLength(1);

    await editOnBranch(w, "editor");
    const second = await preview(w);
    expect(second.stderr).toBe("");
    expect(second.code).toBe(0);
    expect(second.stdout).toContain(`Updated ${BRANCH}`);
    expect(second.stdout).toContain("Updated the preview comment");
    expect(second.stdout).toContain("Kept a person's edits in changelog.md");
    expect(await branchCommits(w)).toBe(3);
    expect(w.github.sent("POST", /^\/issues\/41\/comments$/)).toHaveLength(1);
    expect(w.github.sent("PATCH", /^\/issues\/comments\/2$/)).toHaveLength(1);
    expect(w.github.ours()).toHaveLength(1);
    expect(await branchFile(w, "changelog.md")).toContain(EDIT);
    expect(w.github.ours()[0]?.body).toContain("- [ ] Regenerate `changelog.md`");
    expect(w.github.ours()[0]?.body).toContain(EDIT);

    // release-please's PR is merged and the release published.
    await w.git(["switch", "--quiet", "main"]);
    await w.git(["merge", "--quiet", "--ff-only", TOOL_BRANCH]);
    await w.git(["tag", "v1.2.0"]);
    await w.git(["push", "--quiet", "origin", "main", "v1.2.0"]);
    await rm(join(w.work, "releases"), { recursive: true, force: true });

    const shipped = await w.cli([
      "ship",
      "--event",
      w.shipEvent,
      "--event-name",
      "release",
      "--no-ai",
    ]);
    expect(shipped.stderr).toBe("");
    expect(shipped.code).toBe(0);
    expect(shipped.stdout).toContain(`Took the bundle from ${BRANCH}`);
    expect(shipped.stdout).toContain("https://github.com/example/pebble/releases/tag/v1.2.0");
    expect(shipped.stdout).toContain(`Deleted ${BRANCH}`);

    const body = w.github.release.body ?? "";
    expect(w.github.sent("PATCH", /^\/releases\/7001$/)).toHaveLength(1);
    expect(body).toContain("## What's new");
    expect(body).toContain("<!-- justshipped:start -->");
    expect(body).toContain("Add streak reminders");
    expect(body).toContain(EDIT);
    expect(w.github.uploads).toHaveLength(1);
    expect(w.github.uploads[0]?.name).toBe("Pebble-1.2.0-bundle.zip");
    expect(w.github.uploads[0]?.bytes).toBeGreaterThan(0);
    expect((await w.remote(["for-each-ref", "refs/heads/justshipped"])).trim()).toBe("");
    // The release tool's branch and the default branch were never written to.
    expect((await w.remote(["rev-parse", `refs/heads/${TOOL_BRANCH}`])).trim()).toBe(
      (await w.git(["rev-parse", TOOL_BRANCH])).trim(),
    );

    const published = JSON.parse(
      await readFile(join(w.work, "releases", "1.2.0", "published.json"), "utf8"),
    );
    expect(published.targets["github-release"].links[0].url).toBe(w.github.release.html_url);
    expect(published.targets["github-release"].publishedAt).toBe(NOW.toISOString());

    // A re-run finds the branch gone and the notes in place: it must not write a fresh draft
    // over the notes that shipped.
    await rm(join(w.work, "releases"), { recursive: true, force: true });
    const again = await w.cli([
      "ship",
      "--event",
      w.shipEvent,
      "--event-name",
      "release",
      "--no-ai",
    ]);
    expect(again.stderr).toBe("");
    expect(again.code).toBe(0);
    expect(again.stdout).toContain("Nothing to do");
    expect(again.stdout).toContain("shipped before");
    expect(w.github.sent("PATCH", /^\/releases\/7001$/)).toHaveLength(1);
    expect(w.github.uploads).toHaveLength(1);
    expect(w.github.release.body).toContain(EDIT);

    for (const text of [first, second, shipped, again].flatMap((r) => [r.stdout, r.stderr])) {
      expect(text).not.toContain(TOKEN);
    }
  });

  it("writes a kept file again when its box is ticked in the comment", async () => {
    const w = await world();
    await preview(w);
    await editOnBranch(w, "editor");
    await preview(w);
    const comment = w.github.ours()[0];
    if (comment === undefined) throw new Error("no preview comment");
    comment.body = comment.body.replace("- [ ] Regenerate", "- [x] Regenerate");

    const third = await preview(w);
    expect(third.code).toBe(0);
    expect(third.stdout).toContain("Wrote changelog.md again");
    expect(await branchFile(w, "changelog.md")).not.toContain(EDIT);
    expect(comment.body).not.toContain("Regenerate");
    expect(w.github.ours()).toHaveLength(1);
  });

  it("generates and ships in one run when there is no bundle branch", async () => {
    const w = await world();
    await w.git(["switch", "--quiet", "main"]);
    await w.git(["merge", "--quiet", "--ff-only", TOOL_BRANCH]);
    await w.git(["tag", "v1.2.0"]);

    const shipped = await w.cli([
      "ship",
      "--event",
      w.shipEvent,
      "--event-name",
      "release",
      "--no-ai",
      "--json",
    ]);
    expect(shipped.code).toBe(0);
    expect(JSON.parse(shipped.stdout)).toMatchObject({
      ran: true,
      mode: "ship",
      version: "1.2.0",
      generated: true,
      branchDeleted: false,
      markerAdvanced: false,
    });
    expect(w.github.release.body).toContain("Add streak reminders");
    expect(w.github.uploads).toHaveLength(1);
  });

  it("never calls the voice plugin when it generates the bundle itself", async () => {
    const w = await world();
    await w.git(["switch", "--quiet", "main"]);
    await w.git(["merge", "--quiet", "--ff-only", TOOL_BRANCH]);
    await writeFile(
      join(w.work, "justshipped.config.yaml"),
      CONFIG.replace(
        "outputs:\n",
        "outputs:\n  video:\n    enabled: true\n    voice_over:\n      plugin: pebble-voice\n      format: wav\n",
      ),
    );
    await w.git(["commit", "--quiet", "--all", "-m", "chore: read the clips aloud"]);
    await w.git(["tag", "v1.2.0"]);
    const voice = fakeVoice();
    const requests: VideoRequest[] = [];
    const renderer = {
      plugin: defineRendererPlugin({
        id: "fake",
        kind: "renderer",
        version: "0.0.0",
        settings: z.object({}),
        render: async () => ({
          files: [
            {
              path: "image.png",
              bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
            },
          ],
        }),
      }),
      size: VISUALS.size,
    };
    const video = defineVideoPlugin({
      id: "ffmpeg",
      kind: "video",
      version: "0.0.0",
      settings: z.object({}),
      async compose(_ctx, req) {
        requests.push(req);
        return { mp4: new TextEncoder().encode("mp4"), durationMs: 1 };
      },
    });
    const shipped = await run(
      ["ship", "--event", w.shipEvent, "--event-name", "release", "--no-ai", "--json"],
      {
        ...w.env,
        renderer,
        videos: [video],
        voices: [voice],
        getEnv: (name) => (name === "PEBBLE_VOICE_KEY" ? "pebble-voice-key" : w.env.getEnv?.(name)),
      },
    );
    expect(shipped.code).toBe(0);
    expect(JSON.parse(shipped.stdout)).toMatchObject({ ran: true, generated: true });
    expect(voice.calls).toEqual([]);
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.flatMap((req) => req.frames).some((frame) => "voice" in frame)).toBe(false);
    expect(shipped.stderr).toContain("never asks the voice plugin");
  });

  it("runs the Release target once when its config entry has its own id", async () => {
    const w = await world();
    await w.git(["switch", "--quiet", "main"]);
    await w.git(["merge", "--quiet", "--ff-only", TOOL_BRANCH]);
    await w.git(["tag", "v1.2.0"]);
    await writeFile(
      join(w.work, "justshipped.config.yaml"),
      CONFIG.replace(
        "  - plugin: github-release\n",
        "  - plugin: github-release\n    id: release\n",
      ),
    );

    const shipped = await w.cli([
      "ship",
      "--event",
      w.shipEvent,
      "--event-name",
      "release",
      "--no-ai",
    ]);
    expect(shipped.stderr).toBe("");
    expect(shipped.code).toBe(0);
    expect(w.github.release.body).toContain("Add streak reminders");
    expect(w.github.uploads).toHaveLength(1);
  });

  it("finishes a ship whose Release got its notes but not its zip, with no bundle branch", async () => {
    const w = await world();
    await w.git(["switch", "--quiet", "main"]);
    await w.git(["merge", "--quiet", "--ff-only", TOOL_BRANCH]);
    await w.git(["tag", "v1.2.0"]);
    await w.git(["push", "--quiet", "origin", "main", "v1.2.0"]);
    let down = true;
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (down && url.hostname === "uploads.github.com") return Response.json({}, { status: 500 });
      return w.github.fetch(input, init);
    }) as typeof globalThis.fetch;
    // Each run starts from a checkout with no bundle folder in it, as a workflow run does.
    const ship = async () => {
      await rm(join(w.work, "releases"), { recursive: true, force: true });
      return run(["ship", "--event", w.shipEvent, "--event-name", "release", "--no-ai"], {
        ...w.env,
        fetch,
      });
    };

    const failed = await ship();
    expect(failed.code).not.toBe(0);
    expect(failed.stderr).toContain('Target "github-release" failed');
    expect(w.github.release.body).toContain("<!-- justshipped:start -->");
    expect(w.github.uploads).toHaveLength(0);

    down = false;
    const shipped = await ship();
    expect(shipped.code).toBe(0);
    expect(shipped.stdout).toContain(`Took the bundle from ${BRANCH}`);
    expect(shipped.stdout).toContain(`Deleted ${BRANCH}`);
    expect(w.github.uploads).toHaveLength(1);
  });

  it("ships to every configured target after the Release, and keeps the branch when one fails", async () => {
    const w = await world();
    const ship = () =>
      w.cli(["ship", "--event", w.shipEvent, "--event-name", "release", "--no-ai"]);
    const out = join(w.root, "out");
    const folder = `  - plugin: folder\n    path: ${JSON.stringify(out)}\n`;
    // A folder inside the bundle is refused by the folder target.
    const inside = "  - plugin: folder\n    id: inside\n    path: releases/1.2.0/copy\n";
    const config = join(w.work, "justshipped.config.yaml");
    await writeFile(config, CONFIG + folder + inside);
    expect((await preview(w)).code).toBe(0);

    const failed = await ship();
    expect(failed.code).not.toBe(0);
    expect(failed.stderr).toContain('Target "inside" failed');
    expect(w.github.release.body).toContain("<!-- justshipped:start -->");
    expect(existsSync(join(out, "changelog.md"))).toBe(true);
    expect((await w.remote(["for-each-ref", "refs/heads/justshipped"])).trim()).not.toBe("");

    await writeFile(config, CONFIG + folder);
    const shipped = await ship();
    expect(shipped.code).toBe(0);
    expect(shipped.stdout).toContain(`Deleted ${BRANCH}`);
    expect(w.github.uploads).toHaveLength(2);
    const published = JSON.parse(
      await readFile(join(w.work, "releases/1.2.0/published.json"), "utf8"),
    );
    expect(Object.keys(published.targets)).toEqual(["github-release", "folder"]);
    expect((await w.remote(["for-each-ref", "refs/heads/justshipped"])).trim()).toBe("");
  });

  it.each([
    ["the bundle branch a preview made", true],
    ["no bundle branch", false],
  ])(
    "re-ships from a fresh checkout after a failure without making a scheduler draft twice, with %s",
    async (_name, previewed) => {
      const w = await world();
      const drafts = "/v2/social-sets/set1/drafts";
      const sent: string[] = [];
      const uploads = "https://uploads.pebble.example.com";
      const media: string[] = [];
      const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const method = init?.method ?? "GET";
        // The post's image: ship drew it again from its sidecar, and the draft carries it.
        if (url.origin === uploads) {
          const bytes = new Uint8Array((init?.body ?? new Uint8Array()) as Uint8Array);
          media.push(new TextDecoder("latin1").decode(bytes.slice(1, 4)));
          return new Response(null, { status: 200 });
        }
        if (url.origin !== "https://api.typefully.com") return w.github.fetch(input, init);
        if (url.pathname.endsWith("/media/upload")) {
          return Response.json({ media_id: "m1", upload_url: `${uploads}/m1` });
        }
        if (url.pathname.includes("/media/")) return Response.json({ status: "ready" });
        sent.push(`${method} ${url.pathname}`);
        const id = url.pathname === drafts ? `d${sent.length}` : url.pathname.split("/").pop();
        return Response.json({
          id,
          status: "draft",
          private_url: `https://typefully.com/?d=${id}`,
        });
      }) as typeof globalThis.fetch;
      const getEnv = (name: string) =>
        name === "TYPEFULLY_API_KEY" ? "pebble-test-key-value" : w.env.getEnv?.(name);
      // Each run starts from a checkout with no bundle folder in it, as a workflow run does.
      const ship = async () => {
        await rm(join(w.work, "releases"), { recursive: true, force: true });
        return run(["ship", "--event", w.shipEvent, "--event-name", "release", "--no-ai"], {
          ...w.env,
          fetch,
          getEnv,
        });
      };
      const typefully =
        "  - plugin: typefully\n    social_set_id: set1\n    channels: { bluesky: bluesky }\n";
      // A folder inside the bundle is refused by the folder target.
      const inside = "  - plugin: folder\n    id: inside\n    path: releases/1.2.0/copy\n";
      const config = join(w.work, "justshipped.config.yaml");
      await writeFile(config, CONFIG + typefully + inside);
      if (previewed) expect((await preview(w)).code).toBe(0);

      const failed = await ship();
      expect(failed.code).not.toBe(0);
      expect(failed.stderr).toContain('Target "inside" failed');
      expect(sent).toEqual([`POST ${drafts}`]);
      const kept = JSON.parse(await branchFile(w, "published.json"));
      expect(kept.targets.typefully.ids).toEqual({ bluesky: "d1" });

      sent.length = 0;
      await writeFile(config, CONFIG + typefully);
      const shipped = await ship();
      expect(shipped.stderr).toBe("");
      expect(shipped.code).toBe(0);
      expect(sent.filter((request) => request.startsWith("POST"))).toEqual([]);
      expect(sent).toContain(`PATCH ${drafts}/d1`);
      expect(media).toEqual(["PNG", "PNG"]);
      expect(shipped.stdout).toContain(`Deleted ${BRANCH}`);
    },
  );

  describe("what ship says and leaves behind", () => {
    const RELEASED = "c0ffee1234567890c0ffee1234567890c0ffee12";
    const LAUNCH = "<!-- justshipped:launch -->";
    /** The released commit came from pull request #41, merged; another one was only closed. */
    const released = (w: World, extra: Record<string, string> = {}) => {
      const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname === `/repos/${REPO}/commits/${RELEASED}/pulls`) {
          return Response.json([
            { number: 40, merged_at: null },
            { number: 41, merged_at: "2026-05-04T09:00:00Z" },
          ]);
        }
        return w.github.fetch(input, init);
      }) as typeof globalThis.fetch;
      const getEnv = (name: string) =>
        ({ GITHUB_SHA: RELEASED, ...extra })[name] ?? w.env.getEnv?.(name);
      return (args: string[] = []) =>
        run(["ship", "--event", w.shipEvent, "--event-name", "release", "--no-ai", ...args], {
          ...w.env,
          fetch,
          getEnv,
        });
    };
    const withConfig = async (w: World, more: string) => {
      const out = join(w.root, "out");
      await writeFile(
        join(w.work, "justshipped.config.yaml"),
        `${CONFIG.replace("social: { channels: [bluesky] }", "social: { channels: [bluesky] }\n  chat: { slack: true }")}  - plugin: folder\n    path: ${JSON.stringify(out)}\n${more}`,
      );
      expect((await preview(w)).code).toBe(0);
    };
    const launchComments = (w: World) =>
      w.github.comments.filter((comment) => comment.body.startsWith(LAUNCH));

    it("names what each target made, prints the checklist and posts it on the release pull request", async () => {
      const w = await world();
      await withConfig(w, "");
      const shipped = await released(w)();
      expect(shipped.stderr).toBe("");
      expect(shipped.code).toBe(0);
      const lines = shipped.stdout.split("\n");
      expect(shipped.stdout).not.toContain("Published");
      expect(lines).toContain(
        `✓ github-release: wrote the Release body, Release ${w.github.release.html_url}`,
      );
      expect(lines.some((line) => line.startsWith("✓ folder: copied to "))).toBe(true);
      expect(shipped.stdout).toMatch(/^Sent (\d+) of \1 pieces\.$/m);
      expect(lines).toContain("Launch checklist: what still needs a person");
      expect(lines.some((line) => line.startsWith("  [ ] Paste the Slack message: "))).toBe(true);
      expect(lines).toContain("✓ releases/1.2.0/launch-checklist.md");
      expect(shipped.stdout).toContain("Posted the launch checklist on pull request #41");

      const [comment] = launchComments(w);
      expect(launchComments(w)).toHaveLength(1);
      expect(comment?.user.login).toBe(BOT);
      expect(comment?.body).toContain("## Launch checklist");
      expect(comment?.body).toContain("- [ ] Paste the Slack message `chat/slack.md`");
      // The preview comment is its own comment, left as it was.
      expect(w.github.ours()).toHaveLength(2);
      // Neither checklist file is in the copy a target was handed.
      expect(existsSync(join(w.root, "out", "launch-checklist.md"))).toBe(false);
      expect(existsSync(join(w.root, "out", "changelog.md"))).toBe(true);
      expect(shipped.stdout).not.toContain(TOKEN);
    });

    it("adds to --json without renaming a key", async () => {
      const w = await world();
      await withConfig(w, "");
      const shipped = await released(w)(["--json"]);
      expect(shipped.code).toBe(0);
      const json = JSON.parse(shipped.stdout);
      expect(json).toMatchObject({
        ran: true,
        mode: "ship",
        version: "1.2.0",
        generated: false,
        links: [{ label: "Release", url: w.github.release.html_url }],
        branchDeleted: true,
        markerAdvanced: false,
        warnings: [],
        targets: [{ id: "github-release" }, { id: "folder" }],
        complete: true,
        heldBack: [],
      });
      expect(json.sent).toBe(json.pieces);
      expect(json.checklist.items.map((item: { id: string }) => item.id)).toContain("copy:slack");
      expect(json.checklistCommentUrl).toContain("/pull/41#issuecomment-");
    });

    it("posts no comment with publish.checklist.comment off, and still prints and stores it", async () => {
      const w = await world();
      await withConfig(w, "publish:\n  checklist:\n    comment: false\n");
      const shipped = await released(w)();
      expect(shipped.code).toBe(0);
      expect(launchComments(w)).toEqual([]);
      expect(shipped.stdout).toContain("Launch checklist: what still needs a person");
      expect(existsSync(join(w.work, "releases/1.2.0/launch-checklist.json"))).toBe(true);
    });

    it("prints, stores and posts nothing with publish.checklist.enabled off", async () => {
      const w = await world();
      await withConfig(w, "publish:\n  checklist:\n    enabled: false\n");
      const shipped = await released(w)();
      expect(shipped.code).toBe(0);
      expect(launchComments(w)).toEqual([]);
      expect(shipped.stdout).not.toContain("Launch checklist");
      expect(existsSync(join(w.work, "releases/1.2.0/launch-checklist.json"))).toBe(false);
      expect(shipped.stdout).toContain("✓ github-release: wrote the Release body");
    });

    it("posts nothing when the released commit came from no merged pull request", async () => {
      const w = await world();
      await withConfig(w, "");
      const shipped = await released(w, { GITHUB_SHA: "abcdef1234567890" })();
      expect(shipped.stderr).toBe("");
      expect(shipped.code).toBe(0);
      expect(launchComments(w)).toEqual([]);
      expect(shipped.stdout).not.toContain("Posted the launch checklist");
    });

    describe("on a manual run", () => {
      /**
       * The release tag names the commit pull request #41 merged as; the run starts from a
       * branch head that pull request #77 merged later.
       */
      const dispatched = async (w: World, { tagged }: { tagged: boolean }) => {
        await w.git(["switch", "--quiet", "main"]);
        await w.git(["merge", "--quiet", "--ff-only", TOOL_BRANCH]);
        const releasedSha = (await w.git(["rev-parse", "HEAD"])).trim();
        if (tagged) await w.git(["tag", "v1.2.0"]);
        await w.git(["commit", "--quiet", "--allow-empty", "-m", "feat: a later change"]);
        const head = (await w.git(["rev-parse", "HEAD"])).trim();
        const event = join(w.root, "workflow_dispatch.json");
        await writeFile(event, JSON.stringify({ inputs: { version: "1.2.0" } }));
        const asked: string[] = [];
        const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          const commit = /\/commits\/([0-9a-f]+)\/pulls$/.exec(url.pathname)?.[1];
          if (commit !== undefined) {
            asked.push(commit);
            return Response.json([
              { number: commit === releasedSha ? 41 : 77, merged_at: "2026-05-04T09:00:00Z" },
            ]);
          }
          return w.github.fetch(input, init);
        }) as typeof globalThis.fetch;
        const getEnv = (name: string) => (name === "GITHUB_SHA" ? head : w.env.getEnv?.(name));
        const shipped = await run(
          ["ship", "--event", event, "--event-name", "workflow_dispatch", "--no-ai"],
          { ...w.env, fetch, getEnv },
        );
        return { shipped, asked, releasedSha, head };
      };

      it("posts on the pull request of the commit the release tag names, not the branch head's", async () => {
        const w = await world();
        await withConfig(w, "");
        const { shipped, asked, releasedSha } = await dispatched(w, { tagged: true });
        expect(shipped.stderr).toBe("");
        expect(shipped.code).toBe(0);
        expect(asked).toEqual([releasedSha]);
        expect(shipped.stdout).toContain("Posted the launch checklist on pull request #41");
        expect(shipped.stdout).not.toContain("#77");
        expect(launchComments(w)).toHaveLength(1);
      });

      it("posts nothing when the checkout has no release tag to ask", async () => {
        const w = await world();
        await withConfig(w, "");
        const { shipped, asked } = await dispatched(w, { tagged: false });
        expect(shipped.code).toBe(0);
        // The branch head's pull request is never looked up, so nothing can land on it.
        expect(asked).toEqual([]);
        expect(launchComments(w)).toEqual([]);
        expect(shipped.stdout).not.toContain("Posted the launch checklist");
        expect(shipped.stdout).toContain("Launch checklist: what still needs a person");
      });
    });

    it("says which permission is missing when the comment is refused", async () => {
      const w = await world();
      await withConfig(w, "");
      const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname === `/repos/${REPO}/commits/${RELEASED}/pulls`) {
          return Response.json([{ number: 41, merged_at: "2026-05-04T09:00:00Z" }]);
        }
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        if (method === "POST" && url.pathname.endsWith("/issues/41/comments")) {
          return Response.json(
            { message: "Resource not accessible by integration" },
            { status: 403 },
          );
        }
        return w.github.fetch(input, init);
      }) as typeof globalThis.fetch;
      const getEnv = (name: string) => (name === "GITHUB_SHA" ? RELEASED : w.env.getEnv?.(name));
      const shipped = await run(
        ["ship", "--event", w.shipEvent, "--event-name", "release", "--no-ai"],
        { ...w.env, fetch, getEnv },
      );
      expect(shipped.code).toBe(0);
      expect(shipped.stderr).toContain("The launch checklist was not posted");
      expect(shipped.stderr).toContain("pull-requests: write");
      expect(launchComments(w)).toEqual([]);
      expect(shipped.stdout).toContain("Launch checklist: what still needs a person");
    });

    it("says what was skipped for want of an approval, and exits 7 only with --strict", async () => {
      const w = await world();
      await withConfig(w, "review:\n  require_approval: true\n  share_on_branch: true\n");
      const waiting = await released(w)();
      expect(waiting.code).toBe(0);
      expect(waiting.stdout).toContain("Partly sent Pebble 1.2.0");
      expect(waiting.stdout).toContain("– github-release: skipped. Not approved yet: Changelog.");
      expect(waiting.stdout).toMatch(/^Sent 0 of \d+ pieces\./m);
      expect(waiting.stdout).not.toContain("Deleted");
      const strict = await released(w)(["--strict"]);
      expect(strict.code).toBe(7);
    });

    it("stops on a target that is not valid, unless publish.skip_invalid lets the others go", async () => {
      const hook = "  - plugin: webhook\n    id: hook\n";
      const w = await world();
      await withConfig(w, "");
      await writeFile(join(w.work, "justshipped.config.yaml"), `${CONFIG}${hook}`);
      const stopped = await released(w)();
      expect(stopped.code).toBe(2);
      expect(stopped.stderr).toContain("targets (hook)");
      expect(stopped.stdout).not.toContain("github-release");

      const other = await world();
      await withConfig(other, "");
      await writeFile(
        join(other.work, "justshipped.config.yaml"),
        `${CONFIG}${hook}publish:\n  skip_invalid: true\n`,
      );
      const partly = await released(other)();
      expect(partly.code).toBe(2);
      expect(partly.stderr).toContain("targets (hook)");
      expect(partly.stdout).toContain("Partly sent the release");
      expect(partly.stdout).toContain("✓ github-release: wrote the Release body");
      expect(partly.stdout).toContain("✗ hook: not sent. Its config is not valid:");
    });

    it("says what was made before a target failed", async () => {
      const w = await world();
      // A folder inside the bundle is refused by the folder target.
      await withConfig(w, "");
      await writeFile(
        join(w.work, "justshipped.config.yaml"),
        `${CONFIG}  - plugin: folder\n    id: inside\n    path: releases/1.2.0/copy\n  - plugin: zip\n    path: ${JSON.stringify(join(w.root, "zips"))}\n`,
      );
      const failed = await released(w)();
      expect(failed.code).toBe(6);
      expect(failed.stderr).toContain('Target "inside" failed');
      expect(failed.stdout).toContain("Partly sent the release");
      expect(failed.stdout).toContain("✓ github-release: wrote the Release body");
      expect(failed.stdout).toMatch(/^✗ inside: failed: /m);
      expect(failed.stdout).toContain("– zip: not run, an earlier target failed");
    });
  });

  it("moves the marker of an untagged release when a failed ship is finished by a later run", async () => {
    const w = await world();
    await w.git(["tag", "--delete", "v1.1.0"]);
    await w.remote(["tag", "--delete", "v1.1.0"]);
    const released = (await w.git(["rev-parse", "HEAD"])).trim();
    const ship = async () => {
      await rm(join(w.work, "releases"), { recursive: true, force: true });
      return w.cli(["ship", "--event", w.shipEvent, "--event-name", "release", "--no-ai"]);
    };
    const marker = () => w.remote(["for-each-ref", "--format=%(objectname)", "refs/justshipped"]);
    // A folder inside the bundle is refused by the folder target.
    const inside = "  - plugin: folder\n    id: inside\n    path: releases/1.2.0/copy\n";
    const config = join(w.work, "justshipped.config.yaml");
    await writeFile(config, CONFIG + inside);

    const failed = await ship();
    expect(failed.code).not.toBe(0);
    expect((await marker()).trim()).toBe("");

    await writeFile(config, CONFIG);
    // The branch moved on since: the marker still goes to the commit the bundle covers.
    await w.git(["commit", "--quiet", "--allow-empty", "-m", "feat: add habit notes"]);
    const shipped = await ship();
    expect(shipped.stderr).toBe("");
    expect(shipped.code).toBe(0);
    expect(shipped.stdout).toContain("Took the bundle from");
    expect(shipped.stdout).toContain('Moved the "since last run" marker');
    expect((await marker()).trim()).toBe(released);
  });

  it("refuses a pull request target that would commit to the bundle branch", async () => {
    const w = await world();
    const ship = () =>
      w.cli(["ship", "--event", w.shipEvent, "--event-name", "release", "--no-ai"]);
    const config = join(w.work, "justshipped.config.yaml");
    const target = `  - plugin: pull-request\n    host: github\n    repo: ${REPO}\n`;
    await writeFile(config, CONFIG + target);
    const clash = await ship();
    expect(clash.code).not.toBe(0);
    expect(clash.stderr).toContain("is the bundle branch");
    expect(w.github.sent("PATCH", /^\/releases\//)).toEqual([]);
  });

  it("does nothing, and exits 0, for an event that is not part of the flow", async () => {
    const w = await world();
    const plain = join(EVENTS, "pull_request.plain.json");
    const previewed = await w.cli(["preview", "--event", plain, "--event-name", "pull_request"]);
    expect(previewed).toEqual({
      code: 0,
      stdout: "Nothing to do: The pull request is not a release PR.\n",
      stderr: "",
    });
    const shipped = await w.cli(["ship", "--event", plain, "--event-name", "pull_request"]);
    expect(shipped.code).toBe(0);
    expect(shipped.stdout).toContain("Nothing to do");
    expect(w.github.requests).toHaveLength(0);
    expect((await w.remote(["for-each-ref", "refs/heads/justshipped"])).trim()).toBe("");
  });

  it("fails with the missing-credentials code when there is no token", async () => {
    const w = await world();
    const result = await run(
      ["preview", "--event", w.previewEvent, "--event-name", "pull_request", "--no-ai"],
      { cwd: w.work, now: () => NOW, fetch: w.github.fetch, getEnv: () => undefined, git: w.git },
    );
    expect(result.code).toBe(3);
    expect(result.stderr).toContain("GITHUB_TOKEN");
  });
});

describe("publish", () => {
  it("plans without sending, then publishes and records the links", async () => {
    const w = await world();
    await w.git(["switch", "--quiet", "main"]);
    await w.git(["merge", "--quiet", "--ff-only", TOOL_BRANCH]);
    await w.git(["tag", "v1.2.0"]);
    expect((await w.cli(["generate", "--no-ai"])).code).toBe(0);
    const recorded = join(w.work, "releases", "1.2.0", "published.json");

    const plan = await w.cli(["publish", "--to", "github-release", "--plan"]);
    expect(plan.stderr).toBe("");
    expect(plan.code).toBe(0);
    expect(plan.stdout).toContain("Update the release example/pebble v1.2.0");
    expect(plan.stdout).toContain("upload Pebble-1.2.0-bundle.zip (new)");
    expect(existsSync(recorded)).toBe(false);
    expect(w.github.sent("PATCH", /^\/releases\/7001$/)).toHaveLength(0);

    const published = await w.cli(["publish"]);
    expect(published.stderr).toBe("");
    expect(published.code).toBe(0);
    expect(published.stdout).toContain("https://github.com/example/pebble/releases/tag/v1.2.0");
    expect(w.github.sent("PATCH", /^\/releases\/7001$/)).toHaveLength(1);
    expect(JSON.parse(await readFile(recorded, "utf8"))).toMatchObject({
      schemaVersion: 1,
      targets: { "github-release": { ids: { release: "7001" } } },
    });

    const unknown = await w.cli(["publish", "--to", "pebble-nowhere"]);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain("pebble-nowhere");
  });
});

describe("preview when the model fails", () => {
  const KEY = "pebble-model-key-0001";
  /** The same run with a model set up whose every call is refused. */
  function failing(w: World, args: string[] = []) {
    const model = fakeModel(() => {
      throw new Error(`HTTP 401: the key ${KEY} is not valid`);
    });
    return run(["preview", "--event", w.previewEvent, "--event-name", "pull_request", ...args], {
      ...w.env,
      getEnv: (name) => (name === "ANTHROPIC_API_KEY" ? KEY : w.env.getEnv?.(name)),
      models: [{ ...model, id: "ai-sdk" }],
    });
  }

  it("exits 5 with the cause, and pushes no branch and posts no comment", async () => {
    const w = await world();
    const result = await failing(w);
    expect(result).toMatchObject({ code: 5, stdout: "" });
    expect(result.stderr).toContain("HTTP 401: the key [redacted] is not valid");
    expect(result.stderr).not.toContain(KEY);
    expect(w.github.ours()).toEqual([]);
    await expect(w.remote(["rev-parse", "--verify", `refs/heads/${BRANCH}`])).rejects.toThrow();
  });

  it("with --allow-rules-fallback, says at the top of the comment that rules wrote the text", async () => {
    const w = await world();
    const result = await failing(w, ["--allow-rules-fallback", "--json"]);
    expect(result.code).toBe(0);
    const json = JSON.parse(result.stdout) as { warnings: string[]; rulesWritten: string[] };
    expect(json.rulesWritten).toContain("changelog.md");
    expect(json.warnings.some((warning) => warning.includes("HTTP 401"))).toBe(true);
    const body = w.github.ours()[0]?.body ?? "";
    // The first line shown: the hidden marker lines come before it.
    const shown = body.split("\n").filter((line) => line !== "" && !line.startsWith("<!--"));
    expect(shown[0]).toMatch(
      /^> \*\*Written by rules only: the model call failed\*\* \(HTTP 401: /,
    );
    expect(body).toContain("`written-without-model`");
    expect(body).not.toContain("Nothing is missing from this launch.");
    expect(body).not.toContain(KEY);
    expect(result.stdout + result.stderr).not.toContain(KEY);
  });
});

describe("preview of a release that moved on after a person's edit", () => {
  const args = (w: World, ...more: string[]) => [
    "preview",
    "--event",
    w.previewEvent,
    "--event-name",
    "pull_request",
    "--no-ai",
    ...more,
  ];
  const fresh = (w: World) => rm(join(w.work, "releases"), { recursive: true, force: true });

  async function behind(): Promise<World> {
    const w = await world();
    await preview(w);
    await editOnBranch(w, "editor");
    await preview(w);
    // Another pull request is merged into the release after the edit.
    await writeFile(join(w.work, "export.ts"), "csv\n");
    await w.git(["add", "--all"]);
    await w.git(["commit", "--quiet", "-m", "feat: export habits to <b>CSV</b>"]);
    return w;
  }

  it("says what the kept changelog does not mention, in the run and in the comment", async () => {
    const w = await behind();
    const third = await preview(w);
    expect(third.code).toBe(0);
    expect(third.stdout).toContain(
      "Kept a person's edits in changelog.md\n    Does not mention: “Export habits to <b>CSV</b>”",
    );
    expect(third.stderr).toContain("warning: changelog.md was edited by a person");
    // Kept as the person left it.
    expect(await branchFile(w, "changelog.md")).toContain(EDIT);
    expect(await branchFile(w, "changelog.md")).not.toContain("Export habits");

    const body = w.github.ours()[0]?.body ?? "";
    expect(body).toContain(
      "Warning `edited-file-missing-items`: changelog.md was edited by a person",
    );
    // The title is collected text: it reaches the comment as words, never as markup.
    const finding = body.split("\n").find((line) => line.includes("edited-file-missing-items"));
    expect(finding).toContain("Export habits to &lt;b&gt;CSV&lt;/b&gt;");
    expect(finding).not.toContain("<b>");
    expect(body).toContain("- changelog.md does not mention 1 item new since the edit.");
    // The checklist still reads back as the file's name alone.
    expect(body).toContain("- [ ] Regenerate `changelog.md`");

    await fresh(w);
    const json = JSON.parse((await w.cli(args(w, "--json"))).stdout);
    expect(json.editedFiles).toEqual([
      {
        file: "changelog.md",
        missing: ["Export habits to <b>CSV</b>"],
        gone: [],
        goneNotNamed: 0,
        appended: [],
        renamed: [],
      },
    ]);
  });

  it("adds the new item to the kept changelog with --edited-files append", async () => {
    const w = await behind();
    await fresh(w);
    const run = await w.cli(args(w, "--edited-files", "append"));
    expect(run.code).toBe(0);
    expect(run.stdout).toContain(
      "changelog.md: added to a person's edit: “Export habits to <b>CSV</b>”",
    );
    const changelog = await branchFile(w, "changelog.md");
    expect(changelog).toContain(EDIT);
    expect(changelog).toContain("- Export habits to <b>CSV</b>");
    const body = w.github.ours()[0]?.body ?? "";
    expect(body).not.toContain("edited-file-missing-items");

    await fresh(w);
    const bad = await w.cli(args(w, "--edited-files", "merge"));
    expect(bad.code).not.toBe(0);
    expect(bad.stderr).toContain("--edited-files must be keep or append");
  });
});

describe("ship keeps the bundle where outputs.keep.mode says", () => {
  const KEEP = "justshipped/bundles";
  const ship = (w: World, env: RunEnv = w.env) =>
    rm(join(w.work, "releases"), { recursive: true, force: true }).then(() =>
      run(["ship", "--event", w.shipEvent, "--event-name", "release", "--no-ai"], env),
    );
  const heads = async (w: World) =>
    (await w.remote(["for-each-ref", "--format=%(refname:short)", "refs/heads"]))
      .trim()
      .split("\n")
      .sort();
  const keptFiles = async (w: World, branch = KEEP) =>
    (await w.remote(["ls-tree", "-r", "--name-only", `refs/heads/${branch}`])).trim().split("\n");
  const configFile = (w: World) => join(w.work, "justshipped.config.yaml");
  const withKeep = (keep: string) => CONFIG.replace("outputs:\n", `outputs:\n  keep: ${keep}\n`);

  it("keeps nothing by default, and with mode: none", async () => {
    const w = await world();
    await writeFile(configFile(w), withKeep("{ mode: none }"));
    expect((await preview(w)).code).toBe(0);
    const shipped = await ship(w);
    expect(shipped.code).toBe(0);
    expect(shipped.stdout).not.toContain("Kept");
    expect(await heads(w)).toEqual(["main", TOOL_BRANCH].sort());
  });

  it("with mode: branch, commits the bundle to a branch of its own before the bundle branch goes", async () => {
    const w = await world();
    await writeFile(configFile(w), withKeep("{ mode: branch }"));
    expect((await preview(w)).code).toBe(0);
    await editOnBranch(w, "person");
    const mainBefore = (await w.remote(["rev-parse", "refs/heads/main"])).trim();

    const shipped = await ship(w);

    expect(shipped.stderr).toBe("");
    expect(shipped.code).toBe(0);
    expect(shipped.stdout).toContain(`Kept the bundle on ${KEEP}: releases/1.2.0/`);
    expect(shipped.stdout).toContain(`Deleted ${BRANCH}`);
    expect(await heads(w)).toEqual([KEEP, "main", TOOL_BRANCH].sort());
    const files = await keptFiles(w);
    expect(files).toContain("releases/1.2.0/changelog.md");
    expect(files).toContain("releases/1.2.0/release.json");
    expect(files).toContain("releases/1.2.0/published.json");
    // What a person edited on the bundle branch is what is kept.
    expect(await w.remote(["show", `refs/heads/${KEEP}:releases/1.2.0/changelog.md`])).toContain(
      EDIT,
    );
    // A branch of its own: no commit in common with the code, and the code's branch untouched.
    expect((await w.remote(["rev-list", "--count", `refs/heads/${KEEP}`])).trim()).toBe("1");
    expect((await w.remote(["rev-parse", "refs/heads/main"])).trim()).toBe(mainBefore);
  });

  it("uses the branch outputs.keep.branch names, and reports it with --json", async () => {
    const w = await world();
    await writeFile(configFile(w), withKeep("{ mode: branch, branch: notes/kept }"));
    await w.git(["switch", "--quiet", "main"]);
    await w.git(["merge", "--quiet", "--ff-only", TOOL_BRANCH]);
    await w.git(["tag", "v1.2.0"]);
    const shipped = await w.cli([
      "ship",
      "--event",
      w.shipEvent,
      "--event-name",
      "release",
      "--no-ai",
      "--json",
    ]);
    expect(shipped.code).toBe(0);
    expect(JSON.parse(shipped.stdout).kept).toEqual({
      mode: "branch",
      branch: "notes/kept",
      path: "releases/1.2.0",
    });
    expect(await keptFiles(w, "notes/kept")).toContain("releases/1.2.0/release.json");
  });

  it("ships a version again by hand without making its scheduler drafts again", async () => {
    const w = await world();
    const drafts = "/v2/social-sets/set1/drafts";
    const sent: string[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== "https://api.typefully.com") return w.github.fetch(input, init);
      const method = init?.method ?? "GET";
      sent.push(`${method} ${url.pathname}`);
      const id = url.pathname === drafts ? `d${sent.length}` : url.pathname.split("/").pop();
      return Response.json({ id, status: "draft", private_url: `https://typefully.com/?d=${id}` });
    }) as typeof globalThis.fetch;
    const getEnv = (name: string) =>
      name === "TYPEFULLY_API_KEY" ? "pebble-test-key-value" : w.env.getEnv?.(name);
    const typefully =
      "  - plugin: typefully\n    social_set_id: set1\n    channels: { bluesky: bluesky }\n";
    // Text only: the in-memory Typefully account takes no media.
    const config = `${withKeep("{ mode: branch }").replace(
      "  social:",
      "  images: { enabled: false }\n  social:",
    )}${typefully}`;
    await writeFile(configFile(w), config);
    await w.git(["switch", "--quiet", "main"]);
    await w.git(["merge", "--quiet", "--ff-only", TOOL_BRANCH]);
    await w.git(["tag", "v1.2.0"]);
    const dispatch = join(w.root, "workflow_dispatch.json");
    await writeFile(dispatch, JSON.stringify({ inputs: { version: "1.2.0" } }));
    // Each run starts from a checkout with no bundle folder in it, as a workflow run does.
    const byHand = () =>
      rm(join(w.work, "releases"), { recursive: true, force: true }).then(() =>
        run(["ship", "--event", dispatch, "--event-name", "workflow_dispatch", "--no-ai"], {
          ...w.env,
          fetch,
          getEnv,
        }),
      );

    const first = await byHand();
    expect(first.stderr).toBe("");
    expect(first.code).toBe(0);
    expect(sent).toEqual([`POST ${drafts}`]);
    const kept = JSON.parse(
      await w.remote(["show", `refs/heads/${KEEP}:releases/1.2.0/published.json`]),
    );
    expect(kept.targets.typefully.ids).toEqual({ bluesky: "d1" });

    sent.length = 0;
    const second = await byHand();
    expect(second.stderr).toBe("");
    expect(second.code).toBe(0);
    expect(sent.filter((request) => request.startsWith("POST"))).toEqual([]);
    expect(sent).toContain(`PATCH ${drafts}/d1`);
  });

  it("fails the ship, and keeps the bundle branch, when the bundle cannot be kept", async () => {
    const w = await world();
    await writeFile(configFile(w), withKeep("{ mode: branch }"));
    // Somebody's branch already has the name: it is never written to.
    await w.git(["push", "--quiet", "origin", `main:refs/heads/${KEEP}`]);
    const someones = (await w.remote(["rev-parse", `refs/heads/${KEEP}`])).trim();
    expect((await preview(w)).code).toBe(0);

    const failed = await ship(w);

    expect(failed.code).toBe(6);
    expect(failed.stderr).toContain(`The bundle could not be kept on ${KEEP}`);
    expect(failed.stderr).toContain("was not made by this tool");
    expect((await w.remote(["rev-parse", `refs/heads/${KEEP}`])).trim()).toBe(someones);
    // The Release was written, so the bundle branch stays and says what shipped.
    expect(w.github.release.body).toContain("<!-- justshipped:start -->");
    const published = JSON.parse(await branchFile(w, "published.json"));
    expect(Object.keys(published.targets)).toEqual(["github-release"]);

    // Fixed, the next run finishes the same ship.
    await writeFile(configFile(w), withKeep("{ mode: branch, branch: notes/kept }"));
    const shipped = await ship(w);
    expect(shipped.code).toBe(0);
    expect(shipped.stdout).toContain(`Deleted ${BRANCH}`);
    expect(await keptFiles(w, "notes/kept")).toContain("releases/1.2.0/published.json");
  });

  it("with mode: pr, opens a draft pull request and pushes nothing itself", async () => {
    const w = await world();
    await writeFile(configFile(w), withKeep("{ mode: pr }"));
    const data = JSON.parse(
      await readFile(
        fileURLToPath(
          new URL(
            "../../../plugins/target-pull-request/src/__fixtures__/github.json",
            import.meta.url,
          ),
        ),
        "utf8",
      ),
    );
    const api = `https://api.github.com/repos/${REPO}`;
    const sent: { call: string; body: Record<string, unknown> }[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const rest = url.startsWith(api) ? url.slice(api.length) : undefined;
      const reply = (body: unknown, status = 200) => {
        sent.push({
          call: `${method} ${rest}`,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : {},
        });
        return Response.json(body, { status });
      };
      if (rest === "" && method === "GET") return reply(data.repo);
      if (rest === "/git/ref/heads/justshipped-bundles/1.2.0") return reply({}, 404);
      if (rest === "/git/ref/heads/main") return reply(data.baseRef);
      if (rest?.startsWith("/git/commits/") && method === "GET") return reply(data.baseCommit);
      if (rest === "/git/blobs") return reply(data.blob, 201);
      if (rest === "/git/trees") return reply(data.tree, 201);
      if (rest === "/git/commits") return reply(data.commit, 201);
      if (rest === "/git/refs") return reply(data.headRef, 201);
      if (rest?.startsWith("/pulls?")) return reply([]);
      if (rest === "/pulls") return reply(data.pull, 201);
      return w.github.fetch(input, init);
    }) as typeof globalThis.fetch;
    expect((await preview(w)).code).toBe(0);
    const before = await heads(w);

    const shipped = await ship(w, { ...w.env, fetch });

    expect(shipped.stderr).toBe("");
    expect(shipped.code).toBe(0);
    expect(shipped.stdout).toContain(
      `Kept the bundle in a draft pull request: ${data.pull.html_url}`,
    );
    const opened = sent.find((request) => request.call === "POST /pulls")?.body;
    expect(opened).toMatchObject({ draft: true, head: "justshipped-bundles/1.2.0", base: "main" });
    const tree = sent.find((request) => request.call === "POST /git/trees")?.body.tree as {
      path: string;
    }[];
    expect(tree.map((entry) => entry.path)).toContain("releases/1.2.0/changelog.md");
    expect(tree.every((entry) => entry.path.startsWith("releases/1.2.0/"))).toBe(true);
    // What a target is handed never holds what was published.
    expect(tree.map((entry) => entry.path)).not.toContain("releases/1.2.0/published.json");
    // The pull request's branch is made through the API: git pushed only the deletion.
    expect(await heads(w)).toEqual(before.filter((name) => name !== BRANCH));
  });

  it("with mode: pr, does not say the bundle was kept when the pull request's branch is left alone", async () => {
    const w = await world();
    await writeFile(configFile(w), withKeep("{ mode: pr }"));
    const api = `https://api.github.com/repos/${REPO}`;
    const posted: string[] = [];
    // A ship of this version already made the branch, and this checkout has no record of it.
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const rest = url.startsWith(api) ? url.slice(api.length) : undefined;
      if (rest === "" && (init?.method ?? "GET") === "GET") {
        return Response.json({ default_branch: "main" });
      }
      if (rest === "/git/ref/heads/justshipped-bundles/1.2.0") {
        return Response.json({ object: { type: "commit", sha: "3".repeat(40) } });
      }
      if (rest?.startsWith("/git/") || rest?.startsWith("/pulls")) {
        posted.push(`${init?.method ?? "GET"} ${rest}`);
        return Response.json({}, { status: 500 });
      }
      return w.github.fetch(input, init);
    }) as typeof globalThis.fetch;
    expect((await preview(w)).code).toBe(0);

    const shipped = await ship(w, { ...w.env, fetch });

    expect(shipped.code).toBe(0);
    expect(shipped.stderr).toContain("justshipped-bundles/1.2.0 already exists");
    expect(posted).toEqual([]);
    expect(shipped.stdout).not.toContain("Kept the bundle");
    expect(shipped.stdout).toContain("No pull request was opened or updated to keep the bundle");
  });

  it("stops before any target runs when the config cannot keep", async () => {
    const w = await world();
    await writeFile(
      configFile(w),
      `${withKeep("{ mode: pr }")}  - plugin: pull-request\n    id: keep\n    host: github\n    repo: example/pebble-site\n`,
    );
    expect((await preview(w)).code).toBe(0);
    const before = w.github.release.body;

    const shipped = await ship(w);

    expect(shipped.code).toBe(2);
    expect(shipped.stderr).toContain("targets[1].id");
    expect(w.github.release.body).toBe(before);
    expect(before).not.toContain("<!-- justshipped:start -->");
  });

  it("refuses to keep bundles on the bundle branch of the release", async () => {
    const w = await world();
    await writeFile(configFile(w), withKeep(`{ mode: branch, branch: ${BRANCH} }`));
    const shipped = await ship(w);
    expect(shipped.code).toBe(2);
    expect(shipped.stderr).toContain("outputs.keep.branch");
    await writeFile(
      configFile(w),
      withKeep("{ mode: pr, pr: { branch: 'justshipped/{version}' } }"),
    );
    const again = await ship(w);
    expect(again.code).toBe(2);
    expect(again.stderr).toContain("outputs.keep.pr.branch");
  });
});

describe("preview with the left-out and unsure lists", () => {
  /** Two more commits: one the rules keep internal, one whose subject says too little. */
  async function listed(): Promise<World> {
    const w = await world();
    for (const subject of ["chore: tidy <b>the</b> build for @octocat", "wip"]) {
      await writeFile(join(w.work, "build.txt"), `${subject}\n`);
      await w.git(["add", "--all"]);
      await w.git(["commit", "--quiet", "-m", subject]);
    }
    return w;
  }
  async function withReview(w: World, review: string): Promise<string> {
    await writeFile(join(w.work, "justshipped.config.yaml"), `${CONFIG}review:\n${review}`);
    await w.git(["add", "--all"]);
    await w.git(["commit", "--quiet", "-m", "chore: change the review settings"]);
    expect((await preview(w)).code).toBe(0);
    // Always the one comment, updated in place.
    expect(w.github.ours()).toHaveLength(1);
    return w.github.ours()[0]?.body ?? "";
  }

  it("shows both lists by default, with collected text as plain words", async () => {
    const w = await listed();
    expect((await preview(w)).code).toBe(0);
    const body = w.github.ours()[0]?.body ?? "";
    expect(body).toContain("### Left out\n\nThese ");
    expect(body).toContain(
      "- chore: tidy &lt;b&gt;the&lt;/b&gt; build for @​octocat: Its commit type is configured as internal.",
    );
    expect(body).toContain(
      "### Unsure\n\nThis entry is a close call: check where each sits and how it is worded. Nothing is blocked.\n\n- wip: It is bundled with the small fixes only because its subject says little.",
    );
    expect(body).toContain("`unsure-entries`");
    const bundle = JSON.parse(await branchFile(w, "release.json"));
    expect(bundle.unsure).toEqual([
      { changeId: expect.stringMatching(/^commit:/), reason: "short-subject", by: "rule" },
    ]);
  });

  it("leaves each list out of the comment when its setting is off, and keeps the record", async () => {
    const w = await listed();
    const neither = await withReview(
      w,
      "  left_out: { comment: false }\n  unsure: { comment: false, check: false }\n",
    );
    expect(neither).not.toContain("### Left out");
    expect(neither).not.toContain("### Unsure");
    expect(neither).not.toContain("unsure-entries");
    const bundle = JSON.parse(await branchFile(w, "release.json"));
    expect(bundle.leftOut.length).toBeGreaterThan(1);
    expect(bundle.unsure).toHaveLength(1);

    const onlyUnsure = await withReview(w, "  left_out: { comment: false }\n");
    expect(onlyUnsure).not.toContain("### Left out");
    expect(onlyUnsure).toContain("### Unsure");
    const onlyLeftOut = await withReview(w, "  unsure: { comment: false }\n");
    expect(onlyLeftOut).toContain("### Left out");
    expect(onlyLeftOut).not.toContain("### Unsure");
    // The finding is its own setting: still reported with the list hidden.
    expect(onlyLeftOut).toContain("`unsure-entries`");
  });

  it("shows at most review.left_out.max_rows rows, then counts the rest", async () => {
    const w = await listed();
    const body = await withReview(w, "  left_out: { max_rows: 1 }\n");
    const section = body.split("### Left out")[1]?.split("\n\n###")[0] ?? "";
    expect(section.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(1);
    expect(section).toMatch(/And \d+ more\. See `release\.json`\./);
  });
});

describe("preview and ship while they work", () => {
  it("write one line per stage to standard error as it starts, and none with --json", async () => {
    const w = await world();
    const event = ["--event", w.previewEvent, "--event-name", "pull_request", "--no-ai"];
    let live = "";
    const progress = {
      isTTY: false,
      write: (text: string) => {
        live += text;
      },
    };
    const shown = await run(["preview", ...event], { ...w.env, progress });
    expect(shown).toMatchObject({ code: 0, stderr: "" });
    expect(live).toBe(
      [
        "Collecting changes...",
        "Sorting 3 changes...",
        "Grouping 2 changes...",
        "Writing 2 items...",
        "Drawing images...",
        "Writing the bundle...",
        "",
      ].join("\n"),
    );

    live = "";
    const quiet = await run(["preview", ...event, "--json"], { ...w.env, progress });
    expect(quiet.code).toBe(0);
    expect(live).toBe("");

    // No bundle branch to take the bundle from: ship generates it, and says so as it goes.
    const fresh = await world();
    await fresh.git(["switch", "--quiet", "main"]);
    await fresh.git(["merge", "--quiet", "--ff-only", TOOL_BRANCH]);
    await fresh.git(["tag", "v1.2.0"]);
    live = "";
    const shipped = await run(
      ["ship", "--event", fresh.shipEvent, "--event-name", "release", "--no-ai"],
      { ...fresh.env, progress },
    );
    expect(shipped.code).toBe(0);
    expect(live.split("\n")[0]).toBe("Collecting changes...");
    expect(live).toMatch(/^Sorting \d+ changes\.\.\.$/m);
    expect(live).toContain("Writing the bundle...\n");
  });
});

describe("rehearsing preview and ship", () => {
  const previewArgs = (w: World) => [
    "preview",
    "--event",
    w.previewEvent,
    "--event-name",
    "pull_request",
    "--no-ai",
  ];
  const shipArgs = (w: World) => ["ship", "--event", w.shipEvent, "--event-name", "release"];

  /** Git history is the only source, so a run with no token has nothing to ask an API for. */
  const GIT_ONLY = CONFIG.replace("  - plugin: github\n", "");
  const gitOnly = (w: World, more = "") =>
    writeFile(join(w.work, "justshipped.config.yaml"), GIT_ONLY + more);

  /** Every ref of the bare origin with its commit: a push, a delete or a marker would show. */
  const originRefs = (w: World) => w.remote(["for-each-ref", "--format=%(objectname) %(refname)"]);

  /** What a rehearsal must leave alone in the checkout itself. */
  const checkout = async (w: World) => ({
    head: await w.git(["rev-parse", "HEAD"]),
    index: await w.git(["ls-files", "--stage"]),
    status: await w.git(["status", "--porcelain"]),
    refs: await w.git([
      "for-each-ref",
      "--format=%(objectname) %(refname)",
      "refs/heads",
      "refs/tags",
      "refs/justshipped",
    ]),
  });

  /** Every file of the working tree outside `.git`, by path, with a hash of its bytes. */
  async function files(dir: string, prefix = ""): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.name === ".git") continue;
      if (entry.isDirectory()) {
        for (const [path, hash] of await files(join(dir, entry.name), name)) found.set(path, hash);
      } else {
        const bytes = await readFile(join(dir, entry.name));
        found.set(name, createHash("sha256").update(bytes).digest("hex"));
      }
    }
    return found;
  }

  /** The paths that are new, gone or different between two snapshots. */
  function changed(before: Map<string, string>, after: Map<string, string>): string[] {
    return [...new Set([...before.keys(), ...after.keys()])]
      .filter((path) => before.get(path) !== after.get(path))
      .sort();
  }

  /** The world's API with every request recorded, whatever its token. */
  function recorded(w: World, values: Record<string, string | undefined> = {}) {
    const calls: { method: string; url: string }[] = [];
    const fetch = ((input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        method: init?.method ?? "GET",
        url: input instanceof Request ? input.url : String(input),
      });
      return w.github.fetch(input, init);
    }) as typeof globalThis.fetch;
    const base: Record<string, string | undefined> = {
      GITHUB_TOKEN: TOKEN,
      GITHUB_REPOSITORY: REPO,
      ...values,
    };
    const env: RunEnv = { ...w.env, fetch, getEnv: (name) => base[name] };
    return { calls, cli: (args: string[]) => run(args, env) };
  }

  it("preview --local writes the comment to a file, with no token, and pushes and posts nothing", async () => {
    const w = await world();
    await gitOnly(w);
    const { calls, cli } = recorded(w, { GITHUB_TOKEN: undefined });
    const refs = await originRefs(w);
    const state = await checkout(w);
    const before = await files(w.work);

    const result = await cli([...previewArgs(w), "--local"]);
    expect(result.stderr).not.toContain("justshipped preview:");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("✓ Wrote the bundle to releases/1.2.0");
    expect(result.stdout).toMatch(
      /✓ Wrote the preview comment to releases\/preview-comment-1\.2\.0\.md \([\d,]+ bytes\)/,
    );
    expect(result.stdout).toContain("Nothing was pushed or posted.");

    const body = await readFile(join(w.work, "releases", "preview-comment-1.2.0.md"), "utf8");
    expect(body.startsWith("<!-- justshipped:preview -->\n")).toBe(true);
    expect(body).toContain("## Release preview: Pebble 1.2.0");
    expect(body).toContain("Add streak reminders");
    expect(body.trimEnd().split("\n").at(-1)).toBe(
      "Edit the bundle on [`justshipped/1.2.0`](https://github.com/example/pebble/tree/justshipped/1.2.0), or open it in the studio: `npx justshipped studio --from-branch 1.2.0`.",
    );

    // No push, no API request of any kind, and no file outside the two stated places.
    expect(await originRefs(w)).toBe(refs);
    expect(calls).toEqual([]);
    expect(await checkout(w)).toEqual(state);
    const touched = changed(before, await files(w.work));
    expect(touched).toContain("releases/1.2.0/changelog.md");
    expect(
      touched.filter(
        (path) =>
          !path.startsWith("releases/1.2.0/") && path !== "releases/preview-comment-1.2.0.md",
      ),
    ).toEqual([]);
  });

  it("preview --local with a token still sends nothing and reads no comment", async () => {
    const w = await world();
    const { calls, cli } = recorded(w);
    const refs = await originRefs(w);
    const result = await cli([...previewArgs(w), "--local", "--json"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ran: true,
      mode: "preview",
      version: "1.2.0",
      branch: BRANCH,
      local: true,
      commentFile: "releases/preview-comment-1.2.0.md",
      commit: null,
      commentUrl: null,
      commentCreated: false,
      branchChanged: false,
    });
    // The sources may read pull requests; nothing is written and the comments are not asked for.
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
    expect(calls.filter((call) => call.url.includes("/issues/"))).toEqual([]);
    expect(w.github.ours()).toEqual([]);
    expect(await originRefs(w)).toBe(refs);
  });

  it("preview --local writes the comment where --comment-file says", async () => {
    const w = await world();
    await gitOnly(w);
    const { cli } = recorded(w, { GITHUB_TOKEN: undefined });
    const result = await cli([...previewArgs(w), "--local", "--comment-file", "out/comment.md"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Wrote the preview comment to out/comment.md");
    expect(await readFile(join(w.work, "out", "comment.md"), "utf8")).toContain(
      "<!-- justshipped:preview -->",
    );
    expect(existsSync(join(w.work, "releases", "preview-comment-1.2.0.md"))).toBe(false);
  });

  it("preview --local leaves the command out of the comment when the config says so, or names the team's own", async () => {
    const w = await world();
    const { cli } = recorded(w, { GITHUB_TOKEN: undefined });
    const lastLine = async () =>
      (await readFile(join(w.work, "releases", "preview-comment-1.2.0.md"), "utf8"))
        .trimEnd()
        .split("\n")
        .at(-1);

    await gitOnly(w, "review:\n  studio_command: { run: bunx justshipped }\n");
    expect((await cli([...previewArgs(w), "--local"])).code).toBe(0);
    expect(await lastLine()).toContain("`bunx justshipped studio --from-branch 1.2.0`");

    await gitOnly(w, "review:\n  studio_command: { comment: false }\n");
    expect((await cli([...previewArgs(w), "--local"])).code).toBe(0);
    expect(await lastLine()).toBe(
      "Edit the bundle on [`justshipped/1.2.0`](https://github.com/example/pebble/tree/justshipped/1.2.0).",
    );
  });

  it("preview --local --config names that config in the studio command", async () => {
    const w = await world();
    await writeFile(join(w.work, "pebble.yaml"), GIT_ONLY);
    const { cli } = recorded(w, { GITHUB_TOKEN: undefined });
    expect((await cli([...previewArgs(w), "--local", "--config", "pebble.yaml"])).code).toBe(0);
    const body = await readFile(join(w.work, "releases", "preview-comment-1.2.0.md"), "utf8");
    expect(body.trimEnd().split("\n").at(-1)).toContain(
      "`npx justshipped studio --from-branch 1.2.0 --config pebble.yaml`.",
    );
  });

  it("the posted preview comment names the studio command too", async () => {
    const w = await world();
    expect((await preview(w)).code).toBe(0);
    expect(w.github.ours()[0]?.body).toContain(
      "or open it in the studio: `npx justshipped studio --from-branch 1.2.0`.",
    );
  });

  it("ship --plan says what every target would do, and sends, pushes and deletes nothing", async () => {
    const w = await world();
    const out = join(w.root, "out");
    await writeFile(
      join(w.work, "justshipped.config.yaml"),
      `${CONFIG}  - plugin: folder\n    path: ${JSON.stringify(out)}\n`,
    );
    expect((await preview(w)).code).toBe(0);
    const { calls, cli } = recorded(w);
    const refs = await originRefs(w);
    const state = await checkout(w);
    const before = await files(w.work);
    const bodyBefore = w.github.release.body;

    const result = await cli([...shipArgs(w), "--plan"]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    const lines = result.stdout.trimEnd().split("\n");
    expect(lines[0]).toMatch(/^\S Plan for Pebble 1\.2\.0: /);
    expect(lines[1]).toBe(`✓ Took the bundle from ${BRANCH} into releases/1.2.0`);
    expect(result.stdout).toContain("github-release: Update the release example/pebble v1.2.0");
    expect(result.stdout).toContain("  - upload Pebble-1.2.0-bundle.zip (new)");
    expect(result.stdout).toMatch(/\nfolder: .+/);
    expect(lines.at(-2)).toBe(`Would delete ${BRANCH}`);
    expect(lines.at(-1)).toBe("Nothing was sent, pushed or deleted.");

    // No push, no delete, no marker; no API write; no record of a publish; only the bundle folder.
    expect(await originRefs(w)).toBe(refs);
    expect(refs).toContain(`refs/heads/${BRANCH}`);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
    expect(w.github.release.body).toBe(bodyBefore);
    expect(w.github.uploads).toEqual([]);
    expect(w.github.ours()).toHaveLength(1);
    expect(existsSync(out)).toBe(false);
    expect(await checkout(w)).toEqual(state);
    const after = await files(w.work);
    expect(changed(before, after).filter((path) => !path.startsWith("releases/1.2.0/"))).toEqual(
      [],
    );
    for (const name of ["published.json", "launch-checklist.json", "launch-checklist.md"]) {
      expect(after.has(`releases/1.2.0/${name}`)).toBe(false);
    }

    const json = JSON.parse((await cli([...shipArgs(w), "--plan", "--json"])).stdout);
    expect(json).toMatchObject({
      ran: true,
      plan: true,
      mode: "ship",
      version: "1.2.0",
      generated: false,
      branch: BRANCH,
      wouldDeleteBranch: true,
      wouldKeepBranch: false,
      wouldAdvanceMarker: false,
    });
    expect(json.targets.map((target: { id: string }) => target.id)).toEqual([
      "github-release",
      "folder",
    ]);
    expect(await originRefs(w)).toBe(refs);

    // The real ship still does all of it afterwards.
    const shipped = await w.cli(shipArgs(w));
    expect(shipped.code).toBe(0);
    expect(shipped.stdout).toContain(`Deleted ${BRANCH}`);
  });

  it("ship --plan generates the bundle when there is no bundle branch, and needs no origin", async () => {
    const w = await world();
    await w.git(["switch", "--quiet", "main"]);
    await w.git(["merge", "--quiet", "--ff-only", TOOL_BRANCH]);
    await w.git(["tag", "v1.2.0"]);
    await w.git(["remote", "remove", "origin"]);
    const { calls, cli } = recorded(w);
    const state = await checkout(w);
    const before = await files(w.work);

    const result = await cli([...shipArgs(w), "--plan", "--no-ai"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      `✓ Generated the bundle in releases/1.2.0: no ${BRANCH} branch to take it from`,
    );
    expect(result.stdout).toContain("github-release: Update the release example/pebble v1.2.0");
    expect(result.stdout).not.toContain("Would delete");
    expect(result.stdout.trimEnd().endsWith("Nothing was sent, pushed or deleted.")).toBe(true);
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
    expect(await checkout(w)).toEqual(state);
    expect(
      changed(before, await files(w.work)).filter((path) => !path.startsWith("releases/1.2.0/")),
    ).toEqual([]);
  });

  it("ship --plan says a target that is not valid beside the plans of the others, and exits 2", async () => {
    const w = await world();
    await writeFile(
      join(w.work, "justshipped.config.yaml"),
      `${CONFIG}  - plugin: webhook\n    id: hook\n`,
    );
    expect((await preview(w)).code).toBe(0);
    const { calls, cli } = recorded(w);
    const refs = await originRefs(w);

    const result = await cli([...shipArgs(w), "--plan"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("targets (hook)");
    expect(result.stdout).toContain("github-release: Update the release example/pebble v1.2.0");
    expect(result.stdout).toContain("hook: not valid, so there is no plan for it");
    expect(result.stdout).toContain("Nothing was sent, pushed or deleted.");
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
    expect(await originRefs(w)).toBe(refs);
  });

  it("ship --plan uses a folder with edits the branch lacks as it is, and says so", async () => {
    const w = await world();
    expect((await preview(w)).code).toBe(0);
    const changelog = join(w.work, "releases", "1.2.0", "changelog.md");
    const edited = `${await readFile(changelog, "utf8")}\n${EDIT}\n`;
    await writeFile(changelog, edited);

    const result = await recorded(w).cli([...shipArgs(w), "--plan"]);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe(
      `warning: The bundle folder has edits ${BRANCH} does not have (changelog.md), so this rehearsal used the folder as it is. The real run starts from the branch: push the edits first (Push to release in the studio), or take the branch's copy with \`justshipped pull 1.2.0 --take-branch\`.\n`,
    );
    expect(result.stdout).toContain("✓ Used the bundle in releases/1.2.0 as it is");
    expect(await readFile(changelog, "utf8")).toBe(edited);
  });

  it("ship checks every target, the Release it adds too, before it generates or pushes", async () => {
    const w = await world();
    await w.git(["switch", "--quiet", "main"]);
    await w.git(["merge", "--quiet", "--ff-only", TOOL_BRANCH]);
    await w.git(["tag", "v1.2.0"]);
    // No Release entry in the config: ship adds one, and takes its API address from here.
    await writeFile(
      join(w.work, "justshipped.config.yaml"),
      CONFIG.replace("targets:\n  - plugin: github-release\n", ""),
    );
    const { calls, cli } = recorded(w, { GITHUB_API_URL: "http://127.0.0.1:9" });
    const refs = await originRefs(w);

    const result = await cli([...shipArgs(w), "--no-ai"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(
      "targets (github-release).api_url: Expected an https API root with no query, fragment, or credentials",
    );
    expect(result.stdout).toBe("");
    expect(existsSync(join(w.work, "releases"))).toBe(false);
    expect(await originRefs(w)).toBe(refs);
    expect(refs).not.toContain("refs/heads/justshipped/");
    expect(calls).toEqual([]);
  });

  it("says one plain sentence when there is no origin, and what git said only with --verbose", async () => {
    const w = await world();
    await w.git(["remote", "remove", "origin"]);
    for (const args of [previewArgs(w), shipArgs(w)]) {
      const plain = await w.cli(args);
      expect(plain.code).toBe(1);
      expect(plain.stderr).toBe(`justshipped ${args[0]}: ${NO_ORIGIN_REMOTE}\n`);

      const verbose = await w.cli([...args, "--verbose"]);
      expect(verbose.code).toBe(1);
      // Git's own wording, on one line after the plain sentence.
      expect(verbose.stderr).toMatch(
        /^justshipped \w+: This repository has no `origin` remote.*\ngit said: git ls-remote failed: fatal: 'origin' does not appear to be a git repository[^\n]*\n$/,
      );
    }
    // A rehearsal pushes nothing, so it needs no remote.
    const local = await w.cli([...previewArgs(w), "--local"]);
    expect(local.code).toBe(0);
    expect(local.stderr).not.toContain("origin");
  });

  it("never prints a credential held in the remote's address", async () => {
    const w = await world();
    // Nothing listens on port 9 of the loopback address, so no request leaves this computer.
    await w.git([
      "remote",
      "set-url",
      "origin",
      "http://river:pebble-remote-secret@127.0.0.1:9/pebble.git",
    ]);
    for (const flags of [[], ["--verbose"]]) {
      const result = await w.cli([...previewArgs(w), ...flags]);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("Git could not reach `origin`.");
      expect(result.stderr + result.stdout).not.toContain("pebble-remote-secret");
    }
  });

  /** A pull request labeled release:preview, which carries no version. */
  async function labeledEvent(w: World): Promise<string[]> {
    const payload = JSON.parse(
      await readFile(join(EVENTS, "pull_request.labeled-preview.json"), "utf8"),
    );
    const file = join(w.root, "pull_request.labeled.json");
    await writeFile(file, JSON.stringify(payload));
    return ["preview", "--event", file, "--event-name", "pull_request", "--no-ai", "--local"];
  }

  it("preview works the version out from the commits for a labeled pull request", async () => {
    const w = await world();
    await gitOnly(w);
    const refs = await originRefs(w);
    const tags = await w.git(["tag", "--list"]);
    const args = await labeledEvent(w);

    const text = await w.cli(args);
    expect(text.stderr).not.toContain("justshipped preview:");
    expect(text.code).toBe(0);
    expect(text.stdout).toContain(
      "Worked out the version 1.2.0 from 3 commits since v1.1.0 (1 feat, 1 fix, 0 breaking). Pass --version to name it.",
    );
    const body = await readFile(join(w.work, "releases", "preview-comment-1.2.0.md"), "utf8");
    expect(body).toContain("Version worked out from 3 commits since v1.1.0");

    const json = JSON.parse((await w.cli([...args, "--json"])).stdout);
    expect(json).toMatchObject({
      ran: true,
      version: "1.2.0",
      inferred: { version: "1.2.0", from: "v1.1.0", bump: "minor", commits: 3 },
    });
    // Nothing tagged, bumped or pushed.
    expect(await w.git(["tag", "--list"])).toBe(tags);
    expect(await originRefs(w)).toBe(refs);
  });

  it("preview --no-infer-version stops as before, and release.infer_version turns it off", async () => {
    const w = await world();
    await gitOnly(w);
    const args = await labeledEvent(w);
    const off = await w.cli([...args, "--no-infer-version"]);
    expect(off.code).toBe(0);
    expect(off.stdout).toBe(
      "Nothing to do: Looks like a pull request labeled release:preview, but no version was passed in (--version).\n",
    );

    await writeFile(
      join(w.work, "justshipped.config.yaml"),
      GIT_ONLY.replace(
        "  tool: release-please\n",
        "  tool: release-please\n  infer_version: { enabled: false }\n",
      ),
    );
    const disabled = await w.cli(args);
    expect(disabled.stdout).toBe(off.stdout);

    const given = await w.cli([...args, "--version", "2.0.0", "--json"]);
    expect(JSON.parse(given.stdout)).toMatchObject({ version: "2.0.0", inferred: null });
  });

  it("ship refuses --no-infer-version", async () => {
    const w = await world();
    const result = await w.cli([...shipArgs(w), "--no-infer-version"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Unknown option "--no-infer-version"');
  });

  it("refuses a rehearsal flag on the command it does not belong to", async () => {
    const w = await world();
    const refs = await originRefs(w);
    const local = await w.cli([...shipArgs(w), "--local"]);
    expect(local.code).toBe(1);
    expect(local.stderr).toContain('Unknown option "--local"');
    const plan = await w.cli([...previewArgs(w), "--plan"]);
    expect(plan.code).toBe(1);
    expect(plan.stderr).toContain('Unknown option "--plan"');
    const file = await w.cli([...previewArgs(w), "--comment-file", "out.md"]);
    expect(file.code).toBe(1);
    expect(file.stderr).toContain("--comment-file needs --local");
    expect(await originRefs(w)).toBe(refs);
    expect(w.github.ours()).toEqual([]);
  });

  it("the rehearsal in docs/release-flow.md runs as written", async () => {
    const doc = await readFile(
      fileURLToPath(new URL("../../../docs/release-flow.md", import.meta.url)),
      "utf8",
    );
    const start = doc.indexOf("## Rehearse it before the first release");
    const section = doc.slice(start, doc.indexOf("\n## ", start + 1));
    expect(start).toBeGreaterThan(-1);
    // The page names what the commands' own help names, so the two cannot drift apart.
    for (const word of [
      "GITHUB_EVENT_PATH",
      "GITHUB_EVENT_NAME",
      "GITHUB_REPOSITORY",
      "GITHUB_TOKEN",
      "GITHUB_API_URL",
      "preview --local",
      "ship --plan",
      "--comment-file",
      "--verbose",
      "`https`",
    ]) {
      expect(section).toContain(word);
    }
    for (const command of ["preview", "ship"]) {
      const help = (await run([command, "--help"])).stdout;
      for (const name of ["GITHUB_TOKEN", "GITHUB_REPOSITORY", "GITHUB_API_URL", "Rehearse"]) {
        expect(help).toContain(name);
      }
    }

    const payloads = [...section.matchAll(/```json\n([\s\S]*?)```/g)].map(
      (match) => match[1] ?? "",
    );
    const commands = [...section.matchAll(/^justshipped (.+)$/gm)].map((match) =>
      (match[1] ?? "").split(" "),
    );
    expect(payloads).toHaveLength(2);
    expect(commands.map(([name]) => name)).toEqual(["preview", "ship"]);

    const w = await world();
    await writeFile(join(w.work, "pr.json"), payloads[0] ?? "");
    await writeFile(join(w.work, "release.json"), payloads[1] ?? "");
    const refs = await originRefs(w);
    const { calls, cli: inWork } = recorded(w);
    // The commands run in this process, whose own folder is not the repository's.
    const cli = (args: string[]) =>
      inWork(args.map((arg) => (arg.endsWith(".json") ? join(w.work, arg) : arg)));

    const previewed = await cli(commands[0] ?? []);
    expect(previewed.code).toBe(0);
    expect(previewed.stdout).toContain("Preview: pull request labeled release:preview.");
    expect(previewed.stdout).toContain(
      "Wrote the preview comment to releases/preview-comment-1.2.0.md",
    );
    expect(previewed.stdout).toContain("Nothing was pushed or posted.");

    const planned = await cli(commands[1] ?? []);
    expect(planned.code).toBe(0);
    expect(planned.stdout).toContain("Plan for Pebble 1.2.0: Ship: the release was published.");
    expect(planned.stdout).toContain("github-release: Update the release example/pebble v1.2.0");
    expect(planned.stdout).toContain("  - update the Release body (merge)");
    expect(planned.stdout).toContain("Nothing was sent, pushed or deleted.");

    expect(await originRefs(w)).toBe(refs);
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  });
});
