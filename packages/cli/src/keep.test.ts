// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createGitRunner,
  ExitCode,
  type GitRunner,
  publishedText,
  zipBundle,
} from "@justshipped/core";
import { fakeModel, isolatedGitEnv } from "@justshipped/core/testing";
import { writeTestBundle } from "@justshipped/core/testing/bundle";
import { afterEach, describe, expect, it } from "vitest";
import { type RunEnv, run } from "./run";

const NOW = new Date("2026-05-20T12:00:00.000Z");
const KEEP = "justshipped/bundles";
const TOKEN = "pebble-test-token-value";
const MIXPOST = "https://mixpost.pebble.example.com/mixpost";
const author = { name: "Pebble Maintainer", email: "maintainer@pebble.example.com" };
const FIXTURES = fileURLToPath(
  new URL("../../../plugins/target-pull-request/src/__fixtures__/", import.meta.url),
);
const BEFORE = "## What's new\n\n- Streak levels\n";
const EDITED = "## What's new\n\n- Streak levels, in a blink\n";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const noNetwork = (() => {
  throw new Error("this command must not touch the network");
}) as unknown as typeof fetch;

interface World {
  root: string;
  work: string;
  git: GitRunner;
  remote: GitRunner;
  gitEnv: NodeJS.ProcessEnv;
  env: RunEnv;
}

/** The Pebble repository with a bare `origin`, its config committed on `main`. */
async function world(outputs: Record<string, unknown> = {}): Promise<World> {
  const root = await mkdtemp(join(tmpdir(), "justshipped-cli-keep-"));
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
  await git(["remote", "add", "origin", remoteDir]);
  await writeFile(
    join(work, "justshipped.config.json"),
    JSON.stringify({
      app: { name: "Pebble" },
      outputs: { images: { enabled: false }, ...outputs },
      targets: [{ plugin: "mixpost", host: MIXPOST, workspace: "ws1", channels: { x: "1" } }],
    }),
  );
  await writeFile(join(work, ".gitignore"), "releases/\nsite/\n");
  await git(["add", "--all"]);
  await git(["commit", "--quiet", "-m", "feat: add habit streaks"]);
  await git(["push", "--quiet", "origin", "main"]);
  const env: RunEnv = { cwd: work, now: () => NOW, fetch: noNetwork, getEnv: () => undefined, git };
  return { root, work, git, remote, gitEnv, env };
}

/** A bundle with a post, an edit a person made, and what a scheduler recorded. */
async function bundle(dir: string, version = "1.2.0"): Promise<void> {
  await writeTestBundle(dir, {
    version,
    changelog: EDITED,
    manifest: {
      outputs: {
        changelog: { path: "changelog.md" },
        social: [{ channel: "x", path: "social/x.md", images: [] }],
      },
      overrides: [{ kind: "text", target: "changelog.md", value: EDITED, generated: BEFORE }],
    },
    files: { "social/x.md": "Pebble adds streak levels.\n" },
  });
  await writeFile(
    join(dir, "published.json"),
    publishedText({
      mixpost: { publishedAt: "2026-05-04T12:00:00.000Z", links: [], ids: { x: "m1" } },
    }),
  );
}

const keptFiles = async (w: World, branch = KEEP) =>
  (await w.remote(["ls-tree", "-r", "--name-only", `refs/heads/${branch}`])).trim().split("\n");

/** A fresh clone of `main` alone, as a CI checkout is; `fetched` adds the one workflow step. */
async function checkout(w: World, name: string, fetched: boolean): Promise<RunEnv> {
  const dir = join(w.root, name);
  await createGitRunner(
    w.root,
    w.gitEnv,
  )(["clone", "--quiet", "--branch", "main", "--single-branch", join(w.root, "remote.git"), dir]);
  const git = createGitRunner(dir, w.gitEnv);
  if (fetched) {
    await git([
      "fetch",
      "--quiet",
      "--no-tags",
      "--depth=1",
      "origin",
      `+refs/heads/${KEEP}:refs/remotes/origin/${KEEP}`,
    ]);
  }
  return { ...w.env, cwd: dir, git };
}

describe("justshipped keep", () => {
  it("is listed in the help", async () => {
    const result = await run(["--help"], {});
    expect(result.stdout).toMatch(/keep \[bundle\]\s+Keep a bundle on a branch/);
    const own = await run(["keep", "--help"], {});
    expect(own.code).toBe(ExitCode.Ok);
    expect(own.stdout).toContain("Usage: justshipped keep [bundle] [options]");
  });

  it("keeps nothing with mode: none, the default, and says so", async () => {
    const w = await world();
    await bundle(join(w.work, "releases/1.2.0"));
    const result = await run(["keep"], w.env);
    expect(result).toMatchObject({ code: ExitCode.Ok, stderr: "" });
    expect(result.stdout).toContain("Nothing to keep: outputs.keep.mode is none");
    expect((await w.remote(["for-each-ref", "refs/heads/justshipped"])).trim()).toBe("");
  });

  it("with mode: branch, plans without pushing, then keeps the newest bundle", async () => {
    const w = await world({ keep: { mode: "branch" } });
    await bundle(join(w.work, "releases/1.2.0"));

    const plan = await run(["keep", "--plan"], w.env);
    expect(plan.code).toBe(ExitCode.Ok);
    expect(plan.stdout).toContain(`Would commit it to ${KEEP} as releases/1.2.0/`);
    expect((await w.remote(["for-each-ref", "refs/heads/justshipped"])).trim()).toBe("");

    const result = await run(["keep", "--json"], w.env);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(ExitCode.Ok);
    expect(JSON.parse(result.stdout)).toMatchObject({
      bundle: "releases/1.2.0",
      mode: "branch",
      branch: KEEP,
      path: "releases/1.2.0",
      changed: true,
    });
    expect(await keptFiles(w)).toEqual([
      ".justshipped-bundles.json",
      "releases/1.2.0/changelog.md",
      "releases/1.2.0/published.json",
      "releases/1.2.0/release.json",
      "releases/1.2.0/social/x.md",
    ]);
    expect((await w.remote(["rev-list", "--count", "refs/heads/main"])).trim()).toBe("1");

    const again = await run(["keep"], w.env);
    expect(again.stdout).toContain(`${KEEP} already holds releases/1.2.0/ as it is here`);
  });

  it("takes the mode for one run from --mode, and refuses one it does not know", async () => {
    const w = await world();
    await bundle(join(w.work, "releases/1.2.0"));
    const result = await run(["keep", "releases/1.2.0", "--mode", "branch"], w.env);
    expect(result.code).toBe(ExitCode.Ok);
    expect(await keptFiles(w)).toContain("releases/1.2.0/release.json");
    const bad = await run(["keep", "--mode", "main"], w.env);
    expect(bad.code).toBe(ExitCode.Unexpected);
    expect(bad.stderr).toContain("--mode must be one of none, branch, pr");
  });

  it("fails with the target code when the branch is not one it made", async () => {
    const w = await world({ keep: { mode: "branch", branch: "main" } });
    await bundle(join(w.work, "releases/1.2.0"));
    const result = await run(["keep"], w.env);
    expect(result.code).toBe(ExitCode.TargetError);
    expect(result.stderr).toContain("The bundle could not be kept on main");
    expect((await w.remote(["rev-list", "--count", "refs/heads/main"])).trim()).toBe("1");
  });

  it("with mode: pr on GitLab, opens a draft merge request with the bundle folder", async () => {
    const data = JSON.parse(await readFile(join(FIXTURES, "gitlab.json"), "utf8"));
    const w = await world({ keep: { mode: "pr" } });
    await bundle(join(w.work, "releases/1.2.0"));
    const api = "https://gitlab.pebble.example.com/api/v4/projects/example%2Fpebble";
    const sent: { call: string; headers: Headers; body: Record<string, unknown> }[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      expect(url.startsWith(api)).toBe(true);
      const rest = url.slice(api.length);
      sent.push({
        call: `${method} ${rest}`,
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : {},
      });
      if (rest === "") return Response.json(data.project);
      if (rest.startsWith("/repository/branches/"))
        return Response.json(data.missing, { status: 404 });
      if (rest.startsWith("/repository/files/"))
        return Response.json(data.missing, { status: 404 });
      if (rest === "/repository/commits") return Response.json(data.commit, { status: 201 });
      if (rest.startsWith("/merge_requests?")) return Response.json([]);
      if (rest === "/merge_requests") return Response.json(data.mergeRequest, { status: 201 });
      return Response.json({}, { status: 500 });
    }) as typeof globalThis.fetch;
    const values: Record<string, string> = {
      GITLAB_CI: "true",
      CI_PROJECT_PATH: "example/pebble",
      CI_SERVER_URL: "https://gitlab.pebble.example.com",
      GITLAB_TOKEN: TOKEN,
    };

    const result = await run(["keep"], { ...w.env, fetch, getEnv: (name) => values[name] });

    expect(result.stderr).toBe("");
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toContain(data.mergeRequest.web_url);
    const commit = sent.find((request) => request.call === "POST /repository/commits");
    expect(commit?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(commit?.body).toMatchObject({
      branch: "justshipped-bundles/1.2.0",
      start_branch: "main",
    });
    const actions = (commit?.body.actions ?? []) as { file_path: string }[];
    const paths = actions.map((action) => action.file_path);
    expect(paths.sort()).toEqual([
      "releases/1.2.0/changelog.md",
      "releases/1.2.0/release.json",
      "releases/1.2.0/social/x.md",
    ]);
    const opened = sent.find((request) => request.call === "POST /merge_requests")?.body;
    expect(String(opened?.title)).toMatch(/^Draft: /);
    expect(opened).toMatchObject({
      source_branch: "justshipped-bundles/1.2.0",
      target_branch: "main",
    });
    // Nothing was pushed with git: the default branch and its history are as they were.
    expect((await w.remote(["for-each-ref", "--format=%(refname)"])).trim()).toBe(
      "refs/heads/main",
    );
    const published = JSON.parse(
      await readFile(join(w.work, "releases/1.2.0/published.json"), "utf8"),
    );
    expect(Object.keys(published.targets).sort()).toEqual(["keep", "mixpost"]);
  });

  it("with mode: pr on Gitea, uses the settings of outputs.keep.pr", async () => {
    const data = JSON.parse(await readFile(join(FIXTURES, "gitea.json"), "utf8"));
    const w = await world({
      keep: {
        mode: "pr",
        pr: {
          host: "gitea",
          repo: "example/pebble",
          api_url: "https://git.pebble.example.com/api/v1",
          token_env: "PEBBLE_GITEA_TOKEN",
          branch: "kept/{version}",
          base: "main",
        },
      },
    });
    await bundle(join(w.work, "releases/1.2.0"));
    const api = "https://git.pebble.example.com/api/v1/repos/example/pebble";
    const sent: { call: string; headers: Headers; body: Record<string, unknown> }[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      expect(url.startsWith(api)).toBe(true);
      const rest = url.slice(api.length);
      sent.push({
        call: `${method} ${rest}`,
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : {},
      });
      if (rest === "") return Response.json(data.repo);
      if (rest.startsWith("/branches/")) return Response.json(data.missing, { status: 404 });
      if (rest.startsWith("/contents/")) return Response.json(data.missing, { status: 404 });
      if (rest === "/contents") return Response.json(data.commit, { status: 201 });
      if (rest.startsWith("/pulls?")) return Response.json([]);
      if (rest === "/pulls") return Response.json(data.pull, { status: 201 });
      return Response.json({}, { status: 500 });
    }) as typeof globalThis.fetch;

    const plan = await run(["keep", "--plan"], { ...w.env, fetch });
    expect(plan.code).toBe(ExitCode.Ok);
    expect(sent).toEqual([]);

    const result = await run(["keep"], {
      ...w.env,
      fetch,
      getEnv: (name) => (name === "PEBBLE_GITEA_TOKEN" ? TOKEN : undefined),
    });

    expect(result.stderr).toBe("");
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toContain(data.pull.html_url);
    const commit = sent.find((request) => request.call === "POST /contents");
    expect(commit?.headers.get("authorization")).toBe(`token ${TOKEN}`);
    expect(commit?.body).toMatchObject({ branch: "main", new_branch: "kept/1.2.0" });
    expect(String(sent.find((request) => request.call === "POST /pulls")?.body.title)).toMatch(
      /^WIP: /,
    );
    expect(result.stdout + result.stderr).not.toContain(TOKEN);
  });

  it("with mode: pr, says which settings to set when the forge is not known", async () => {
    const w = await world({ keep: { mode: "pr" } });
    await bundle(join(w.work, "releases/1.2.0"));
    const result = await run(["keep"], w.env);
    expect(result.code).toBe(ExitCode.ConfigInvalid);
    expect(result.stderr).toContain("Set outputs.keep.pr.host");
  });
});

describe("commands that read bundles find the kept ones with no flag", () => {
  /** 1.2.0 was shipped and kept; the checkout that follows has no bundle folder. */
  async function shipped(): Promise<World> {
    const w = await world({ keep: { mode: "branch" }, social: { channels: ["x"] } });
    await bundle(join(w.work, "releases/1.2.0"));
    expect((await run(["keep"], w.env)).code).toBe(ExitCode.Ok);
    return w;
  }

  it("site builds from the keep branch once it is fetched, and fails before that", async () => {
    const w = await shipped();
    const bare = await checkout(w, "bare", false);
    const missing = await run(["site"], bare);
    expect(missing.code).toBe(ExitCode.Unexpected);
    expect(missing.stderr).toContain(
      `No release to build the site from: none of Pebble under releases; the branch ${KEEP} is not in this clone (fetch it first).`,
    );
    expect(existsSync(join(String(bare.cwd), "site"))).toBe(false);

    const env = await checkout(w, "fetched", true);
    const result = await run(["site", "--json"], env);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(ExitCode.Ok);
    expect(JSON.parse(result.stdout)).toMatchObject({
      releases: [{ version: "1.2.0", languages: ["en"] }],
      sources: { kept: ["1.2.0"] },
    });
    expect(
      await readFile(join(String(env.cwd), "site/releases/1.2.0/index.html"), "utf8"),
    ).toContain("in a blink");
  });

  it("roundup reads the kept release", async () => {
    const w = await shipped();
    const env = await checkout(w, "roundup", true);
    const result = await run(["roundup", "--month", "2026-05", "--no-ai"], {
      ...env,
      renderer: null,
    });
    expect(result.code).toBe(ExitCode.Ok);
    expect(existsSync(join(String(env.cwd), "releases/roundups/2026-05"))).toBe(true);
  });

  it("a roundup dry run reads the kept release and leaves no folder behind", async () => {
    const w = await shipped();
    const env = await checkout(w, "roundup-dry", true);
    const result = await run(["roundup", "--month", "2026-05", "--no-ai", "--dry-run", "--json"], {
      ...env,
      renderer: null,
    });
    expect(result.code).toBe(ExitCode.Ok);
    expect(JSON.parse(result.stdout)).toMatchObject({
      dryRun: true,
      sources: [{ version: "1.2.0" }],
    });
    expect(existsSync(join(String(env.cwd), "releases"))).toBe(false);

    // A bundle folder that was already there stays, without the kept version in it.
    await mkdir(join(String(env.cwd), "releases/notes"), { recursive: true });
    const again = await run(["roundup", "--month", "2026-05", "--no-ai", "--dry-run"], {
      ...env,
      renderer: null,
    });
    expect(again.code).toBe(ExitCode.Ok);
    expect(await readdir(join(String(env.cwd), "releases"))).toEqual(["notes"]);
  });

  it("voice learn reads the edits of the kept release", async () => {
    const w = await shipped();
    const env = await checkout(w, "voice", true);
    const model = {
      ...fakeModel(() => ({
        object: {
          tone: ["Warm and plain."],
          words_to_use: ["in a blink"],
          words_to_avoid: [],
          length: [],
          structure: [],
        },
      })),
      id: "ai-sdk",
    };
    const result = await run(["voice", "learn", "--min-edits", "1"], {
      ...env,
      getEnv: (name) => (name === "ANTHROPIC_API_KEY" ? "placeholder" : undefined),
      models: [model],
    });
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stderr).toContain("Learned from 1 edit.");
    expect(model.calls[0]?.prompt).toContain("in a blink");
  });

  it("engagement finds the kept release and the post ids recorded with it", async () => {
    const w = await shipped();
    const env = await checkout(w, "engagement", true);
    const asked: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      asked.push(url.pathname);
      if (url.pathname.endsWith("/posts/m1")) {
        return Response.json({ status: "published", published_at: "2026-05-05 09:30:00" });
      }
      if (url.pathname.endsWith("/posts/m1/analytics")) {
        return Response.json({ summary: { totals: { views: 420, likes: 17 } } });
      }
      return Response.json({}, { status: 404 });
    }) as typeof globalThis.fetch;
    const result = await run(["engagement"], {
      ...env,
      fetch,
      getEnv: (name) => (name === "MIXPOST_API_KEY" ? "pebble-test-key-value" : undefined),
    });
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toContain("x: 420 impressions, 17 likes");
    expect(asked.some((path) => path.endsWith("/posts/m1"))).toBe(true);
  });
});

describe("justshipped site without bundles, and from the Releases", () => {
  it("fails, and writes nothing, when there is no bundle to read", async () => {
    const w = await world();
    const result = await run(["site"], w.env);
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      'justshipped site: No release to build the site from: none of Pebble under releases. Run "justshipped generate" first, keep shipped bundles with outputs.keep.mode, or read the Releases with --from-releases. Pass --allow-empty to build an empty site, for a first deploy.\n',
    );
    expect(existsSync(join(w.work, "site"))).toBe(false);
  });

  it("fails the same way when the only bundles are another app's", async () => {
    const w = await world();
    await writeTestBundle(join(w.work, "releases/3.0.0"), { version: "3.0.0", app: "Boulder" });
    const result = await run(["site"], w.env);
    expect(result.code).toBe(ExitCode.Unexpected);
    expect(result.stderr).toContain("No release to build the site from");
    expect(existsSync(join(w.work, "site"))).toBe(false);
  });

  it("builds an empty site with --allow-empty, for a first deploy", async () => {
    const w = await world();
    const result = await run(["site", "--allow-empty"], w.env);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toContain("Changelog site: 0 releases, en");
    expect(existsSync(join(w.work, "site/index.html"))).toBe(true);
  });

  /** A GitHub whose one published Release carries the bundle zip of 1.2.0. */
  async function releases(w: World) {
    const dir = join(w.root, "zipped");
    await bundle(dir);
    const zip = await zipBundle(dir);
    const api = "https://api.github.com/repos/example/pebble";
    const sent: string[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      sent.push(url);
      if (new Headers(init?.headers).get("authorization") !== `Bearer ${TOKEN}`) {
        return Response.json({}, { status: 401 });
      }
      if (url === `${api}/releases?per_page=100&limit=100&page=1`) {
        return Response.json([{ assets: [{ id: 501, name: "Pebble-1.2.0-bundle.zip" }] }]);
      }
      if (url === `${api}/releases/assets/501`) {
        return new Response(zip as Uint8Array<ArrayBuffer>);
      }
      return Response.json({}, { status: 404 });
    }) as typeof globalThis.fetch;
    const values: Record<string, string> = {
      GITHUB_REPOSITORY: "example/pebble",
      GITHUB_TOKEN: TOKEN,
    };
    return { fetch, sent, getEnv: (name: string) => values[name] };
  }

  it("builds from the bundle zips on the Releases with --from-releases", async () => {
    const w = await world();
    const { fetch, getEnv } = await releases(w);
    const result = await run(["site", "--from-releases"], { ...w.env, fetch, getEnv });
    expect(result.stderr).toBe("");
    expect(result.code).toBe(ExitCode.Ok);
    expect(result.stdout).toContain("Changelog site: 1 release, en");
    expect(result.stdout).toContain("1 bundle zip read from 1 Release");
    expect(await readFile(join(w.work, "site/releases/1.2.0/index.html"), "utf8")).toContain(
      "in a blink",
    );
    // The zip was unpacked outside the repository and removed: no bundle folder appeared.
    expect(existsSync(join(w.work, "releases"))).toBe(false);
    expect(result.stdout + result.stderr).not.toContain(TOKEN);
  });

  it("does the same from outputs.site.from_releases, which --no-from-releases turns off", async () => {
    const w = await world({ site: { from_releases: true } });
    const { fetch, sent, getEnv } = await releases(w);
    const result = await run(["site", "--json"], { ...w.env, fetch, getEnv });
    expect(result.code).toBe(ExitCode.Ok);
    expect(JSON.parse(result.stdout)).toMatchObject({
      releases: [{ version: "1.2.0" }],
      sources: { kept: [], releases: { looked: 1, bundles: 1 } },
    });

    sent.length = 0;
    const off = await run(["site", "--no-from-releases"], { ...w.env, fetch, getEnv });
    expect(off.code).toBe(ExitCode.Unexpected);
    expect(off.stderr).toContain("No release to build the site from");
    expect(sent).toEqual([]);
  });

  it("prefers the bundle on disk to the zip of the same version", async () => {
    const w = await world();
    const { fetch, getEnv } = await releases(w);
    await writeTestBundle(join(w.work, "releases/1.2.0"), {
      version: "1.2.0",
      changelog: "## What's new\n\n- Edited on disk\n",
    });
    const result = await run(["site", "--from-releases"], { ...w.env, fetch, getEnv });
    expect(result.code).toBe(ExitCode.Ok);
    expect(await readFile(join(w.work, "site/releases/1.2.0/index.html"), "utf8")).toContain(
      "Edited on disk",
    );
  });

  it("fails when the Releases hold no bundle, or cannot be read", async () => {
    const w = await world();
    const { getEnv } = await releases(w);
    const empty = (async () => Response.json([{ assets: [] }])) as unknown as typeof fetch;
    const none = await run(["site", "--from-releases"], { ...w.env, fetch: empty, getEnv });
    expect(none.code).toBe(ExitCode.Unexpected);
    expect(none.stderr).toContain(
      "no bundle zip of Pebble on the 1 newest GitHub Releases of example/pebble",
    );

    const denied = (async () => Response.json({}, { status: 403 })) as unknown as typeof fetch;
    const failed = await run(["site", "--from-releases"], { ...w.env, fetch: denied, getEnv });
    expect(failed.code).toBe(ExitCode.Unexpected);
    expect(failed.stderr).toContain(
      "The site could not be built from the Releases: GitHub GET /repos/example/pebble/releases failed with 403",
    );
    expect(failed.stderr).not.toContain(TOKEN);
    expect(existsSync(join(w.work, "site"))).toBe(false);

    const both = await run(["site", "--from-releases", "--no-from-releases"], w.env);
    expect(both.code).toBe(ExitCode.Unexpected);
  });
});
