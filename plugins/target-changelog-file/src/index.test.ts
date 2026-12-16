// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundle } from "@justshipped/core";
import { SKIPPED } from "@justshipped/plugin-target-pull-request";
import type { Ctx, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { b64, fixture, recorder } from "../../target-pull-request/src/__fixtures__/harness";
import { changelogFileTarget } from "./index";
import { writeNoFollow } from "./paths";

const pebble: ReleaseBundle = {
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
  outputs: { changelog: { path: "changelog.md" }, social: [], images: [] },
  translations: {
    de: { items: [], outputs: { changelog: { path: "de/changelog.md" }, social: [], images: [] } },
  },
  fileHashes: {},
  overrides: [],
};

const CHANGELOG = "### New\n\n- Streak reminders follow your time zone.\n";

let root: string;
let repo: string;
let dir: string;
let fetched: string[];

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
const settings = (values: Record<string, unknown>) => changelogFileTarget.settings.parse(values);

async function bundle(changelog = CHANGELOG, version = "1.4.0"): Promise<void> {
  await rm(dir, { recursive: true, force: true });
  await writeBundle(
    dir,
    { ...pebble, version },
    {
      "changelog.md": changelog,
      "de/changelog.md": "### Neu\n\n- Serien-Erinnerungen.\n",
    },
  );
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "justshipped-changelog-file-")));
  repo = join(root, "pebble");
  await mkdir(join(repo, ".git"), { recursive: true });
  dir = join(repo, ".justshipped", "releases", "1.4.0");
  fetched = [];
  await bundle();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("changelog-file target", () => {
  it("writes files only, with defaults for format, position and heading", () => {
    expect(changelogFileTarget.capabilities).toEqual({
      drafts: false,
      approval: false,
      media: "none",
      channels: [],
    });
    expect(settings({ path: "docs/changelog.md" })).toEqual({
      path: "docs/changelog.md",
      format: "md",
      position: "top",
      heading: "## {version} ({date})",
      existing: {},
    });
    expect(() => settings({ path: "x.md", format: "html" })).toThrow();
    expect(() => settings({ path: "x.md", position: "middle" })).toThrow();
    expect(() => settings({ path: "x.md", heading: "## a\n## b" })).toThrow();
    expect(() => settings({ path: "x.md", front_matter: { "bad key": "x" } })).toThrow();
    expect(() => settings({ path: "x.md", front_matter: { title: { nested: 1 } } })).toThrow();
  });

  it("creates the file with front matter and a title, then replaces the entry on a re-run", async () => {
    const values = {
      path: "docs/changelog.md",
      front_matter: { title: "{app} changelog", sidebar_position: 2 },
      title: "# {app} changelog",
    };
    const plan = await changelogFileTarget.plan(ctx().ctx, { dir }, settings(values));
    const file = join(repo, "docs", "changelog.md");
    expect(plan.actions).toEqual([`Create ${file} with the 1.4.0 entry`]);
    await expect(readFile(file)).rejects.toThrow();

    const result = await changelogFileTarget.publish(ctx().ctx, { dir }, settings(values));
    expect(result).toEqual({ links: [], ids: { path: file } });
    const first = await readFile(file, "utf8");
    expect(first).toBe(
      [
        "---",
        'title: "Pebble changelog"',
        "sidebar_position: 2",
        "---",
        "",
        "# Pebble changelog",
        "",
        "<!-- justshipped:changelog:1.4.0:start -->",
        "## 1.4.0 (2026-11-30)",
        "",
        "### New",
        "",
        "- Streak reminders follow your time zone.",
        "<!-- justshipped:changelog:1.4.0:end -->",
        "",
      ].join("\n"),
    );

    await bundle("### New\n\n- Streak reminders, now per habit.\n");
    const again = await changelogFileTarget.plan(ctx().ctx, { dir }, settings(values));
    expect(again.actions).toEqual([`Replace the 1.4.0 entry in ${file}`]);
    await changelogFileTarget.publish(ctx().ctx, { dir }, settings(values));
    const second = await readFile(file, "utf8");
    expect(second.split("justshipped:changelog:1.4.0:start")).toHaveLength(2);
    expect(second.split("---")).toHaveLength(3);
    expect(second).toContain("now per habit");
    expect(second).not.toContain("follow your time zone");
    expect(fetched).toEqual([]);
  });

  it.each([
    ["top", ["1.5.0", "1.4.0"]],
    ["bottom", ["1.4.0", "1.5.0"]],
  ] as const)("puts a new version's entry at the %s", async (position, order) => {
    const values = { path: "CHANGELOG.md", position, heading: "## {app} {version}" };
    await changelogFileTarget.publish(ctx().ctx, { dir }, settings(values));
    await bundle(CHANGELOG, "1.5.0");
    const plan = await changelogFileTarget.plan(ctx().ctx, { dir }, settings(values));
    expect(plan.actions[0]?.startsWith(`Add (${position}) the 1.5.0 entry`)).toBe(true);
    await changelogFileTarget.publish(ctx().ctx, { dir }, settings(values));
    const text = await readFile(join(repo, "CHANGELOG.md"), "utf8");
    const headings = [...text.matchAll(/^## Pebble (\S+)$/gm)].map((match) => match[1]);
    expect(headings).toEqual(order);
  });

  it("refuses in the plan a file that publish would refuse", async () => {
    const file = join(repo, "CHANGELOG.md");
    await writeFile(file, "<!-- justshipped:changelog:1.4.0:start -->\n## 1.4.0\n");
    for (const run of ["plan", "publish"] as const) {
      await expect(
        changelogFileTarget[run](ctx().ctx, { dir }, settings({ path: "CHANGELOG.md" })),
      ).rejects.toThrow(/not its end marker/);
    }
  });

  it("writes another language's changelog when asked", async () => {
    await changelogFileTarget.publish(
      ctx().ctx,
      { dir },
      settings({ path: "de.md", language: "de" }),
    );
    expect(await readFile(join(repo, "de.md"), "utf8")).toContain("Serien-Erinnerungen");
    await expect(
      changelogFileTarget.publish(ctx().ctx, { dir }, settings({ path: "fr.md", language: "fr" })),
    ).rejects.toThrow(/no "fr" translation/);
  });

  it("in MDX, keeps a hostile release note from running in the docs build", async () => {
    await bundle(
      [
        "### New",
        "",
        'import Secret from "../secrets"',
        "export const leak = process.env.TOKEN",
        "- Streaks {process.exit(1)} now <Script src='x' /> work",
        "  export default function X() {}",
        "",
        "```",
        "const kept = { verbatim: true };",
        "```",
      ].join("\n"),
    );
    await changelogFileTarget.publish(
      ctx().ctx,
      { dir },
      settings({ path: "docs/changelog.mdx", format: "mdx", front_matter: { title: "Changelog" } }),
    );
    const text = await readFile(join(repo, "docs", "changelog.mdx"), "utf8");
    const lines = text.split("\n");
    const outside = lines.filter(
      (line, index) =>
        !/^\{\/\* justshipped:changelog:1\.4\.0:(start|end) \*\/\}$/.test(line) &&
        !(lines[index - 1] === "```" && line === "const kept = { verbatim: true };"),
    );
    expect(outside.filter((line) => /[{}<]/.test(line))).toEqual([]);
    expect(outside.filter((line) => /^\s*(import|export)\b/.test(line))).toEqual([]);
    expect(text).toContain("{/* justshipped:changelog:1.4.0:start */}");
    expect(text).toContain("const kept = { verbatim: true };");
    expect(text).toContain("&lt;Script src='x' />");
  });

  describe("refuses a path from the config before writing anything", () => {
    it.each([
      ["leaves the repository", () => "../outside.md", /outside the repository/],
      ["is absolute and outside", () => join(root, "outside.md"), /outside the repository/],
      ["is inside the bundle", () => join(dir, "changelog-copy.md"), /inside the bundle/],
      ["names the repository", () => ".", /repository itself/],
    ])("one that %s", async (_why, path, message) => {
      for (const run of ["plan", "publish"] as const) {
        await expect(
          changelogFileTarget[run](ctx().ctx, { dir }, settings({ path: path() })),
        ).rejects.toThrow(message);
      }
      await expect(readFile(join(root, "outside.md"))).rejects.toThrow();
    });

    it("one that follows a symlink out of the repository", async () => {
      await mkdir(join(root, "elsewhere"));
      await symlink(join(root, "elsewhere"), join(repo, "docs"));
      await expect(
        changelogFileTarget.publish(ctx().ctx, { dir }, settings({ path: "docs/changelog.md" })),
      ).rejects.toThrow(/outside the repository/);
      await expect(readFile(join(root, "elsewhere", "changelog.md"))).rejects.toThrow();
    });

    it("one through a dangling symlink, or one that is a symlink", async () => {
      await symlink(join(root, "missing"), join(repo, "gone"));
      await expect(
        changelogFileTarget.publish(ctx().ctx, { dir }, settings({ path: "gone/changelog.md" })),
      ).rejects.toThrow(/symlink to nothing/);
      await writeFile(join(repo, "real.md"), "mine\n");
      await symlink(join(repo, "real.md"), join(repo, "linked.md"));
      await expect(
        changelogFileTarget.publish(ctx().ctx, { dir }, settings({ path: "linked.md" })),
      ).rejects.toThrow(/is a symlink/);
      expect(await readFile(join(repo, "real.md"), "utf8")).toBe("mine\n");
    });

    it("never writes through a file hard-linked into the bundle", async () => {
      await link(join(dir, "changelog.md"), join(repo, "CHANGELOG.md"));
      await changelogFileTarget.publish(ctx().ctx, { dir }, settings({ path: "CHANGELOG.md" }));
      expect(await readFile(join(dir, "changelog.md"), "utf8")).toBe(CHANGELOG);
      expect(await readFile(join(repo, "CHANGELOG.md"), "utf8")).toContain(
        "justshipped:changelog:1.4.0:start",
      );
      expect((await readdir(repo)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    });

    it("one that changed since it was read, leaving it and no temporary file", async () => {
      const file = join(repo, "CHANGELOG.md");
      await writeFile(file, "theirs\n");
      await expect(writeNoFollow(file, "mine\n", { text: "before\n" })).rejects.toThrow(
        /changed while it was being written/,
      );
      expect(await readFile(file, "utf8")).toBe("theirs\n");
      expect((await readdir(repo)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    });

    it("one inside the bundle's own folder when handed a copy", async () => {
      const copy = join(root, "copy");
      await writeBundle(copy, pebble, { "changelog.md": CHANGELOG, "de/changelog.md": "x\n" });
      await expect(
        changelogFileTarget.publish(
          ctx().ctx,
          { dir: copy, source: dir },
          settings({ path: join(dir, "notes.md") }),
        ),
      ).rejects.toThrow(/inside the bundle/);
    });
  });

  it("inserts the app's name as it is, never reading it as a replacement pattern", async () => {
    await rm(dir, { recursive: true, force: true });
    await writeBundle(
      dir,
      { ...pebble, app: "Pebble $& {date}" },
      { "changelog.md": CHANGELOG, "de/changelog.md": "### Neu\n" },
    );
    await changelogFileTarget.publish(
      ctx().ctx,
      { dir },
      settings({ path: "CHANGELOG.md", heading: "## {app} {version}" }),
    );
    const text = await readFile(join(repo, "CHANGELOG.md"), "utf8");
    expect(text).toContain("\n## Pebble $& {date} 1.4.0\n");
  });

  describe("with pull_request", () => {
    const API = "https://api.github.com/repos/example/pebble-site";
    const values = {
      path: "docs/changelog.mdx",
      format: "mdx",
      pull_request: { host: "github", repo: "example/pebble-site" },
    };

    it("plans with no request and no token", async () => {
      const plan = await changelogFileTarget.plan(ctx().ctx, { dir }, settings(values));
      expect(plan.summary).toBe(
        "Draft pull request on GitHub example/pebble-site: the 1.4.0 entry of docs/changelog.mdx, justshipped/changelog/1.4.0 into the default branch",
      );
      expect(fetched).toEqual([]);
    });

    it.each([
      [{ branch: "notes/../x" }, /Not a usable branch name/],
      [{ branch: "docs", base: "docs" }, /branch and base are both/],
      [{ host: "gitea", repo: "example/pebble-site" }, /needs api_url/],
    ])("refuses in the plan what publish would refuse (%o)", async (change, why) => {
      const bad = { ...values, pull_request: { ...values.pull_request, ...change } };
      await expect(changelogFileTarget.plan(ctx().ctx, { dir }, settings(bad))).rejects.toThrow(
        why,
      );
      expect(fetched).toEqual([]);
    });

    it("refuses a repository path that climbs out, before any request", async () => {
      await expect(
        changelogFileTarget.publish(
          ctx({ GITHUB_TOKEN: "pebble-test-token" }).ctx,
          { dir },
          settings({ ...values, path: "../docs/changelog.mdx" }),
        ),
      ).rejects.toThrow(/Refusing a path/);
      expect(fetched).toEqual([]);
    });

    it("merges the entry into the base branch's file and opens a draft pull request", async () => {
      const data = await fixture("github");
      const existing = `---\ntitle: Changelog\n---\n\n{/* justshipped:changelog:1.3.0:start */}\n## 1.3.0\n{/* justshipped:changelog:1.3.0:end */}\n`;
      const host = recorder({
        [`GET ${API}`]: { body: data.repo },
        [`GET ${API}/contents/docs/changelog.mdx?ref=main`]: {
          body: { type: "file", encoding: "base64", content: b64(existing) },
        },
        [`GET ${API}/git/ref/heads/justshipped/changelog/1.4.0`]: { status: 404, body: {} },
        [`GET ${API}/git/ref/heads/main`]: { body: data.baseRef },
        [`GET ${API}/git/commits/1111111111111111111111111111111111111111`]: {
          body: data.baseCommit,
        },
        [`POST ${API}/git/blobs`]: { status: 201, body: data.blob },
        [`POST ${API}/git/trees`]: { status: 201, body: data.tree },
        [`POST ${API}/git/commits`]: { status: 201, body: data.commit },
        [`POST ${API}/git/refs`]: { status: 201, body: data.headRef },
        [`GET ${API}/pulls?state=open&head=example%3Ajustshipped%2Fchangelog%2F1.4.0&base=main`]: {
          body: [],
        },
        [`POST ${API}/pulls`]: { status: 201, body: data.pull },
      });
      const { ctx: context } = ctx({ GITHUB_TOKEN: "pebble-test-token" }, host.fetch);
      const result = await changelogFileTarget.publish(context, { dir }, settings(values));
      expect(result.links).toEqual([expect.objectContaining({ label: "Draft pull request" })]);
      const [blob] = host.sent("POST", `${API}/git/blobs`);
      const text = Buffer.from(
        ((blob as { body: unknown }).body as { content: string }).content,
        "base64",
      ).toString();
      expect(
        text.startsWith(
          "---\ntitle: Changelog\n---\n\n{/* justshipped:changelog:1.4.0:start */}\n",
        ),
      ).toBe(true);
      expect(text).toContain("{/* justshipped:changelog:1.3.0:start */}");
      const [tree] = host.sent("POST", `${API}/git/trees`);
      expect(JSON.stringify(tree?.body)).toContain('"path":"docs/changelog.mdx"');
      const [pull] = host.sent("POST", `${API}/pulls`);
      expect(pull?.body).toMatchObject({
        draft: true,
        head: "justshipped/changelog/1.4.0",
        base: "main",
      });
      // Nothing is written to the working tree in this mode.
      await expect(readFile(join(repo, "docs", "changelog.mdx"))).rejects.toThrow();
    });

    it("says why nothing was sent when the pull request checks refuse the branch", async () => {
      const data = await fixture("github");
      // The branch is already there and no earlier run recorded leaving it at that commit.
      const host = recorder({
        [`GET ${API}`]: { body: data.repo },
        [`GET ${API}/contents/docs/changelog.mdx?ref=main`]: { status: 404, body: {} },
        [`GET ${API}/git/ref/heads/justshipped/changelog/1.4.0`]: { body: data.headRef },
      });
      const { ctx: context, logs } = ctx({ GITHUB_TOKEN: "pebble-test-token" }, host.fetch);
      const result = await changelogFileTarget.publish(context, { dir }, settings(values));
      expect(result).toEqual({ links: [], ids: {}, skipped: SKIPPED.notRecorded });
      expect(host.calls().filter((call) => /^(POST|PATCH|PUT|DELETE) /.test(call))).toEqual([]);
      expect(logs.join("\n")).toMatch(/already exists/);
      await expect(readFile(join(repo, "docs", "changelog.mdx"))).rejects.toThrow();
    });
  });
});
