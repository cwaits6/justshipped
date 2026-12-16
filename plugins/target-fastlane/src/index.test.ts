// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { writeBundle } from "@justshipped/core";
import { SKIPPED } from "@justshipped/plugin-target-pull-request";
import type { Ctx, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fixture, recorder } from "../../target-pull-request/src/__fixtures__/harness";
import { fastlaneTarget } from "./index";

const EN = "Streak reminders nudge you before a streak ends.";
const DE = "Serien-Erinnerungen melden sich, bevor eine Serie endet.";

const store = (prefix: string, locales: { app_store?: string; play?: string } = {}) => ({
  appStore: {
    path: `${prefix}store/app-store.txt`,
    ...(locales.app_store === undefined ? {} : { locale: locales.app_store }),
  },
  play: {
    path: `${prefix}store/play.txt`,
    ...(locales.play === undefined ? {} : { locale: locales.play }),
  },
});

function release(recorded: { app_store?: string; play?: string } = {}): ReleaseBundle {
  return {
    schemaVersion: 1,
    app: "Pebble",
    version: "1.4.0",
    prerelease: false,
    languages: ["en", "de"],
    range: { from: "v1.3.0", to: "v1.4.0" },
    generatedAt: "2026-11-30T12:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [],
    genericLine: null,
    securityLine: null,
    outputs: { changelog: { path: "changelog.md" }, social: [], images: [], store: store("") },
    translations: {
      de: {
        items: [],
        outputs: {
          changelog: { path: "de/changelog.md" },
          social: [],
          images: [],
          store: store("de/", recorded),
        },
      },
    },
    fileHashes: {},
    overrides: [],
  };
}

let root: string;
let repo: string;
let dir: string;
let fetched: string[];

async function bundle(
  texts: { en?: string; de?: string } = {},
  recorded: { app_store?: string; play?: string } = {},
): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  await writeBundle(dir, release(recorded), {
    "changelog.md": "## New\n",
    "de/changelog.md": "## Neu\n",
    "store/app-store.txt": `${texts.en ?? EN}\n`,
    "store/play.txt": `${texts.en ?? EN}\n`,
    "de/store/app-store.txt": `${texts.de ?? DE}\n`,
    "de/store/play.txt": `${texts.de ?? DE}\n`,
  });
}

function ctx(env: Record<string, string> = {}, fetch?: typeof globalThis.fetch) {
  const logs: string[] = [];
  const log = (message: string) => void logs.push(message);
  const context: Ctx = {
    logger: { debug: log, info: log, warn: log, error: log },
    fetch:
      fetch ??
      (((input: string | URL | Request) => {
        fetched.push(String(input));
        return Promise.reject(new Error("no network in tests"));
      }) as typeof globalThis.fetch),
    env: (name) => env[name],
    cwd: repo,
    signal: new AbortController().signal,
  };
  return { ctx: context, logs };
}
const settings = (values: Record<string, unknown> = {}) => fastlaneTarget.settings.parse(values);

/** Every file under the repository's fastlane folder, relative to it, with its text. */
async function written(base = join(repo, "fastlane")): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  const entries = await readdir(base, { recursive: true, withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    found[relative(base, path)] = await readFile(path, "utf8");
  }
  return found;
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "justshipped-fastlane-")));
  repo = join(root, "pebble");
  await mkdir(join(repo, ".git"), { recursive: true });
  dir = join(repo, ".justshipped", "releases", "1.4.0");
  fetched = [];
  await bundle();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("fastlane target", () => {
  it("writes files only, with fastlane's default folder and both stores", () => {
    expect(fastlaneTarget.capabilities).toEqual({
      drafts: false,
      approval: false,
      media: "none",
      channels: [],
    });
    expect(settings()).toEqual({
      path: "fastlane/metadata",
      android_dir: "android",
      stores: ["app_store", "play"],
      locales: {},
      existing: {},
    });
    expect(() => settings({ version_code: 0 })).toThrow();
    expect(() => settings({ version_code: 1.5 })).toThrow();
    expect(() => settings({ version_code: 42, version_code_env: "PEBBLE_CODE" })).toThrow(
      /not both/,
    );
    expect(() => settings({ version_code_env: "not a name" })).toThrow();
    expect(() => settings({ android_dir: "../android" })).toThrow();
    expect(() => settings({ stores: [] })).toThrow();
    expect(() => settings({ stores: ["steam"] })).toThrow();
    expect(() => settings({ locales: { de: { play: "../de" } } })).toThrow();
  });

  it("writes one file per language under each store's locale code", async () => {
    const plan = await fastlaneTarget.plan(ctx().ctx, { dir }, settings({ version_code: 42 }));
    expect(plan.actions).toHaveLength(4);
    expect(await written()).toEqual({});

    const result = await fastlaneTarget.publish(ctx().ctx, { dir }, settings({ version_code: 42 }));
    expect(result).toEqual({
      links: [],
      ids: { path: join(repo, "fastlane", "metadata"), app_store: "2 file(s)", play: "2 file(s)" },
    });
    expect(await written()).toEqual({
      "metadata/en-US/release_notes.txt": EN,
      "metadata/de-DE/release_notes.txt": DE,
      "metadata/android/en-US/changelogs/42.txt": EN,
      "metadata/android/de-DE/changelogs/42.txt": DE,
    });
    expect(fetched).toEqual([]);
  });

  it("takes a locale from the config first, then from the bundle, then the defaults", async () => {
    await bundle({}, { app_store: "de-DE", play: "de-DE" });
    await fastlaneTarget.publish(
      ctx().ctx,
      { dir },
      settings({
        version_code: 7,
        stores: ["play"],
        locales: { en: { play: "en-GB" } },
        android_dir: "play",
      }),
    );
    expect(Object.keys(await written())).toEqual(
      expect.arrayContaining([
        "metadata/play/en-GB/changelogs/7.txt",
        "metadata/play/de-DE/changelogs/7.txt",
      ]),
    );
    expect(Object.keys(await written())).toHaveLength(2);
  });

  it("takes the version code from the env var named by version_code_env", async () => {
    await fastlaneTarget.publish(
      ctx({ PEBBLE_VERSION_CODE: "1042" }).ctx,
      { dir },
      settings({ stores: ["play"], version_code_env: "PEBBLE_VERSION_CODE" }),
    );
    expect(await written()).toHaveProperty(["metadata/android/en-US/changelogs/1042.txt"]);
  });

  it("names the variable, never its value, when it is not a version code", async () => {
    const error = await fastlaneTarget
      .publish(
        ctx({ PEBBLE_VERSION_CODE: "secret-ish-1.2" }).ctx,
        { dir },
        settings({ version_code_env: "PEBBLE_VERSION_CODE" }),
      )
      .catch((caught: unknown) => caught);
    expect(String(error)).toContain("PEBBLE_VERSION_CODE is not a Play version code");
    expect(String(error)).not.toContain("secret-ish");
    expect(await written()).toEqual({});
  });

  it.each([
    [{}, "no version code (set version_code or version_code_env)"],
    [
      { version_code_env: "PEBBLE_VERSION_CODE" },
      "no version code (PEBBLE_VERSION_CODE is not set)",
    ],
  ])("without a version code writes no Play file and says why (%j)", async (values, why) => {
    const plan = await fastlaneTarget.plan(ctx().ctx, { dir }, settings(values));
    expect(plan.actions[0]).toBe(`The Google Play file is not written: ${why}`);
    const { ctx: context, logs } = ctx();
    const result = await fastlaneTarget.publish(context, { dir }, settings(values));
    expect(result.ids).toMatchObject({ app_store: "2 file(s)", play: `skipped: ${why}` });
    expect(logs).toContain(`fastlane: The Google Play file is not written: ${why}`);
    expect(Object.keys(await written()).sort()).toEqual([
      "metadata/de-DE/release_notes.txt",
      "metadata/en-US/release_notes.txt",
    ]);
  });

  it.each([
    [
      "play",
      { de: "ä".repeat(501) },
      "play: the de text (de-DE) is 501 characters; Google Play allows 500",
    ],
    [
      "app_store",
      { en: "x".repeat(4001) },
      "app_store: the en text (en-US) is 4001 characters; App Store allows 4000",
    ],
  ])("fails on %s text over the limit and writes nothing", async (_store, texts, message) => {
    await bundle(texts);
    await expect(
      fastlaneTarget.publish(ctx().ctx, { dir }, settings({ version_code: 42 })),
    ).rejects.toThrow(message);
    expect(await written()).toEqual({});
  });

  it("counts characters as a person sees them", async () => {
    await bundle({ de: "👍🏽".repeat(500) });
    await fastlaneTarget.publish(
      ctx().ctx,
      { dir },
      settings({ version_code: 3, stores: ["play"] }),
    );
    expect(Object.keys(await written())).toHaveLength(2);
  });

  it("fails when two languages go to one locale", async () => {
    await expect(
      fastlaneTarget.publish(
        ctx().ctx,
        { dir },
        settings({ stores: ["app_store"], locales: { de: { app_store: "en-US" } } }),
      ),
    ).rejects.toThrow(/en and de texts both go to en-US/);
    expect(await written()).toEqual({});
  });

  it("compares locales without case and writes the store's own spelling", async () => {
    await expect(
      fastlaneTarget.publish(
        ctx().ctx,
        { dir },
        settings({ stores: ["app_store"], locales: { de: { app_store: "en-us" } } }),
      ),
    ).rejects.toThrow(/en and de texts both go to en-US/);
    await fastlaneTarget.publish(
      ctx().ctx,
      { dir },
      settings({ stores: ["app_store"], locales: { de: { app_store: "de-de" } } }),
    );
    expect(Object.keys(await written()).sort()).toEqual([
      "metadata/de-DE/release_notes.txt",
      "metadata/en-US/release_notes.txt",
    ]);
  });

  it("fails on a locale the store does not list, writing nothing", async () => {
    await expect(
      fastlaneTarget.publish(
        ctx().ctx,
        { dir },
        settings({ stores: ["app_store"], locales: { en: { app_store: "en" } } }),
      ),
    ).rejects.toThrow(/"?en"? for the en text is not a locale App Store lists/);
    expect(await written()).toEqual({});
  });

  it("writes only the stores asked for", async () => {
    await fastlaneTarget.publish(ctx().ctx, { dir }, settings({ stores: ["app_store"] }));
    expect(Object.keys(await written()).sort()).toEqual([
      "metadata/de-DE/release_notes.txt",
      "metadata/en-US/release_notes.txt",
    ]);
  });

  describe("refuses a path from the config before writing anything", () => {
    it.each([
      ["leaves the repository", () => "../fastlane/metadata", /outside the repository/],
      ["is absolute and outside", () => join(root, "metadata"), /outside the repository/],
      ["is inside the bundle", () => join(dir, "metadata"), /inside the bundle/],
    ])("one that %s", async (_why, path, message) => {
      for (const run of ["plan", "publish"] as const) {
        await expect(
          fastlaneTarget[run](ctx().ctx, { dir }, settings({ path: path(), version_code: 1 })),
        ).rejects.toThrow(message);
      }
      expect(await written(root)).not.toHaveProperty(["metadata/en-US/release_notes.txt"]);
    });

    it("one that follows a symlink out of the repository, also below the folder", async () => {
      await mkdir(join(root, "elsewhere"));
      await symlink(join(root, "elsewhere"), join(repo, "fastlane"));
      await expect(
        fastlaneTarget.publish(ctx().ctx, { dir }, settings({ version_code: 1 })),
      ).rejects.toThrow(/outside the repository/);
      await rm(join(repo, "fastlane"));
      await mkdir(join(repo, "fastlane", "metadata"), { recursive: true });
      await symlink(join(root, "elsewhere"), join(repo, "fastlane", "metadata", "de-DE"));
      for (const run of ["plan", "publish"] as const) {
        await expect(
          fastlaneTarget[run](ctx().ctx, { dir }, settings({ version_code: 1 })),
        ).rejects.toThrow(/outside the repository/);
      }
      expect(await written(join(root, "elsewhere"))).toEqual({});
      // Checked before the first write, so no other language was written either.
      expect(await written()).toEqual({});
    });
  });

  describe("with pull_request", () => {
    const API = "https://api.github.com/repos/example/pebble";
    const values = {
      version_code: 42,
      pull_request: { host: "github", repo: "example/pebble" },
    };

    it("plans with no request", async () => {
      const plan = await fastlaneTarget.plan(ctx().ctx, { dir }, settings(values));
      expect(plan.summary).toBe(
        "Draft pull request on GitHub example/pebble: fastlane metadata, justshipped/fastlane/1.4.0 into the default branch",
      );
      expect(plan.actions).toContain("Write fastlane/metadata/android/de-DE/changelogs/42.txt");
      expect(fetched).toEqual([]);
    });

    it("reads no Google Play text when only App Store text is asked for", async () => {
      await rm(join(dir, "store", "play.txt"));
      const plan = await fastlaneTarget.plan(
        ctx().ctx,
        { dir },
        settings({ ...values, stores: ["app_store"] }),
      );
      expect(plan.actions).toContain("Write fastlane/metadata/en-US/release_notes.txt");
      expect(fetched).toEqual([]);
    });

    it("refuses in the plan a branch that publish would refuse", async () => {
      const bad = { ...values, pull_request: { ...values.pull_request, branch: "notes/../x" } };
      await expect(fastlaneTarget.plan(ctx().ctx, { dir }, settings(bad))).rejects.toThrow(
        /Not a usable branch name/,
      );
      expect(fetched).toEqual([]);
    });

    it("sends nothing and reports the skip when only Play text is asked for with no version code", async () => {
      const only = { pull_request: values.pull_request, stores: ["play"] };
      const plan = await fastlaneTarget.plan(ctx().ctx, { dir }, settings(only));
      expect(plan.summary).toMatch(/^No pull request/);
      const result = await fastlaneTarget.publish(ctx().ctx, { dir }, settings(only));
      expect(result).toEqual({
        links: [],
        ids: { play: "skipped: no version code (set version_code or version_code_env)" },
        skipped:
          "No pull request was opened or updated: every store was skipped, so there was nothing to commit.",
      });
      expect(fetched).toEqual([]);
    });

    it("passes on why nothing was sent when the pull request checks refuse the branch", async () => {
      const data = await fixture("github");
      // The branch is already there and no earlier run recorded leaving it at that commit.
      const host = recorder({
        [`GET ${API}`]: { body: data.repo },
        [`GET ${API}/git/ref/heads/justshipped/fastlane/1.4.0`]: { body: data.headRef },
      });
      const { ctx: context, logs } = ctx({ GITHUB_TOKEN: "pebble-test-token" }, host.fetch);
      const result = await fastlaneTarget.publish(context, { dir }, settings(values));
      expect(result.links).toEqual([]);
      expect(result.skipped).toBe(SKIPPED.notRecorded);
      expect(result.ids).toEqual({ app_store: "2 file(s)", play: "2 file(s)" });
      expect(host.calls().filter((call) => /^(POST|PATCH|PUT|DELETE) /.test(call))).toEqual([]);
      expect(logs.join("\n")).toMatch(/already exists/);
    });

    it("commits every locale's files in one commit and opens a draft pull request", async () => {
      const data = await fixture("github");
      const host = recorder({
        [`GET ${API}`]: { body: data.repo },
        [`GET ${API}/git/ref/heads/justshipped/fastlane/1.4.0`]: { status: 404, body: {} },
        [`GET ${API}/git/ref/heads/main`]: { body: data.baseRef },
        [`GET ${API}/git/commits/1111111111111111111111111111111111111111`]: {
          body: data.baseCommit,
        },
        [`POST ${API}/git/blobs`]: { status: 201, body: data.blob },
        [`POST ${API}/git/trees`]: { status: 201, body: data.tree },
        [`POST ${API}/git/commits`]: { status: 201, body: data.commit },
        [`POST ${API}/git/refs`]: { status: 201, body: data.headRef },
        [`GET ${API}/pulls?state=open&head=example%3Ajustshipped%2Ffastlane%2F1.4.0&base=main`]: {
          body: [],
        },
        [`POST ${API}/pulls`]: { status: 201, body: data.pull },
      });
      const result = await fastlaneTarget.publish(
        ctx({ GITHUB_TOKEN: "pebble-test-token" }, host.fetch).ctx,
        { dir },
        settings(values),
      );
      expect(result.links).toEqual([expect.objectContaining({ label: "Draft pull request" })]);
      expect(result.ids).toMatchObject({ app_store: "2 file(s)", play: "2 file(s)" });
      const blobs = host
        .sent("POST", `${API}/git/blobs`)
        .map((sent) =>
          Buffer.from((sent.body as { content: string }).content, "base64").toString(),
        );
      expect(blobs.sort()).toEqual([DE, DE, EN, EN]);
      expect(host.sent("POST", `${API}/git/commits`)).toHaveLength(1);
      const tree = JSON.stringify(host.sent("POST", `${API}/git/trees`)[0]?.body);
      expect(tree).toContain("fastlane/metadata/de-DE/release_notes.txt");
      expect(tree).toContain("fastlane/metadata/android/en-US/changelogs/42.txt");
      expect(host.sent("POST", `${API}/pulls`)[0]?.body).toMatchObject({ draft: true });
      expect(await written()).toEqual({});
    });
  });
});
