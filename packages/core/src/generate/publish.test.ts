// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Config, type Ctx, defineTargetPlugin, type ReleaseBundle } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { writeBundle } from "../bundle";
import { ConfigError } from "../config";
import { TargetError } from "./errors";
import { PUBLISHED_JSON, publishTargets } from "./publish";

const bundle: ReleaseBundle = {
  schemaVersion: 1,
  app: "Pebble",
  version: "1.2.0",
  prerelease: false,
  languages: ["en"],
  range: { from: "v1.1.0", to: "v1.2.0" },
  generatedAt: "2026-05-04T12:00:00.000Z",
  generator: { name: "justshipped", version: "0.0.0" },
  model: null,
  changes: [],
  items: [],
  genericLine: null,
  securityLine: null,
  outputs: { changelog: { path: "changelog.md" }, social: [], images: [] },
  fileHashes: {},
  overrides: [],
};
const ctx: Ctx = {
  cwd: "/repo",
  fetch: () => Promise.reject(new Error("no network in tests")),
  env: () => undefined,
  signal: new AbortController().signal,
  logger: { debug() {}, info() {}, warn() {}, error() {} },
};

const sent: string[] = [];
const folder = defineTargetPlugin({
  id: "pebble-folder",
  kind: "target",
  version: "0.0.0",
  capabilities: { drafts: true, approval: false, media: "none", channels: [] },
  settings: z.object({ place: z.string(), fail: z.boolean().default(false) }),
  async plan(_ctx, _bundle, settings) {
    return { summary: `Copy to ${settings.place}`, actions: ["copy changelog.md"] };
  },
  async publish(_ctx, _bundle, settings) {
    if (settings.fail) throw new Error("disk full");
    sent.push(settings.place);
    return {
      links: [{ label: "Folder", url: `https://pebble.example.com/${settings.place}` }],
      ids: { place: settings.place },
    };
  },
});

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-publish-"));
  await writeBundle(dir, bundle, { "changelog.md": "## New\n\n- Streak reminders\n" });
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function publish(targets: unknown[], rest: Partial<Parameters<typeof publishTargets>[0]> = {}) {
  return publishTargets({
    dir,
    config: Config.parse({ app: { name: "Pebble" }, targets }),
    configFile: "justshipped.config.yaml",
    targets: [folder],
    plan: false,
    ctx,
    now: () => new Date("2026-05-04T12:00:00.000Z"),
    ...rest,
  });
}

const readPublished = async () => JSON.parse(await readFile(join(dir, PUBLISHED_JSON), "utf8"));

describe("publishTargets", () => {
  it("plans without publishing or writing published.json", async () => {
    const outcomes = await publish([{ plugin: "pebble-folder", place: "drafts" }], { plan: true });
    expect(outcomes).toEqual([
      {
        id: "pebble-folder",
        plugin: "pebble-folder",
        plan: { summary: "Copy to drafts", actions: ["copy changelog.md"] },
      },
    ]);
    expect(sent).toEqual([]);
    expect(existsSync(join(dir, PUBLISHED_JSON))).toBe(false);
  });

  it("publishes the named targets and records each one, keeping earlier entries", async () => {
    const targets = [
      { plugin: "pebble-folder", id: "drafts", place: "drafts" },
      { plugin: "pebble-folder", id: "site", place: "site" },
    ];
    await publish(targets, { ids: ["drafts"] });
    expect(sent).toEqual(["drafts"]);
    await publish(targets, { ids: ["site"], overrides: { site: { place: "site-2" } } });
    expect(sent).toEqual(["drafts", "site-2"]);
    expect(await readPublished()).toEqual({
      schemaVersion: 1,
      targets: {
        drafts: {
          publishedAt: "2026-05-04T12:00:00.000Z",
          links: [{ label: "Folder", url: "https://pebble.example.com/drafts" }],
          ids: { place: "drafts" },
        },
        site: {
          publishedAt: "2026-05-04T12:00:00.000Z",
          links: [{ label: "Folder", url: "https://pebble.example.com/site-2" }],
          ids: { place: "site-2" },
        },
      },
    });
  });

  it("runs a target the config does not list when its settings are passed in", async () => {
    const outcomes = await publish([], {
      plan: true,
      overrides: { "pebble-folder": { place: "inbox" } },
    });
    expect(outcomes[0]?.plan?.summary).toBe("Copy to inbox");
  });

  it("rejects an unknown id, an unavailable plugin and bad settings as config errors", async () => {
    await expect(publish([], { ids: ["pebble-nowhere"] })).rejects.toThrow(ConfigError);
    await expect(publish([{ plugin: "pebble-fax" }])).rejects.toThrow(ConfigError);
    await expect(publish([{ plugin: "pebble-folder" }])).rejects.toThrow(/place/);
  });

  it("reports a target that fails as a target error", async () => {
    await expect(
      publish([{ plugin: "pebble-folder", place: "drafts", fail: true }]),
    ).rejects.toThrow(TargetError);
  });
});
