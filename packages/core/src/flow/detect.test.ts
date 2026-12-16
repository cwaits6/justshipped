// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { Config, type ConfigInput } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import {
  changesetsVersion,
  type DetectOptions,
  detectRelease,
  manifestVersion,
  parseReleasePleaseTitle,
} from "./detect";
import { GitError, type GitRunner } from "./git";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const MERGE = "c".repeat(40);

const CHANGELOG = `# Changelog

## [1.2.0](https://github.com/example/pebble/compare/v1.1.0...v1.2.0) (2026-03-02)

### Features

* add streak reminders

## 1.1.0

* older
`;

// biome-ignore lint/suspicious/noExplicitAny: tests change single fields deep inside a payload
async function payload(name: string): Promise<Record<string, any>> {
  const url = new URL(`./fixtures/events/${name}.json`, import.meta.url);
  return JSON.parse(await readFile(url, "utf8"));
}

/** A git that knows only the given `<sha>:<path>` files and the changed-file list. */
function fakeGit(files: Record<string, string> = {}, changed?: string[]): GitRunner {
  return async (args) => {
    if (args[0] === "show") {
      const found = files[String(args.at(-1))];
      if (found !== undefined) return found;
    } else if (args[0] === "diff" && changed !== undefined) {
      return changed.join("\0");
    }
    throw new GitError(`git ${args[0]} failed: fatal: path 'x' does not exist in 'y'`, 128);
  };
}

function detect(
  name: string,
  body: unknown,
  release: ConfigInput["release"] = {},
  options: Partial<DetectOptions> = {},
) {
  return detectRelease(
    { name, payload: body },
    { config: Config.parse({ release }), git: fakeGit(), ...options },
  );
}

describe("pull requests", () => {
  it("previews a release-please PR with the version from its title", async () => {
    const result = await detect(
      "pull_request",
      await payload("pull_request.release-please"),
      { tool: "release-please" },
      { git: fakeGit({ [`${HEAD}:CHANGELOG.md`]: CHANGELOG }) },
    );
    expect(result).toMatchObject({
      mode: "preview",
      version: "1.2.0",
      tag: "v1.2.0",
      prNumber: 41,
      prerelease: false,
      toolNotes: "### Features\n\n* add streak reminders",
    });
  });

  it("recognises release-please by its label alone and reads the manifest at the head", async () => {
    const body = await payload("pull_request.release-please");
    body.pull_request.head.ref = "release-next";
    body.pull_request.title = "chore: release main";
    const git = fakeGit({ [`${HEAD}:.release-please-manifest.json`]: '{ ".": "1.2.0" }' });
    expect(await detect("pull_request", body, {}, { git })).toMatchObject({
      mode: "preview",
      version: "1.2.0",
      prNumber: 41,
    });
  });

  it("reads the merge commit when the head commit was not fetched", async () => {
    const body = await payload("pull_request.release-please");
    body.pull_request.title = "chore: release main";
    const git = fakeGit({ [`${MERGE}:.release-please-manifest.json`]: '{ ".": "1.2.0" }' });
    expect(await detect("pull_request", body, {}, { git })).toMatchObject({ version: "1.2.0" });
  });

  it("previews a Changesets PR with the version of the changed package.json", async () => {
    const git = fakeGit(
      {
        [`${BASE}:package.json`]: '{ "name": "pebble", "version": "1.1.0" }',
        [`${HEAD}:package.json`]: '{ "name": "pebble", "version": "1.2.0" }',
      },
      ["CHANGELOG.md", "package.json"],
    );
    const result = await detect(
      "pull_request",
      await payload("pull_request.changesets"),
      { tool: "changesets" },
      { git },
    );
    expect(result).toMatchObject({
      mode: "preview",
      version: "1.2.0",
      tag: "v1.2.0",
      prNumber: 42,
    });
  });

  it("picks the one package whose version changed in a Changesets monorepo", async () => {
    const git = fakeGit(
      {
        [`${BASE}:package.json`]: '{ "name": "pebble-monorepo", "version": "0.0.0" }',
        [`${HEAD}:package.json`]: '{ "name": "pebble-monorepo", "version": "0.0.0" }',
        [`${BASE}:apps/web/package.json`]: '{ "name": "@pebble/web", "version": "2.0.0" }',
        [`${HEAD}:apps/web/package.json`]: '{ "name": "@pebble/web", "version": "2.1.0" }',
        [`${BASE}:apps/api/package.json`]: '{ "name": "@pebble/api", "version": "3.0.0" }',
        [`${HEAD}:apps/api/package.json`]: '{ "name": "@pebble/api", "version": "3.0.1" }',
      },
      ["apps/api/package.json", "apps/web/package.json", "package.json"],
    );
    const result = await detect(
      "pull_request",
      await payload("pull_request.changesets"),
      { tool: "changesets", paths: ["apps/web"], tag_pattern: "web@*" },
      { git },
    );
    expect(result).toMatchObject({ mode: "preview", version: "2.1.0", tag: "web@2.1.0" });
  });

  it("does not take another package's version for the selected app", async () => {
    const git = fakeGit(
      {
        [`${BASE}:apps/web/package.json`]: '{ "name": "@pebble/web", "version": "2.0.0" }',
        [`${HEAD}:apps/web/package.json`]: '{ "name": "@pebble/web", "version": "2.0.0" }',
        [`${BASE}:apps/api/package.json`]: '{ "name": "@pebble/api", "version": "3.0.0" }',
        [`${HEAD}:apps/api/package.json`]: '{ "name": "@pebble/api", "version": "3.0.1" }',
      },
      ["apps/api/package.json"],
    );
    const result = await detect(
      "pull_request",
      await payload("pull_request.changesets"),
      { tool: "changesets", paths: ["apps/web"], tag_pattern: "web@*" },
      { git },
    );
    expect(result).toMatchObject({ mode: "none", prNumber: 42 });
    expect(result.version).toBeUndefined();
  });

  it("falls back to package.json at the merge commit in a shallow checkout", async () => {
    const git = fakeGit({ [`${MERGE}:package.json`]: '{ "version": "1.2.0" }' });
    const body = await payload("pull_request.changesets");
    expect(await detect("pull_request", body, {}, { git })).toMatchObject({
      mode: "preview",
      version: "1.2.0",
    });
  });

  it("previews any PR to the default branch for semantic-release, with the given version", async () => {
    const body = await payload("pull_request.semantic-release");
    const release = { tool: "semantic-release" } as const;
    expect(await detect("pull_request", body, release, { version: "1.2.0" })).toMatchObject({
      mode: "preview",
      version: "1.2.0",
      tag: "v1.2.0",
      prNumber: 43,
    });

    const unversioned = await detect("pull_request", body, release);
    expect(unversioned.mode).toBe("none");
    expect(unversioned.reason).toContain("--version");

    body.pull_request.base.ref = "next";
    expect((await detect("pull_request", body, release, { version: "1.2.0" })).mode).toBe("none");
  });

  it("previews a PR labeled release:preview with the given version", async () => {
    const body = await payload("pull_request.labeled-preview");
    expect(
      await detect("pull_request", body, { tool: "none" }, { version: "1.2.0-beta.1" }),
    ).toMatchObject({
      mode: "preview",
      version: "1.2.0-beta.1",
      tag: "v1.2.0-beta.1",
      prNumber: 44,
      prerelease: true,
    });
    expect(
      await detect("pull_request", body, { tool: "none" }, { version: "v1.2.0" }),
    ).toMatchObject({ version: "1.2.0", tag: "v1.2.0" });
  });

  describe("working the version out", () => {
    const TAGGED = "d".repeat(40);
    /** A git with one stable tag, `v1.4.0`, and the given commit messages since it. */
    function historyGit(messages: string[], shallow = false): GitRunner {
      return async (args) => {
        if (args[0] === "rev-parse") return shallow ? "true\n" : "false\n";
        if (args[0] === "for-each-ref") return `v1.4.0\0${TAGGED}\0\n`;
        if (args[0] === "log") {
          expect(args).toContain(`${TAGGED}..HEAD`);
          return messages.map((message, i) => `\0${String(i).repeat(40)}\0${message}\0`).join("");
        }
        throw new GitError(`git ${args[0]} failed: fatal: path 'x' does not exist in 'y'`, 128);
      };
    }

    it.each([
      ["pull_request.labeled-preview", { tool: "none" }],
      ["pull_request.semantic-release", { tool: "semantic-release" }],
    ] as const)("infers it for %s when asked", async (name, release) => {
      const body = await payload(name);
      const git = historyGit(["feat: streak reminders", "fix: sync"]);
      const detection = await detect("pull_request", body, release, { git, inferVersion: true });
      expect(detection).toMatchObject({
        mode: "preview",
        version: "1.5.0",
        tag: "v1.5.0",
        inferred: { version: "1.5.0", from: "v1.4.0", bump: "minor", features: 1, fixes: 1 },
      });
    });

    it("takes a given --version over the commits", async () => {
      const body = await payload("pull_request.labeled-preview");
      const git = historyGit(["feat: x"]);
      const detection = await detect(
        "pull_request",
        body,
        { tool: "none" },
        { git, inferVersion: true, version: "3.0.0" },
      );
      expect(detection).toMatchObject({ version: "3.0.0" });
      expect(detection.inferred).toBeUndefined();
    });

    it("never infers unless asked, as for ship, approvals and generate", async () => {
      const body = await payload("pull_request.labeled-preview");
      const detection = await detect(
        "pull_request",
        body,
        { tool: "none" },
        {
          git: historyGit(["feat: x"]),
        },
      );
      expect(detection.mode).toBe("none");
      expect(detection.reason).toBe(
        "Looks like a pull request labeled release:preview, but no version was passed in (--version).",
      );
    });

    it("keeps today's answer when release.infer_version.enabled is false", async () => {
      const body = await payload("pull_request.labeled-preview");
      const detection = await detect(
        "pull_request",
        body,
        { tool: "none", infer_version: { enabled: false } },
        { git: historyGit(["feat: x"]), inferVersion: true },
      );
      expect(detection.mode).toBe("none");
      expect(detection.reason).toContain("no version was passed in (--version).");
    });

    it("says why when it cannot", async () => {
      const body = await payload("pull_request.labeled-preview");
      const detection = await detect(
        "pull_request",
        body,
        { tool: "none" },
        {
          git: historyGit(["feat: x"], true),
          inferVersion: true,
        },
      );
      expect(detection.mode).toBe("none");
      expect(detection.reason).toContain("could not be worked out: the checkout is shallow");
    });

    it("leaves release-please alone", async () => {
      const body = await payload("pull_request.release-please");
      const detection = await detect(
        "pull_request",
        body,
        {},
        {
          git: historyGit(["feat!: x"]),
          inferVersion: true,
        },
      );
      expect(detection.inferred).toBeUndefined();
    });
  });

  it("ignores an ordinary PR, a closed release PR, and a fork using a release branch name", async () => {
    expect((await detect("pull_request", await payload("pull_request.plain"))).mode).toBe("none");

    const closed = await payload("pull_request.release-please");
    closed.action = "closed";
    expect((await detect("pull_request", closed)).mode).toBe("none");

    const fork = await payload("pull_request.changesets");
    fork.pull_request.head.repo.full_name = "someone/pebble";
    expect((await detect("pull_request", fork)).mode).toBe("none");
  });
});

describe("a pull request found by a workflow_run job", () => {
  // What the jq filter of the docs/action.md example does with the pull request list.
  function wrap(pulls: Record<string, unknown>[], repo: string, prefix: string) {
    // biome-ignore lint/suspicious/noExplicitAny: a recorded payload, read as the filter reads it
    const found = (pulls as any[]).find(
      (pull) => pull.head?.repo?.full_name === repo && pull.head?.ref?.startsWith(prefix),
    );
    return found === undefined
      ? undefined
      : {
          action: "synchronize",
          number: found.number,
          pull_request: found,
          repository: found.base.repo,
        };
  }

  it("is previewed like the pull_request event it stands for, and a fork's branch is not picked", async () => {
    const pulls = (await payload("rest.pulls.release-please")) as unknown as Record<
      string,
      unknown
    >[];
    const body = wrap(pulls, "example/pebble", "release-please--branches--");
    expect(body?.number).toBe(41);
    const sha = "a".repeat(40);
    const detection = await detect(
      "pull_request",
      body,
      {},
      { git: fakeGit({ [`${sha}:CHANGELOG.md`]: CHANGELOG }) },
    );
    expect(detection).toMatchObject({ mode: "preview", version: "1.2.0", prNumber: 41 });
    expect(wrap(pulls, "example/pebble", "changeset-release/")).toBeUndefined();
  });
});

describe("releases, tags and manual runs", () => {
  it("ships when a release is published", async () => {
    const body = await payload("release.published");
    expect(await detect("release", body, { tool: "release-please" })).toMatchObject({
      mode: "ship",
      version: "1.2.0",
      tag: "v1.2.0",
      prerelease: false,
    });
    expect((await detect("release", { ...body, action: "created" })).mode).toBe("none");
  });

  it("ships only this app's tags when a tag pattern is set", async () => {
    const body = await payload("release.published");
    expect((await detect("release", body, { tag_pattern: "web@*" })).mode).toBe("none");
    body.release.tag_name = "web@2.1.0";
    expect(await detect("release", body, { tag_pattern: "web@*" })).toMatchObject({
      mode: "ship",
      version: "2.1.0",
      tag: "web@2.1.0",
    });
  });

  it("runs single-shot on a tag push when no release PR flow is configured", async () => {
    const body = await payload("push.tag");
    expect(await detect("push", body, { tool: "none" })).toMatchObject({
      mode: "single-shot",
      version: "1.2.0",
      tag: "v1.2.0",
    });
    expect((await detect("push", body, { tool: "release-please" })).mode).toBe("none");
    expect((await detect("push", { ...body, deleted: true }, { tool: "none" })).mode).toBe("none");
  });

  it("ignores a branch push", async () => {
    expect((await detect("push", await payload("push.branch"), { tool: "none" })).mode).toBe(
      "none",
    );
  });

  it("runs single-shot on a manual run with the version input", async () => {
    const body = await payload("workflow_dispatch");
    expect(await detect("workflow_dispatch", body)).toMatchObject({
      mode: "single-shot",
      version: "1.3.0",
      tag: "v1.3.0",
    });
    expect((await detect("workflow_dispatch", { ...body, inputs: {} })).mode).toBe("none");
    expect(
      await detect("workflow_dispatch", { ...body, inputs: { version: " v1.3.0 " } }),
    ).toMatchObject({ version: "1.3.0", tag: "v1.3.0" });
    expect(
      await detect(
        "workflow_dispatch",
        { ...body, inputs: { version: "  " } },
        {},
        { version: "v1.4.0" },
      ),
    ).toMatchObject({ version: "1.4.0", tag: "v1.4.0" });
  });

  it("ignores other events", async () => {
    expect((await detect("issues", {})).mode).toBe("none");
  });
});

describe("version parsing", () => {
  it.each([
    ["chore: release 1.2.0", "1.2.0", undefined],
    ["chore(main): release 1.2.0", "1.2.0", undefined],
    ["chore(main): release web 1.2.0", "1.2.0", "web"],
    ["chore: release pebble 0.1.0", "0.1.0", "pebble"],
    ["chore: release v1.2.0-beta.1", "1.2.0-beta.1", undefined],
    ["chore(release): release 2.0.0+build.5", "2.0.0+build.5", undefined],
  ])("reads the release-please title %j", (title, version, component) => {
    expect(parseReleasePleaseTitle(title)).toEqual(
      component === undefined ? { version } : { version, component },
    );
  });

  it.each(["chore: release main", "feat: release notes for 1.2.0 are ready", "chore: release"])(
    "finds no version in %j",
    (title) => {
      expect(parseReleasePleaseTitle(title)).toBeUndefined();
    },
  );

  it("reads the release-please manifest", () => {
    expect(manifestVersion('{ ".": "1.2.0", "apps/web": "2.0.0" }')).toBe("1.2.0");
    expect(manifestVersion('{ "apps/web": "2.0.0" }')).toBe("2.0.0");
    expect(manifestVersion('{ "apps/web": "2.0.0", "apps/api": "3.0.0" }', ["apps/api/"])).toBe(
      "3.0.0",
    );
    expect(manifestVersion('{ "apps/web": "2.0.0", "apps/api": "3.0.0" }')).toBeUndefined();
    expect(manifestVersion('{ ".": "$(touch x)" }')).toBeUndefined();
    expect(manifestVersion("not json")).toBeUndefined();
  });

  it("reads the Changesets version from package.json", () => {
    expect(changesetsVersion('{ "version": "1.2.0" }', '{ "version": "1.1.0" }')).toBe("1.2.0");
    expect(changesetsVersion('{ "version": "1.2.0" }')).toBe("1.2.0");
    expect(changesetsVersion('{ "version": "1.2.0" }', '{ "version": "1.2.0" }')).toBeUndefined();
    expect(changesetsVersion('{ "name": "pebble" }')).toBeUndefined();
    expect(changesetsVersion(undefined)).toBeUndefined();
  });
});
