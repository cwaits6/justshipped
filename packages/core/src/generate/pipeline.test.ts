// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CollectedChange,
  Config,
  type Ctx,
  defineRendererPlugin,
  defineSourcePlugin,
} from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import { ConfigError } from "../config";
import { createGitRunner, type GitRunner } from "../flow";
import type { ResolvedRange } from "../range";
import { fakeModel } from "../testing/fake-model";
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

describe("generate across forges and tickets", () => {
  const NOW = new Date("2026-05-04T12:00:00.000Z");
  let repo: FixtureRepo;
  let realGit: GitRunner;
  const seen: Record<string, unknown>[] = [];
  const asked: { ref: string; changeId: string }[] = [];

  const commit = (id: string, title: string, rest: object = {}) => ({
    id,
    source: "git",
    title,
    labels: [],
    paths: [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    ...rest,
  });
  const gitSource = defineSourcePlugin({
    id: "git",
    kind: "source",
    version: "0.0.0",
    settings: z.object({ paths: z.array(z.string()).default([]) }),
    async collect() {
      return [
        commit("commit:a1", "feat: add streak reminders (PEB-88)", { type: "feat" }),
        commit("commit:b2", "fix: harden the login check, peb-89", {
          type: "fix",
          scope: "security",
        }),
        commit("commit:c3", "chore: read UTF-8 and OTHER-7 names", { type: "chore" }),
      ];
    },
  });
  const forge = (id: string) =>
    defineSourcePlugin({
      id,
      kind: "source",
      version: "0.0.0",
      settings: z.looseObject({}),
      async collect(_ctx, _range, settings) {
        seen.push({ plugin: id, ...settings, paths: undefined });
        return [];
      },
    });
  // A neutral pull request that covers the security commit b2.
  const prs = defineSourcePlugin({
    id: "pebble-prs",
    kind: "source",
    version: "0.0.0",
    settings: z.object({}),
    async collect() {
      return [
        commit("pr:github:5", "fix: tidy the sign-in screen", {
          source: "pebble-prs",
          type: "fix",
          linked: ["commit:b2"],
        }),
      ];
    },
  });
  const linear = defineSourcePlugin({
    id: "linear",
    kind: "source",
    version: "0.0.0",
    settings: z.object({ team: z.union([z.string(), z.array(z.string())]) }),
    collect: async () => [],
    async resolveTickets(
      _ctx: Ctx,
      refs: readonly { ref: string; changeId: string }[],
      _settings: unknown,
    ) {
      asked.push(...refs);
      return refs.map(({ ref, changeId }) =>
        commit(`ticket:linear:${ref}`, `Ticket text of ${ref}`, {
          source: "linear",
          linked: [changeId],
        }),
      );
    },
  });

  // A keyed tracker like Jira: references are `KEY-123` for its `project` keys.
  const jira = defineSourcePlugin({
    id: "jira",
    kind: "source",
    version: "0.0.0",
    settings: z.object({ project: z.union([z.string(), z.array(z.string())]) }),
    collect: async () => [],
    async resolveTickets(
      _ctx: Ctx,
      refs: readonly { ref: string; changeId: string }[],
      _settings: unknown,
    ) {
      asked.push(...refs.map((ref) => ({ ...ref, ref: `jira:${ref.ref}` })));
      return refs.map(({ ref, changeId }) =>
        commit(`ticket:jira:${ref}`, `Ticket text of ${ref}`, {
          source: "jira",
          linked: [changeId],
        }),
      );
    },
  });
  // A tracker with references of its own shape, like Shortcut's `sc-123`.
  const shortcut = defineSourcePlugin({
    id: "shortcut",
    kind: "source",
    version: "0.0.0",
    settings: z.object({}),
    collect: async () => [],
    ticketRefs: (change: { id: string }) => (change.id === "commit:b2" ? ["sc-5"] : []),
    ticketKeys: () => ["SC"],
    async resolveTickets(
      _ctx: Ctx,
      refs: readonly { ref: string; changeId: string }[],
      _settings: unknown,
    ) {
      asked.push(...refs);
      return refs.map(({ ref, changeId }) =>
        commit(`ticket:shortcut:${ref}`, `Story text of ${ref}`, {
          source: "shortcut",
          linked: [changeId],
        }),
      );
    },
  });
  const warnings: string[] = [];

  beforeAll(async () => {
    repo = await buildFixtureRepo("squash-merge");
    realGit = createGitRunner(repo.dir);
  });
  afterAll(async () => {
    await repo.cleanup();
  });

  function run(origin: string | undefined, env: Record<string, string>, sources?: unknown[]) {
    seen.length = 0;
    asked.length = 0;
    warnings.length = 0;
    const git: GitRunner = (args) => {
      if (args[0] !== "remote") return realGit(args);
      return origin === undefined
        ? Promise.reject(new Error("No such remote"))
        : Promise.resolve(origin);
    };
    return generate({
      cwd: repo.dir,
      version: "1.1.0",
      sources: [
        gitSource,
        forge("github"),
        forge("gitlab"),
        forge("gitea"),
        prs,
        linear,
        jira,
        shortcut,
      ],
      models: { plugins: [], defaults: {} },
      noAi: true,
      now: () => NOW,
      generatorVersion: "0.0.0",
      dryRun: true,
      fresh: false,
      fetch: () => Promise.reject(new Error("no network in tests")),
      env: (name) => env[name],
      warn: (message) => void warnings.push(message),
      git,
      ...(sources === undefined ? {} : { configPath: writeConfig(sources) }),
    });
  }
  function writeConfig(sources: unknown[]): string {
    const path = join(repo.dir, "justshipped.test.json");
    writeFileSync(path, JSON.stringify({ app: { name: "Pebble" }, sources }));
    return path;
  }

  it.each([
    [
      "git@gitlab.com:example/apps/pebble.git",
      { GITLAB_TOKEN: "placeholder" },
      [{ plugin: "gitlab", project: "example/apps/pebble" }],
    ],
    [
      "https://git.pebble.example.com/example/pebble.git",
      {
        GITLAB_TOKEN: "placeholder",
        GITLAB_CI: "true",
        CI_SERVER_HOST: "git.pebble.example.com",
        CI_SERVER_URL: "https://git.pebble.example.com",
        CI_PROJECT_PATH: "example/pebble",
      },
      [{ plugin: "gitlab", project: "example/pebble", host: "https://git.pebble.example.com" }],
    ],
    [
      "https://codeberg.org/example/pebble.git",
      { GITEA_TOKEN: "placeholder" },
      [{ plugin: "gitea", repo: "example/pebble", host: "https://codeberg.org" }],
    ],
    [
      "https://git.pebble.example.com/example/pebble.git",
      {
        GITEA_TOKEN: "placeholder",
        FORGEJO_ACTIONS: "true",
        GITHUB_REPOSITORY: "example/pebble",
        GITHUB_SERVER_URL: "https://git.pebble.example.com",
        GITHUB_TOKEN: "placeholder",
      },
      [{ plugin: "gitea", repo: "example/pebble", host: "https://git.pebble.example.com" }],
    ],
    // No token, or a host nothing vouches for: git alone, and no request.
    ["git@gitlab.com:example/pebble.git", {}, []],
    ["https://codeberg.org/example/pebble.git", { GITLAB_TOKEN: "placeholder" }, []],
    [
      "https://git.pebble.example.com/example/pebble.git",
      { GITLAB_TOKEN: "placeholder", GITEA_TOKEN: "placeholder" },
      [],
    ],
    [undefined, { GITLAB_TOKEN: "placeholder", GITEA_TOKEN: "placeholder" }, []],
  ])("with no sources configured and origin %s, env %o", async (origin, env, expected) => {
    await run(origin, env);
    expect(JSON.parse(JSON.stringify(seen))).toEqual(expected);
  });

  it("fills in what a configured forge entry leaves out, and keeps what it sets", async () => {
    await run("git@git.pebble.example.com:example/apps/pebble.git", {}, [
      { plugin: "git" },
      { plugin: "gitlab" },
      { plugin: "gitlab", project: "example/other", host: "https://gitlab.pebble.example.com" },
    ]);
    expect(JSON.parse(JSON.stringify(seen))).toEqual([
      { plugin: "gitlab", project: "example/apps/pebble", host: "https://git.pebble.example.com" },
      { plugin: "gitlab", project: "example/other", host: "https://gitlab.pebble.example.com" },
    ]);
    await run("git@git.pebble.example.com:example/pebble.git", {}, [
      { plugin: "gitea" },
      { plugin: "gitea", host: "https://forge.pebble.example.com" },
    ]);
    expect(JSON.parse(JSON.stringify(seen))).toEqual([
      { plugin: "gitea", repo: "example/pebble", host: "https://git.pebble.example.com" },
      { plugin: "gitea", repo: "example/pebble", host: "https://forge.pebble.example.com" },
    ]);
    await run("https://git.pebble.example.com:8443/example/pebble.git", {}, [
      { plugin: "gitlab" },
      { plugin: "gitea" },
    ]);
    expect(JSON.parse(JSON.stringify(seen))).toEqual([
      { plugin: "gitlab", project: "example/pebble", host: "https://git.pebble.example.com:8443" },
      { plugin: "gitea", repo: "example/pebble", host: "https://git.pebble.example.com:8443" },
    ]);
  });

  it("never guesses the host of an entry that names its own project or repo", async () => {
    const env = {
      GITLAB_CI: "true",
      CI_SERVER_URL: "https://git.pebble.example.com",
      CI_PROJECT_PATH: "example/ci",
      FORGEJO_ACTIONS: "true",
      GITHUB_REPOSITORY: "example/ci",
      GITHUB_SERVER_URL: "https://git.pebble.example.com",
    };
    for (const origin of [
      "https://git.pebble.example.com/example/pebble.git",
      "git@github.com:example/pebble.git",
    ]) {
      await run(origin, env, [
        { plugin: "git" },
        { plugin: "gitlab", project: "example/pebble" },
        { plugin: "gitea", repo: "example/pebble" },
      ]);
      expect(JSON.parse(JSON.stringify(seen))).toEqual([
        { plugin: "gitlab", project: "example/pebble" },
        { plugin: "gitea", repo: "example/pebble" },
      ]);
    }
  });

  it("takes nothing for GitLab or Gitea from an origin on another forge", async () => {
    await run("git@github.com:example/pebble.git", {}, [{ plugin: "gitlab" }, { plugin: "gitea" }]);
    expect(JSON.parse(JSON.stringify(seen))).toEqual([{ plugin: "gitlab" }, { plugin: "gitea" }]);
    await run("https://codeberg.org/example/pebble.git", {}, [{ plugin: "gitlab" }]);
    expect(JSON.parse(JSON.stringify(seen))).toEqual([{ plugin: "gitlab" }]);
    await run("git@gitlab.com:example/pebble.git", {}, [{ plugin: "gitea" }]);
    expect(JSON.parse(JSON.stringify(seen))).toEqual([{ plugin: "gitea" }]);
  });

  it("looks up the tickets the collected changes name, and hides a hidden change's ticket", async () => {
    const result = await run(undefined, {}, [{ plugin: "git" }, { plugin: "linear", team: "PEB" }]);
    expect(asked).toEqual([
      { ref: "PEB-88", changeId: "commit:a1" },
      { ref: "PEB-89", changeId: "commit:b2" },
    ]);
    const { changes, items } = result.bundle;
    const byId = new Map(changes.map((change) => [change.id, change]));
    const feature = byId.get("commit:a1");
    const ticket = byId.get("ticket:linear:PEB-88");
    expect(feature?.linked).toEqual(["ticket:linear:PEB-88"]);
    expect(ticket?.itemId).toBe(feature?.itemId);
    expect(items.find((item) => item.id === feature?.itemId)?.changeIds).toEqual([
      "commit:a1",
      "ticket:linear:PEB-88",
    ]);
    expect(items.some((item) => item.id.includes("ticket"))).toBe(false);

    const fix = byId.get("commit:b2");
    const hidden = byId.get("ticket:linear:PEB-89");
    expect(fix?.classification.security).toBe(true);
    expect(hidden?.classification).toMatchObject({
      security: true,
      decidedBy: "rule",
      rule: "ticket-of-change",
    });
    expect(hidden?.folded).toBe(fix?.folded);
    expect(hidden?.itemId).toBeUndefined();
  });

  it("hides the Jira ticket and the Shortcut story of a security change", async () => {
    const result = await run(undefined, {}, [
      { plugin: "git" },
      { plugin: "jira", project: ["PEB"] },
      { plugin: "shortcut" },
    ]);
    expect(asked).toEqual([
      { ref: "jira:PEB-88", changeId: "commit:a1" },
      { ref: "jira:PEB-89", changeId: "commit:b2" },
      { ref: "sc-5", changeId: "commit:b2" },
    ]);
    const byId = new Map(result.bundle.changes.map((change) => [change.id, change]));
    for (const id of ["ticket:jira:PEB-89", "ticket:shortcut:sc-5"]) {
      expect(byId.get(id)?.classification).toMatchObject({
        security: true,
        rule: "ticket-of-change",
      });
      expect(byId.get(id)?.itemId).toBeUndefined();
    }
    expect(byId.get("ticket:jira:PEB-88")?.classification.security).toBe(false);
  });

  it("warns about a key both Linear and Jira claim and looks it up in neither", async () => {
    await run(undefined, {}, [
      { plugin: "git" },
      { plugin: "linear", team: ["PEB", "OTHER"] },
      { plugin: "jira", project: "peb" },
    ]);
    expect(asked).toEqual([{ ref: "OTHER-7", changeId: "commit:c3" }]);
    expect(warnings).toContain(
      'Ticket key PEB is set for "linear" and "jira", so its references are looked up in neither.',
    );
  });

  it("drops a custom reference whose key a keyed tracker also claims", async () => {
    await run(undefined, {}, [
      { plugin: "git" },
      { plugin: "jira", project: "SC" },
      { plugin: "shortcut" },
    ]);
    expect(asked).toEqual([]);
    expect(warnings).toContain(
      'Ticket key SC is set for "jira" and "shortcut", so its references are looked up in neither.',
    );
  });

  it("hides the ticket of a security commit that a neutral pull request covers", async () => {
    const result = await run(undefined, {}, [
      { plugin: "git" },
      { plugin: "pebble-prs" },
      { plugin: "linear", team: "PEB" },
    ]);
    const byId = new Map(result.bundle.changes.map((change) => [change.id, change]));
    expect(byId.get("commit:b2")?.classification).toMatchObject({
      rule: "covered-by-pr",
      excluded: true,
      security: true,
    });
    expect(byId.get("pr:github:5")?.classification.security).toBe(false);
    const ticket = byId.get("ticket:linear:PEB-89");
    expect(ticket?.linked).toContain("pr:github:5");
    expect(ticket?.classification).toMatchObject({ security: true, rule: "ticket-of-change" });
    expect(ticket?.itemId).toBeUndefined();
    expect(result.bundle.items.flatMap((item) => item.changeIds)).not.toContain(
      "ticket:linear:PEB-89",
    );
  });

  it("reports a ticket lookup that fails as a source error", async () => {
    const config = Config.parse({
      sources: [{ plugin: "git" }, { plugin: "linear", team: "PEB" }],
    });
    const broken = { ...linear, resolveTickets: () => Promise.reject(new Error("tracker down")) };
    await expect(
      collect([gitSource, broken], config, range, ctx, "justshipped.config.yaml"),
    ).rejects.toThrow(/Source "linear" could not look up tickets: tracker down/);
  });
});

describe("generate with screenshots", () => {
  const NOW = new Date("2026-05-04T12:00:00.000Z");
  let repo: FixtureRepo;
  const github = defineSourcePlugin({
    id: "github",
    kind: "source",
    version: "0.0.0",
    settings: z.looseObject({}),
    async collect() {
      return [
        {
          id: "pr:github:12",
          source: "github",
          title: "feat: add a weekly habit summary",
          body: "Shows the week at a glance.\n\nscreenshot: /habits/weekly\n",
          labels: [],
          paths: [],
          breaking: false,
          type: "feat",
          linked: [],
          hints: { prNumbers: [], ticketRefs: [] },
        },
      ];
    },
  });
  const renderer = (render: () => Promise<Uint8Array>) =>
    defineRendererPlugin({
      id: "playwright",
      kind: "renderer",
      version: "0.0.0",
      settings: z.object({ base_url_env: z.string() }),
      async render() {
        return { files: [{ path: "screenshot.png", bytes: await render() }] };
      },
    });

  beforeAll(async () => {
    repo = await buildFixtureRepo("squash-merge");
    writeFileSync(
      join(repo.dir, "justshipped.config.yaml"),
      [
        "app: { name: Pebble, site: 'https://pebble.example.com' }",
        "sources: [{ plugin: github, repo: example/pebble }]",
        "outputs:",
        "  screenshots: { plugin: playwright, base_url_env: PREVIEW_URL }",
        "",
      ].join("\n"),
    );
  });
  afterAll(async () => {
    await repo.cleanup();
  });

  function run(version: string, extra: Partial<GenerateOptions>, warnings: string[]) {
    return generate({
      cwd: repo.dir,
      version,
      sources: [github],
      models: { plugins: [], defaults: {} },
      noAi: true,
      now: () => NOW,
      generatorVersion: "0.0.0",
      dryRun: false,
      fresh: false,
      fetch: () => Promise.reject(new Error("no network in tests")),
      env: () => undefined,
      warn: (message) => void warnings.push(message),
      ...extra,
    });
  }

  it("writes the screenshot of a pull request's route into the bundle", async () => {
    const warnings: string[] = [];
    const shot = new TextEncoder().encode("shot");
    const result = await run("1.1.0", { screenshots: [renderer(async () => shot)] }, warnings);
    expect(warnings).toEqual([]);
    expect(result.bundle.items[0]?.screenshot).toEqual({ route: "/habits/weekly" });
    expect(result.bundle.outputs.images).toEqual([
      {
        path: "images/screenshot-1.png",
        kind: "screenshot",
        itemId: result.bundle.items[0]?.id,
        sidecar: "images/screenshot-1.json",
      },
    ]);
    expect(readFileSync(join(result.dir, "images/screenshot-1.png"), "utf8")).toBe("shot");
    const sidecar = JSON.parse(readFileSync(join(result.dir, "images/screenshot-1.json"), "utf8"));
    expect(sidecar).toMatchObject({ kind: "screenshot", route: "/habits/weekly" });
    expect(sidecar.alt).toMatch(/^Screenshot of .+ in Pebble, the \/habits\/weekly page\.$/);
  });

  it("keeps an edit to a screenshot's alt only while it names the item captured there", async () => {
    const warnings: string[] = [];
    const shots = { screenshots: [renderer(async () => new TextEncoder().encode("shot"))] };
    const first = await run("1.3.0", shots, warnings);
    const path = join(first.dir, "images/screenshot-1.json");
    const own = JSON.parse(readFileSync(path, "utf8"));
    writeFileSync(path, `${JSON.stringify({ ...own, alt: "The weekly habits page." }, null, 2)}\n`);
    const kept = await run("1.3.0", shots, warnings);
    expect(JSON.parse(readFileSync(join(kept.dir, "images/screenshot-1.json"), "utf8")).alt).toBe(
      "The weekly habits page.",
    );
    // The same name now holding another item's edit: the capture keeps its own alt.
    const other = { ...own, itemId: "another-item", alt: "Another item's page." };
    writeFileSync(path, `${JSON.stringify(other, null, 2)}\n`);
    const moved = await run("1.3.0", shots, warnings);
    expect(JSON.parse(readFileSync(join(moved.dir, "images/screenshot-1.json"), "utf8"))).toEqual(
      own,
    );
  });

  it.each([
    "Screenshots need the optional package playwright-core, which is not installed.",
    "The browser for screenshots could not be started.",
  ])("warns and still writes the bundle when: %s", async (message) => {
    const warnings: string[] = [];
    const missing = renderer(() =>
      Promise.reject(Object.assign(new Error(message), { name: "ScreenshotsUnavailable" })),
    );
    const result = await run("1.2.0", { screenshots: [missing], fresh: true }, warnings);
    expect(warnings).toEqual([message]);
    expect(result.written).toBe(true);
    expect(result.bundle.outputs.images).toEqual([]);
    expect(existsSync(join(result.dir, "release.json"))).toBe(true);
    expect(readFileSync(join(result.dir, "changelog.md"), "utf8")).toContain(
      "weekly habit summary",
    );
    expect(existsSync(join(result.dir, "images/screenshot-1.png"))).toBe(false);
  });

  it("points a person's kept card at its item's capture now, and keeps their words", async () => {
    const cards = defineRendererPlugin({
      id: "cards",
      kind: "renderer",
      version: "0.0.0",
      settings: z.looseObject({}),
      async render() {
        return { files: [{ path: "card.png", bytes: new TextEncoder().encode("card") }] };
      },
    });
    const card = {
      plugin: cards,
      size: () => ({ width: 1080, height: 1080, responsive: true, fields: ["screenshot"] }),
    };
    const config = join(repo.dir, "justshipped.config.yaml");
    const plain = readFileSync(config, "utf8");
    writeFileSync(
      config,
      `${plain}  images: { enabled: true }\n  social: { channels: [bluesky] }\n`,
    );
    onTestFinished(() => writeFileSync(config, plain));
    const shot = renderer(async () => new TextEncoder().encode("shot"));
    const first = await run("1.4.0", { screenshots: [shot], renderer: card }, []);
    const card1 = first.bundle.outputs.images.find((image) => image.kind !== "screenshot");
    const name = `${card1?.path.replace(/\.png$/, "")}.json`;
    const path = join(first.dir, name);
    const edited = JSON.parse(readFileSync(path, "utf8"));
    expect(edited.fields.screenshot).toBe("images/screenshot-1.png");
    edited.fields.title = "A person's own headline";
    writeFileSync(path, `${JSON.stringify(edited, null, 2)}\n`);

    // No capture this time: the kept card would otherwise name a screenshot that is gone, or
    // another item's when the routes change.
    const missing = renderer(() =>
      Promise.reject(Object.assign(new Error("no browser"), { name: "ScreenshotsUnavailable" })),
    );
    const second = await run("1.4.0", { screenshots: [missing], renderer: card }, []);
    expect(second.kept).toContain(name);
    const kept = JSON.parse(readFileSync(path, "utf8"));
    expect(kept.fields.title).toBe("A person's own headline");
    expect(kept.fields).not.toHaveProperty("screenshot");
    // The edit records the text written, so the next run still keeps it.
    const third = await run("1.4.0", { screenshots: [missing], renderer: card }, []);
    expect(third.kept).toContain(name);
    expect(JSON.parse(readFileSync(path, "utf8")).fields.title).toBe("A person's own headline");
  });

  it("warns and still writes the bundle with no screenshot renderer at all", async () => {
    const warnings: string[] = [];
    const result = await run("1.3.0", {}, warnings);
    expect(warnings).toEqual([expect.stringContaining("not available")]);
    expect(result.written).toBe(true);
  });
});

describe("generate with feature usage", () => {
  const NOW = new Date("2026-05-04T12:00:00.000Z");
  let repo: FixtureRepo;
  const warnings: string[] = [];
  const queries: { events: readonly string[]; from: string; to: string; project: string }[] = [];
  const commit = (id: string, title: string, rest: object = {}) => ({
    id,
    source: "git",
    title,
    labels: [],
    paths: [],
    breaking: false,
    type: "feat",
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    ...rest,
  });
  const gitSource = defineSourcePlugin({
    id: "git",
    kind: "source",
    version: "0.0.0",
    settings: z.object({ paths: z.array(z.string()).default([]) }),
    async collect() {
      return [
        commit("commit:a1", "feat: snooze a reminder", { paths: ["src/reminders/snooze.ts"] }),
        commit("commit:b2", "feat: streak levels", { paths: ["src/streaks/levels.ts"] }),
        commit("commit:c3", "feat: export to CSV", { labels: ["release:public", "area:export"] }),
      ];
    },
  });
  let counts: Record<string, { events: number; users: number }> = {};
  let failure: Error | undefined;
  // Stands in for the posthog plugin: the core never imports a plugin package.
  const analytics = defineSourcePlugin({
    id: "pebble-analytics",
    kind: "source",
    version: "0.0.0",
    settings: z.object({ project_id: z.string() }),
    collect: async () => [],
    async usage(_ctx, query, settings) {
      queries.push({ ...query, project: settings.project_id });
      if (failure !== undefined) throw failure;
      return query.events.flatMap((event) => {
        const count = counts[event];
        return count === undefined ? [] : [{ event, ...count }];
      });
    },
  });
  const features = [
    { name: "reminders", paths: ["src/reminders"], events: ["reminder_snoozed"] },
    { name: "streaks", paths: ["src/streaks/**"], events: ["streak_level_up", "streak_viewed"] },
    { name: "export", labels: ["area:export"], events: ["export_done"] },
    { name: "widgets", paths: ["src/widgets"], events: ["widget_added"] },
  ];

  beforeAll(async () => {
    repo = await buildFixtureRepo("squash-merge");
  });
  afterAll(async () => {
    await repo.cleanup();
  });

  function run(config: object) {
    warnings.length = 0;
    queries.length = 0;
    const path = join(repo.dir, "justshipped.usage.json");
    writeFileSync(path, JSON.stringify({ app: { name: "Pebble" }, ...config }));
    return generate({
      cwd: repo.dir,
      version: "1.1.0",
      configPath: path,
      sources: [gitSource, analytics],
      models: { plugins: [], defaults: {} },
      noAi: true,
      now: () => NOW,
      generatorVersion: "0.0.0",
      dryRun: true,
      fresh: false,
      fetch: () => Promise.reject(new Error("no network in tests")),
      env: () => undefined,
      warn: (message) => void warnings.push(message),
    });
  }
  const sources = [{ plugin: "git" }, { plugin: "pebble-analytics", project_id: "4242" }];

  it("asks for the touched features' events over the release and ranks the items", async () => {
    counts = {
      reminder_snoozed: { events: 900, users: 57 },
      streak_level_up: { events: 40000, users: 1200 },
      streak_viewed: { events: 9000, users: 112 },
      export_done: { events: 3000, users: 1000 },
    };
    failure = undefined;
    const { bundle } = await run({ sources, rules: { features } });
    expect(warnings).toEqual([]);
    expect(queries).toHaveLength(1);
    const query = queries[0];
    // The untouched feature's event is never asked for.
    expect(query?.events).toEqual([
      "reminder_snoozed",
      "streak_level_up",
      "streak_viewed",
      "export_done",
    ]);
    expect(query?.project).toBe("4242");
    const head = (await createGitRunner(repo.dir)(["log", "-1", "--format=%ct", "HEAD"])).trim();
    expect(query?.to).toBe(new Date(Number(head) * 1000).toISOString());
    expect(Date.parse(query?.from ?? "")).toBeLessThan(Date.parse(query?.to ?? ""));

    // Streaks (1312 people) is raised to 3 and leads on usage; the label decided export's 3,
    // which usage does not change; reminders (57) stays at 2.
    expect(bundle.items.map((item) => [item.title, item.importance])).toEqual([
      ["Streak levels", 3],
      ["Export to CSV", 3],
      ["Snooze a reminder", 2],
    ]);
    const [streaks, exported, reminders] = bundle.items;
    expect(streaks?.usage).toEqual({
      users: 1312,
      events: 49000,
      features: ["streaks"],
      since: query?.from,
      until: query?.to,
      raised: true,
      reason:
        "Raised one step: its features had 1312 people, at least half the 1312 of the most used.",
    });
    expect(exported?.usage).toMatchObject({ users: 1000, raised: false });
    expect(exported?.usage?.reason).toContain("a label set its importance");
    expect(reminders?.usage).toMatchObject({ users: 57, raised: false, features: ["reminders"] });
  });

  it("asks nothing without features, and ranks as before", async () => {
    const { bundle } = await run({ sources });
    expect(queries).toEqual([]);
    expect(bundle.items.every((item) => item.usage === undefined)).toBe(true);
    expect(bundle.items.map((item) => item.title)).toEqual([
      "Export to CSV",
      "Snooze a reminder",
      "Streak levels",
    ]);
  });

  it("warns and ranks without usage when the source fails", async () => {
    failure = new Error("PostHog request failed with HTTP 401.");
    const { bundle } = await run({ sources, rules: { features } });
    failure = undefined;
    expect(warnings).toEqual([
      'Feature usage from "pebble-analytics" was not counted, so items are ranked without it: PostHog request failed with HTTP 401.',
    ]);
    expect(bundle.items.every((item) => item.usage === undefined)).toBe(true);
  });

  it("records no usage when the source answers no counts (a missing key)", async () => {
    counts = {};
    const { bundle } = await run({ sources, rules: { features } });
    expect(queries).toHaveLength(1);
    expect(bundle.items.every((item) => item.usage === undefined)).toBe(true);
  });
});

describe("generate with app areas", () => {
  const NOW = new Date("2026-05-04T12:00:00.000Z");
  let repo: FixtureRepo;
  const commit = (id: string, title: string, rest: object = {}) => ({
    id,
    source: "git",
    title,
    // Labeled public, so the rules decide and only grouping asks the model.
    labels: ["release:public"],
    paths: [],
    breaking: false,
    type: "feat",
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    ...rest,
  });
  const gitSource = defineSourcePlugin({
    id: "git",
    kind: "source",
    version: "0.0.0",
    settings: z.object({ paths: z.array(z.string()).default([]) }),
    async collect() {
      return [
        commit("commit:a1", "feat: streak levels", { paths: ["app/streaks/levels.ts"] }),
        commit("commit:b2", "feat: share a habit with a friend", {
          // The body names an area; only paths and labels (and the model) can set one.
          body: "Touches app/streaks/ and billing.",
          paths: ["app/share/link.ts"],
        }),
      ];
    },
  });
  const areas = {
    streaks: { name: "Streaks", paths: ["app/streaks/**"] },
    reminders: { name: "Reminders", paths: ["app/reminders"] },
    billing: { labels: ["area:billing"] },
  };

  beforeAll(async () => {
    repo = await buildFixtureRepo("squash-merge");
  });
  afterAll(async () => {
    await repo.cleanup();
  });

  async function run(model?: ReturnType<typeof fakeModel>) {
    const path = join(repo.dir, "justshipped.areas.json");
    writeFileSync(
      path,
      JSON.stringify({
        app: { name: "Pebble", areas },
        sources: [{ plugin: "git" }],
        outputs: { images: { enabled: false }, feed: { json: true } },
      }),
    );
    const result = await generate({
      cwd: repo.dir,
      version: model === undefined ? "1.1.0" : "1.2.0",
      configPath: path,
      sources: [gitSource],
      models: {
        plugins: model === undefined ? [] : [{ ...model, id: "ai-sdk" }],
        defaults: { anthropic: { classify: "c", write: "w" } },
      },
      noAi: model === undefined,
      // The fake answers grouping only: the rest is written by rules.
      allowRulesFallback: true,
      now: () => NOW,
      generatorVersion: "0.0.0",
      dryRun: false,
      fresh: true,
      fetch: () => Promise.reject(new Error("no network in tests")),
      env: (name) =>
        model !== undefined && name === "ANTHROPIC_API_KEY" ? "placeholder" : undefined,
      warn() {},
    });
    const feed = JSON.parse(readFileSync(join(result.dir, "whats-new.json"), "utf8"));
    return { bundle: result.bundle, feed };
  }

  it("gives an item touching app/streaks/** the streaks area, without a model", async () => {
    const { bundle, feed } = await run();
    const byTitle = Object.fromEntries(bundle.items.map((item) => [item.title, item.areas]));
    expect(byTitle).toEqual({
      "Streak levels": ["streaks"],
      "Share a habit with a friend": undefined,
    });
    expect(feed.schemaVersion).toBe(2);
    const items = feed.entries[0].items;
    expect(items.find((i: { title: string }) => i.title === "Streak levels")?.areas).toEqual([
      "streaks",
    ]);
    expect("areas" in items.find((i: { title: string }) => i.title !== "Streak levels")).toBe(
      false,
    );
  });

  it("with a model, keeps the rules' areas and adds only listed ones the model names", async () => {
    const model = fakeModel((req) => {
      if (!req.system.startsWith("You group the public changes")) throw new Error("not asked");
      return {
        object: {
          groups: [
            { changeIds: ["commit:a1"], kind: "new", importance: 3, areas: [] },
            {
              changeIds: ["commit:b2"],
              kind: "new",
              importance: 3,
              areas: ["reminders", "admin-tools"],
            },
          ],
        },
      };
    });
    const { bundle, feed } = await run(model);
    expect(model.calls.some((call) => call.prompt.includes('<data name="areas">'))).toBe(true);
    const byTitle = Object.fromEntries(bundle.items.map((item) => [item.title, item.areas]));
    expect(byTitle).toEqual({
      "Streak levels": ["streaks"],
      "Share a habit with a friend": ["reminders"],
    });
    expect(feed.entries[0].items.map((i: { areas?: string[] }) => i.areas)).toEqual(
      bundle.items.map((item) => item.areas),
    );
  });
});

describe("generate with a learned file", () => {
  const NOW = new Date("2026-12-07T12:00:00.000Z");
  let repo: FixtureRepo;
  const warnings: string[] = [];
  const commit = (id: string, title: string, rest: object = {}) => ({
    id,
    source: "git",
    title,
    labels: [],
    paths: [],
    breaking: false,
    type: "feat",
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    ...rest,
  });
  const gitSource = defineSourcePlugin({
    id: "git",
    kind: "source",
    version: "0.0.0",
    settings: z.object({ paths: z.array(z.string()).default([]) }),
    async collect() {
      return [
        commit("commit:a1", "feat: streak levels", { paths: ["app/streaks/levels.ts"] }),
        commit("commit:b2", "feat: share a habit with a friend", { paths: ["app/share/link.ts"] }),
      ];
    },
  });
  const learned = {
    schemaVersion: 1,
    updatedAt: "2026-12-01T12:00:00.000Z",
    releases: [],
    areas: {
      streaks: {
        use: { ratio: 1.6, releases: 3 },
        posts: { ratio: 1.4, releases: 2 },
        verdict: "up",
      },
    },
    kinds: { new: { posts: { ratio: 1.3, releases: 2 }, verdict: "up" } },
  };

  beforeAll(async () => {
    repo = await buildFixtureRepo("squash-merge");
  });
  afterAll(async () => {
    await repo.cleanup();
  });

  // `on` undefined leaves the key out, so the schema default is what is tested.
  async function run(on: boolean | undefined, file: string | undefined) {
    warnings.length = 0;
    const path = join(repo.dir, "justshipped.learned-test.json");
    writeFileSync(
      path,
      JSON.stringify({
        app: { name: "Pebble", areas: { streaks: { paths: ["app/streaks/**"] } } },
        sources: [{ plugin: "git" }],
        outputs: {
          images: { enabled: false },
          ...(on === undefined ? {} : { learn_from_engagement: on }),
        },
      }),
    );
    const learnedFile = join(repo.dir, "justshipped.learned.json");
    if (file === undefined) rmSync(learnedFile, { force: true });
    else writeFileSync(learnedFile, file);
    const result = await generate({
      cwd: repo.dir,
      version: "1.1.0",
      configPath: path,
      sources: [gitSource],
      models: { plugins: [], defaults: {} },
      noAi: true,
      now: () => NOW,
      generatorVersion: "0.0.0",
      dryRun: false,
      fresh: true,
      fetch: () => Promise.reject(new Error("no network in tests")),
      env: () => undefined,
      warn: (message) => void warnings.push(message),
    });
    return { bundle: result.bundle, json: readFileSync(join(result.dir, "release.json"), "utf8") };
  }

  it("off by default: the file is not read and release.json is byte for byte the same", async () => {
    const without = await run(undefined, undefined);
    const withFile = await run(undefined, JSON.stringify(learned));
    expect(withFile.json).toBe(without.json);
    // Not even read: an invalid one brings no warning.
    const invalid = await run(undefined, "{ not json");
    expect(warnings).toEqual([]);
    expect(invalid.json).toBe(without.json);
    expect(without.json).not.toContain("earlier releases");
    // Set to false explicitly, the same.
    const explicit = await run(false, JSON.stringify(learned));
    expect(warnings).toEqual([]);
    expect(explicit.json).toBe(without.json);
  });

  it("on: moves the streaks item up exactly one step and says why in its reason", async () => {
    const off = await run(false, undefined);
    const on = await run(true, JSON.stringify(learned));
    expect(warnings).toEqual([]);
    const importance = (bundle: typeof on.bundle, title: string) =>
      bundle.items.find((item) => item.title === title)?.importance ?? 0;
    // The area and the kind both did well: still one step.
    expect(importance(on.bundle, "Streak levels")).toBe(
      importance(off.bundle, "Streak levels") + 1,
    );
    expect(on.bundle.items[0]?.title).toBe("Streak levels");
    const reason = on.bundle.changes.find((c) => c.id === "commit:a1")?.classification.reason;
    expect(reason).toMatch(
      / Ranked one step higher from earlier releases: the streaks area and new items did well\.$/,
    );
    // The share item is new too: the kind alone lifts it one step.
    expect(importance(on.bundle, "Share a habit with a friend")).toBe(
      importance(off.bundle, "Share a habit with a friend") + 1,
    );
  });

  it("on, with an invalid file: one warning, and ranking as with it off", async () => {
    const off = await run(false, undefined);
    const on = await run(true, JSON.stringify({ ...learned, note: "streaks did well" }));
    expect(warnings).toEqual([
      'The learned file "justshipped.learned.json" was not used: it is not a valid learned file. Run "justshipped engagement" to write it again.',
    ]);
    expect(on.bundle.items).toEqual(off.bundle.items);
    expect(on.bundle.changes).toEqual(off.bundle.changes);
  });
});

describe("generate with a change reverted in the same release", () => {
  const NOW = new Date("2026-05-04T12:00:00.000Z");
  const CONFETTI = "1111111111111111111111111111111111111111";
  let repo: FixtureRepo;
  const commit = (id: string, title: string, rest: object = {}) => ({
    id,
    source: "git",
    title,
    labels: [],
    paths: [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    ...rest,
  });
  const gitSource = defineSourcePlugin({
    id: "git",
    kind: "source",
    version: "0.0.0",
    settings: z.object({ paths: z.array(z.string()).default([]) }),
    async collect() {
      return [
        commit("commit:2222222222222222222222222222222222222222", 'Revert "feat: confetti"', {
          body: `This reverts commit ${CONFETTI}.`,
        }),
        commit(`commit:${CONFETTI}`, "feat: confetti", { type: "feat" }),
        commit("commit:c3", "wip"),
        commit("commit:d4", "feat: add streak levels (#12)", { type: "feat" }),
      ];
    },
  });

  beforeAll(async () => {
    repo = await buildFixtureRepo("squash-merge");
  });
  afterAll(async () => {
    await repo.cleanup();
  });

  function run(model: ReturnType<typeof fakeModel>) {
    return generate({
      cwd: repo.dir,
      version: "1.2.0",
      sources: [gitSource],
      models: {
        plugins: [{ ...model, id: "ai-sdk" }],
        defaults: { anthropic: { classify: "c", write: "w" } },
      },
      noAi: false,
      // The model here answers only some calls: the rest are written by rules.
      allowRulesFallback: true,
      now: () => NOW,
      generatorVersion: "0.0.0",
      dryRun: true,
      fresh: true,
      fetch: () => Promise.reject(new Error("no network in tests")),
      env: (name) => (name === "ANTHROPIC_API_KEY" ? "placeholder" : undefined),
      warn() {},
    });
  }

  it("never asks the model about the pair, and still asks about every other change", async () => {
    const model = fakeModel((req) => {
      if (!req.system.startsWith("You classify")) throw new Error("not asked");
      return {
        object: {
          classifications: [
            {
              id: "commit:c3",
              audience: "internal",
              kind: "other",
              importance: 1,
              reason: "Work in progress.",
            },
            {
              id: "commit:d4",
              audience: "public",
              kind: "new",
              importance: 3,
              reason: "A new feature.",
            },
          ],
        },
      };
    });
    const { bundle } = await run(model);
    const classify = model.calls.filter((call) => call.system.startsWith("You classify"));
    expect(classify).toHaveLength(1);
    expect(classify[0]?.prompt).toContain("commit:c3");
    expect(classify[0]?.prompt).toContain("feat: add streak levels (#12)");
    for (const call of model.calls) expect(call.prompt).not.toContain("confetti");

    const rule = (id: string) => bundle.changes.find((c) => c.id === id)?.classification;
    expect(rule(`commit:${CONFETTI}`)).toMatchObject({ rule: "reverted", excluded: true });
    expect(rule("commit:2222222222222222222222222222222222222222")).toMatchObject({
      rule: "reverted",
      excluded: true,
    });
    expect(rule("commit:c3")).toMatchObject({ decidedBy: "ai", audience: "internal" });
    expect(bundle.items.map((item) => item.title)).toEqual(["Add streak levels"]);
  });

  it("falls back to the rules-only decisions when the model fails", async () => {
    const model = fakeModel(() => {
      throw new Error("model unavailable");
    });
    const { bundle } = await run(model);
    const wip = bundle.changes.find((c) => c.id === "commit:c3");
    expect(wip).toMatchObject({ folded: true, classification: { rule: "no_ai", importance: 1 } });
    expect(bundle.items.map((item) => item.title)).toEqual(["Add streak levels"]);
    expect(bundle.genericLine).not.toBeNull();
  });

  it("tells which pull request came first from the commits they cover", async () => {
    const SQUASHED = "3333333333333333333333333333333333333333";
    const collects = (changes: CollectedChange[]) =>
      defineSourcePlugin({ ...gitSource, collect: async () => changes });
    const pr = commit("pr:github:12", "Add streak levels", { linked: [`commit:${SQUASHED}`] });
    const squashed = commit(`commit:${SQUASHED}`, "Add streak levels (#12)");
    const titles = async (changes: CollectedChange[]) => {
      const { bundle } = await generate({
        cwd: repo.dir,
        version: "1.2.0",
        sources: [collects(changes)],
        models: { plugins: [], defaults: {} },
        noAi: true,
        now: () => NOW,
        generatorVersion: "0.0.0",
        dryRun: true,
        fresh: true,
        fetch: () => Promise.reject(new Error("no network in tests")),
        env: () => undefined,
        warn() {},
      });
      return bundle.items.map((item) => item.title);
    };
    // No trailer: only the subject and the order of the commits pair the two.
    const revert = commit("commit:e5", 'Revert "Add streak levels"');
    expect(await titles([revert, squashed, pr])).toEqual([]);
    // Reverted first (a change from an earlier release), then landed again: both are listed.
    expect(await titles([squashed, revert, pr])).toEqual([
      "Removed: Add streak levels",
      "Add streak levels",
    ]);
  });
});
