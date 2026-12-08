// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Config, defineTargetPlugin, type ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ConfigError } from "../config";
import { docsPagesToSend, docsPullRequestText, docsTargetRun } from "./pull-request";

const PAGE = "# Reminders\n\nPebble reminds you once a day.\n";
const EDITED = "# Reminders\n\nPebble reminds you once a day, or on weekdays only.\n";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

let root: string;
let repo: string;
let dir: string;

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

function bundle(pages: NonNullable<ReleaseBundle["outputs"]["docs"]>["pages"]): ReleaseBundle {
  return {
    schemaVersion: 1,
    app: "Pebble",
    version: "1.4.0",
    prerelease: false,
    languages: ["en"],
    range: { from: null, to: "HEAD" },
    generatedAt: "2026-05-04T12:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [
      {
        id: "item:reminders",
        title: "Weekday reminders | @pebblefan <b>",
        summary: "",
        kind: "new",
        importance: 3,
        audience: "public",
        changeIds: ["pr:github:12"],
      },
    ],
    genericLine: null,
    securityLine: null,
    outputs: { changelog: { path: "changelog.md" }, social: [], images: [], docs: { pages } },
    fileHashes: {},
    overrides: [],
  };
}

const page = (path: string, extra: Record<string, unknown> = {}) => ({
  path,
  file: `docs-updates/${path}`,
  itemIds: ["item:reminders"],
  base: sha(PAGE),
  ...extra,
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-docs-pr-"));
  repo = join(root, "repo");
  dir = join(root, "bundle");
  await put("repo/docs/guide/reminders.md", PAGE);
  await put("bundle/docs-updates/docs/guide/reminders.md", EDITED);
  await put("outside.md", PAGE);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("docsPagesToSend", () => {
  it("sends a page whose path, bundle file and base all check out", async () => {
    const result = await docsPagesToSend({
      dir,
      bundle: bundle([page("docs/guide/reminders.md")]),
      cwd: repo,
      paths: ["docs"],
    });
    expect(result).toEqual({
      pages: [
        {
          path: "docs/guide/reminders.md",
          file: "docs-updates/docs/guide/reminders.md",
          itemIds: ["item:reminders"],
          base: sha(PAGE),
        },
      ],
      warnings: [],
    });
  });

  it.each([
    ["../outside.md", {}],
    ["/etc/passwd", {}],
    ["docs/../../outside.md", {}],
    ["src/app.md", {}],
    ["docs/guide/reminders.md", { file: "changelog.md" }],
    ["docs/guide/reminders.md", { file: "docs-updates/../release.json" }],
  ])("refuses a hand-edited page %s %j", async (path, extra) => {
    const result = await docsPagesToSend({
      dir,
      bundle: bundle([page(path, extra)]),
      cwd: repo,
      paths: ["docs"],
    });
    expect(result.pages).toEqual([]);
    expect(result.warnings).toHaveLength(1);
  });

  it("leaves out a page that changed since its edit, or a bundle file behind a link", async () => {
    await put("repo/docs/guide/reminders.md", `${PAGE}\nMore.\n`);
    const changed = await docsPagesToSend({
      dir,
      bundle: bundle([page("docs/guide/reminders.md")]),
      cwd: repo,
      paths: ["docs"],
    });
    expect(changed.pages).toEqual([]);
    expect(changed.warnings[0]).toMatch(/changed since its edit was made/);

    await put("repo/docs/guide/reminders.md", PAGE);
    await rm(join(dir, "docs-updates"), { recursive: true });
    await symlink(join(root, "repo", "docs"), join(dir, "docs-updates"));
    const linked = await docsPagesToSend({
      dir,
      bundle: bundle([page("docs/guide/reminders.md")]),
      cwd: repo,
      paths: ["docs"],
    });
    expect(linked.pages).toEqual([]);
  });
});

describe("docsPullRequestText", () => {
  it("lists each page with the items it came from, as plain text", () => {
    const { title, body } = docsPullRequestText(bundle([]), [
      { path: "docs/guide/reminders.md", itemIds: ["item:reminders"] },
    ]);
    expect(title).toBe("docs: update the docs for Pebble 1.4.0");
    expect(body).toContain(
      "| docs/guide/reminders.md | Weekday reminders \\| @​pebblefan &lt;b&gt; |",
    );
    expect(body).toMatch(/This is a draft/);
  });
});

describe("docsTargetRun", () => {
  const pullRequest = defineTargetPlugin({
    id: "pull-request",
    kind: "target",
    version: "0.0.0",
    settings: z.object({}),
    capabilities: { drafts: true, approval: false, media: "none", channels: [] },
    async plan() {
      return { summary: "", actions: [] };
    },
    async publish() {
      return { links: [], ids: {} };
    },
  });
  const config = Config.parse({
    outputs: { docs: { enabled: true, target: "docs-pr" } },
    targets: [{ plugin: "pull-request", id: "docs-pr" }, { plugin: "folder" }],
  });

  it("is not the docs target when docs updates are off or the id differs", async () => {
    const input = {
      configFile: "c",
      plugin: pullRequest,
      firstParty: [pullRequest],
      dir,
      cwd: repo,
    };
    expect(await docsTargetRun({ ...input, config, id: "folder" })).toBeUndefined();
    const off = Config.parse({ targets: [{ plugin: "pull-request", id: "docs-pr" }] });
    expect(await docsTargetRun({ ...input, config: off, id: "docs-pr" })).toBeUndefined();
  });

  it("must be the first-party pull-request target", async () => {
    const other = { ...pullRequest, id: "folder" };
    await expect(
      docsTargetRun({
        config,
        configFile: "c",
        id: "docs-pr",
        plugin: other,
        firstParty: [other],
        dir,
        cwd: repo,
      }),
    ).rejects.toThrow(ConfigError);
    const lookalike = { ...pullRequest };
    await expect(
      docsTargetRun({
        config,
        configFile: "c",
        id: "docs-pr",
        plugin: lookalike,
        firstParty: [pullRequest],
        dir,
        cwd: repo,
      }),
    ).rejects.toThrow(ConfigError);
  });

  it("has nothing to send for a roundup", async () => {
    const run = await docsTargetRun({
      config,
      configFile: "c",
      id: "docs-pr",
      plugin: pullRequest,
      firstParty: [pullRequest],
      dir: undefined,
      cwd: repo,
    });
    expect(run?.kind).toBe("nothing");
  });

  it("hands the target each page's base, so it checks the page on the base branch too", async () => {
    await put("bundle/release.json", JSON.stringify(bundle([page("docs/guide/reminders.md")])));
    const run = await docsTargetRun({
      config,
      configFile: "c",
      id: "docs-pr",
      plugin: pullRequest,
      firstParty: [pullRequest],
      dir,
      cwd: repo,
    });
    expect(run).toMatchObject({
      kind: "run",
      defaults: { branch: "justshipped/docs/{version}" },
      overrides: {
        copy: { "docs-updates/docs/guide/reminders.md": "docs/guide/reminders.md" },
        docs_bases: { "docs/guide/reminders.md": sha(PAGE) },
      },
    });
  });
});

describe("outputs.docs config", () => {
  it("is off by default and needs a configured target when on", () => {
    expect(Config.parse({}).outputs.docs).toEqual({
      enabled: false,
      paths: ["docs"],
      max_pages: 10,
    });
    expect(Config.parse({}).release.docs_paths).toEqual([]);
    expect(Config.safeParse({ outputs: { docs: { enabled: true } } }).success).toBe(false);
    expect(
      Config.safeParse({ outputs: { docs: { enabled: true, target: "docs-pr" } } }).success,
    ).toBe(false);
    expect(
      Config.safeParse({
        outputs: { docs: { enabled: true, target: "docs-pr" } },
        targets: [{ plugin: "pull-request", id: "docs-pr" }],
      }).success,
    ).toBe(true);
  });
});
