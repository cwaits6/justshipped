// SPDX-License-Identifier: Apache-2.0
import { Config, type Ctx, defineSourcePlugin } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { ConfigError } from "../config";
import { createGitRunner, type GitRunner } from "../flow";
import type { ResolvedRange } from "../range";
import { buildFixtureRepo, type FixtureRepo } from "../testing/fixture-repo";
import { SourceError } from "./errors";
import { collect, type GenerateOptions, generate } from "./pipeline";

const range: ResolvedRange = {
  from: null,
  to: "HEAD",
  version: "1.0.0",
  prerelease: false,
  mode: "untagged",
  paths: [],
};
const ctx: Ctx = {
  cwd: "/repo",
  fetch: () => Promise.reject(new Error("no network in tests")),
  env: () => undefined,
  signal: new AbortController().signal,
  logger: { debug() {}, info() {}, warn() {}, error() {} },
};
const failing = defineSourcePlugin({
  id: "pebble-tickets",
  kind: "source",
  version: "0.0.0",
  settings: z.object({ project: z.string() }),
  async collect() {
    throw new Error("tracker unavailable");
  },
});

function run(sources: unknown[]) {
  const config = Config.parse({ app: { name: "Pebble" }, sources });
  return collect([failing], config, range, ctx, "justshipped.config.yaml");
}

describe("collect", () => {
  it("rejects a source naming a plugin that is not available as a config error", async () => {
    await expect(run([{ plugin: "git" }])).rejects.toThrow(ConfigError);
  });

  it("rejects settings the plugin does not accept as a config error", async () => {
    await expect(run([{ plugin: "pebble-tickets" }])).rejects.toThrow(ConfigError);
  });

  it("reports a plugin that fails to collect as a source error", async () => {
    const error = run([{ plugin: "pebble-tickets", project: "PEB" }]);
    await expect(error).rejects.toThrow(SourceError);
    await expect(error).rejects.toThrow(/pebble-tickets.*tracker unavailable/);
  });
});

describe("generate with a GitHub source", () => {
  const NOW = new Date("2026-05-04T12:00:00.000Z");
  let repo: FixtureRepo;
  let git: GitRunner;
  const seen: unknown[] = [];
  const github = defineSourcePlugin({
    id: "github",
    kind: "source",
    version: "0.0.0",
    settings: z.object({ repo: z.string(), paths: z.array(z.string()).default([]) }),
    async collect(_ctx, _range, settings) {
      seen.push(settings.repo);
      return [
        {
          id: "pr:github:12",
          source: "github",
          title: "feat: add streak reminders",
          labels: [],
          paths: [],
          breaking: false,
          type: "feat",
          linked: [`commit:${squashed}`],
          hints: { prNumbers: [], ticketRefs: [] },
        },
      ];
    },
  });
  let squashed: string;
  const gitSource = defineSourcePlugin({
    id: "git",
    kind: "source",
    version: "0.0.0",
    settings: z.object({ paths: z.array(z.string()).default([]) }),
    async collect() {
      return [
        {
          id: `commit:${squashed}`,
          source: "git",
          title: "feat: add streak reminders (#12)",
          labels: [],
          paths: [],
          breaking: false,
          type: "feat",
          linked: [],
          hints: { prNumbers: [12], ticketRefs: [] },
        },
      ];
    },
  });

  beforeAll(async () => {
    repo = await buildFixtureRepo("squash-merge");
    git = createGitRunner(repo.dir);
    squashed = (await git(["rev-parse", "HEAD"])).trim();
  });
  afterAll(async () => {
    await repo.cleanup();
  });

  function run(env: Record<string, string>, extra: Partial<GenerateOptions> = {}) {
    seen.length = 0;
    return generate({
      cwd: repo.dir,
      version: "1.1.0",
      sources: [gitSource, github],
      models: { plugins: [], defaults: {} },
      noAi: true,
      now: () => NOW,
      generatorVersion: "0.0.0",
      dryRun: true,
      fresh: false,
      fetch: () => Promise.reject(new Error("no network in tests")),
      env: (name) => env[name],
      warn() {},
      git,
      ...extra,
    });
  }

  it("leaves GitHub out with no origin on github.com or no token", async () => {
    await run({ GITHUB_TOKEN: "placeholder" });
    expect(seen).toEqual([]);
    await git(["remote", "add", "origin", "https://github.com/example/pebble.git"]);
    await run({});
    expect(seen).toEqual([]);
  });

  it("adds GitHub for a github.com origin with a token, and links what it collects", async () => {
    const result = await run({ GITHUB_TOKEN: "placeholder" });
    expect(seen).toEqual(["example/pebble"]);
    const { changes, items } = result.bundle;
    const commit = changes.find((change) => change.id === `commit:${squashed}`);
    expect(commit?.classification).toMatchObject({ excluded: true, rule: "covered-by-pr" });
    expect(commit?.itemId).toBeUndefined();
    const pr = changes.find((change) => change.id === "pr:github:12");
    expect(items.some((item) => item.id === pr?.itemId)).toBe(true);
    expect(result.range.version).toBe(result.bundle.version);
  });
});
