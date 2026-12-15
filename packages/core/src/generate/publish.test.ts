// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Config,
  type Ctx,
  defineTargetPlugin,
  PartlyPublishedError,
  type ReleaseBundle,
} from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { writeBundle } from "../bundle";
import { ConfigError } from "../config";
import { TargetError } from "./errors";
import { PUBLISHED_JSON, publishReport, publishTargets } from "./publish";
import { githubReleaseDefaultsById } from "./ship";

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

  it("refuses two targets that share an id", async () => {
    await expect(
      publish([
        { plugin: "pebble-folder", place: "drafts" },
        { plugin: "pebble-folder", place: "site" },
      ]),
    ).rejects.toThrow(/already has the id "pebble-folder"/);
  });
});

describe("publishTargets with a target that is not valid", () => {
  const unplannable = defineTargetPlugin({
    id: "pebble-unplannable",
    kind: "target",
    version: "0.0.0",
    capabilities: { drafts: true, approval: false, media: "none", channels: [] },
    settings: z.object({}),
    plan: () => Promise.reject(new Error("the shelf is locked")),
    publish: () => Promise.reject(new Error("the shelf is locked")),
  });
  // One target with no `place`, between two that are fine.
  const targets = [
    { plugin: "pebble-folder", id: "first", place: "first-place" },
    { plugin: "pebble-folder", id: "broken" },
    { plugin: "pebble-folder", id: "last", place: "last-place" },
  ];
  const problem = "targets (broken): `place` is not set. Set `place` on the pebble-folder target";
  const thrown = (run: Promise<unknown>) =>
    run.then(
      () => {
        throw new Error("the run did not fail");
      },
      (error: unknown) => error,
    );

  it("plans each valid target, reports the invalid one in its place, and is a config error", async () => {
    const error = await thrown(publish(targets, { plan: true }));
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).problems).toEqual([problem]);
    const report = publishReport(error);
    expect(report?.outcomes).toEqual([
      {
        id: "first",
        plugin: "pebble-folder",
        plan: { summary: "Copy to first-place", actions: ["copy changelog.md"] },
      },
      { id: "broken", plugin: "pebble-folder", invalid: [problem] },
      {
        id: "last",
        plugin: "pebble-folder",
        plan: { summary: "Copy to last-place", actions: ["copy changelog.md"] },
      },
    ]);
    expect(report?.summary.complete).toBe(false);
    expect(sent).not.toContain("first-place");
  });

  it("reports an id nothing is configured for and a plugin that is not available the same way", async () => {
    const error = await thrown(
      publish([...targets.slice(0, 1), { plugin: "pebble-fax" }], {
        plan: true,
        ids: ["pebble-nowhere", "first", "pebble-fax"],
      }),
    );
    expect(error).toBeInstanceOf(ConfigError);
    expect(publishReport(error)?.outcomes).toMatchObject([
      { id: "pebble-nowhere", plugin: "pebble-nowhere", invalid: [expect.any(String)] },
      { id: "first", plan: { summary: "Copy to first-place" } },
      { id: "pebble-fax", plugin: "pebble-fax", invalid: [expect.any(String)] },
    ]);
  });

  it("goes on to the next target when one cannot be planned", async () => {
    const error = await thrown(
      publish([{ plugin: "pebble-unplannable" }, targets[2]], {
        plan: true,
        targets: [folder, unplannable],
      }),
    );
    expect(error).toBeInstanceOf(TargetError);
    expect((error as Error).message).toContain('Target "pebble-unplannable" failed');
    expect(publishReport(error)?.outcomes).toEqual([
      { id: "pebble-unplannable", plugin: "pebble-unplannable", failed: "the shelf is locked" },
      {
        id: "last",
        plugin: "pebble-folder",
        plan: { summary: "Copy to last-place", actions: ["copy changelog.md"] },
      },
    ]);

    // With an invalid target beside it, the config is what the error is about.
    const both = await thrown(
      publish([{ plugin: "pebble-unplannable" }, ...targets], {
        plan: true,
        targets: [folder, unplannable],
      }),
    );
    expect(both).toBeInstanceOf(ConfigError);
    expect(publishReport(both)?.outcomes.map((outcome) => Object.keys(outcome)[2])).toEqual([
      "failed",
      "plan",
      "invalid",
      "plan",
    ]);
  });

  it("sends nothing in a publish, by default and with skip_invalid off", async () => {
    const before = [...sent];
    for (const rest of [{}, { skipInvalid: false }]) {
      const error = await thrown(publish(targets, rest));
      expect(error).toBeInstanceOf(ConfigError);
      // It stopped before the targets ran: there is no report of a run.
      expect(publishReport(error)).toBeUndefined();
    }
    expect(sent).toEqual(before);
  });

  it("with skipInvalid, sends the valid targets, records only those, and is still a config error", async () => {
    const error = await thrown(publish(targets, { skipInvalid: true }));
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).problems).toEqual([problem]);
    expect(sent.slice(-2)).toEqual(["first-place", "last-place"]);
    const report = publishReport(error);
    expect(report?.outcomes).toMatchObject([
      { id: "first", ids: { place: "first-place" } },
      { id: "broken", plugin: "pebble-folder", invalid: [problem] },
      { id: "last", ids: { place: "last-place" } },
    ]);
    expect(report?.summary.complete).toBe(false);
    const recorded = Object.keys((await readPublished()).targets);
    expect(recorded).toEqual(expect.arrayContaining(["first", "last"]));
    expect(recorded).not.toContain("broken");
  });

  it("takes publish.skip_invalid from the config when the caller does not say", async () => {
    const config = Config.parse({
      app: { name: "Pebble" },
      targets: [targets[1], { ...targets[2], place: "from-config" }],
      publish: { skip_invalid: true },
    });
    const error = await thrown(publish([], { config }));
    expect(error).toBeInstanceOf(ConfigError);
    expect(sent.at(-1)).toBe("from-config");
    // The caller's own word wins.
    const before = sent.length;
    await thrown(publish([], { config, skipInvalid: false }));
    expect(sent).toHaveLength(before);
  });

  it("with skipInvalid and nothing wrong, runs as it always did", async () => {
    const outcomes = await publish([targets[0]], { skipInvalid: true });
    expect(outcomes).toMatchObject([{ id: "first", ids: { place: "first-place" } }]);
  });
});

describe("publishTargets with the GitHub Release defaults", () => {
  it("gives them to an unnamed GitHub Release entry beside a named one", async () => {
    const seen: unknown[] = [];
    const release = defineTargetPlugin({
      id: "github-release",
      kind: "target",
      version: "0.0.0",
      capabilities: { drafts: false, approval: false, media: "none", channels: [] },
      settings: z.object({
        repo: z.string(),
        api_url: z.string().default("https://api.github.com"),
      }),
      async plan(_ctx, _bundle, settings) {
        seen.push(settings);
        return { summary: "Release", actions: [] };
      },
      async publish() {
        return { links: [], ids: {} };
      },
    });
    const config = Config.parse({
      app: { name: "Pebble" },
      targets: [{ plugin: "github-release", id: "gh-main" }, { plugin: "github-release" }],
    });
    await publish([], {
      config,
      targets: [release],
      plan: true,
      defaults: githubReleaseDefaultsById(
        config,
        "example/pebble",
        "https://git.pebble.example.com/api/v3",
      ),
    });
    const shared = { repo: "example/pebble", api_url: "https://git.pebble.example.com/api/v3" };
    expect(seen).toEqual([expect.objectContaining(shared), expect.objectContaining(shared)]);
  });
});

describe("publishTargets and the ids of an earlier run", () => {
  const seen: unknown[] = [];
  const drafts = defineTargetPlugin({
    id: "pebble-drafts",
    kind: "target",
    version: "0.0.0",
    capabilities: { drafts: true, approval: false, media: "none", channels: [] },
    settings: z.object({ existing: z.record(z.string(), z.string().regex(/^d\d+$/)).default({}) }),
    async plan(_ctx, _bundle, settings) {
      return { summary: "Drafts", actions: Object.values(settings.existing) };
    },
    async publish(_ctx, _bundle, settings) {
      seen.push(settings.existing);
      return { links: [], ids: { x: settings.existing.x ?? "d1", bluesky: "d2" } };
    },
  });
  const strict = defineTargetPlugin({
    id: "pebble-strict",
    kind: "target",
    version: "0.0.0",
    capabilities: { drafts: false, approval: false, media: "none", channels: [] },
    settings: z.strictObject({}),
    async plan() {
      return { summary: "Strict", actions: [] };
    },
    async publish() {
      return { links: [], ids: { path: "/srv/pebble" } };
    },
  });
  const run = (targets: unknown[], rest: Partial<Parameters<typeof publishTargets>[0]> = {}) =>
    publish(targets, { targets: [drafts, strict], ...rest });

  it("hands a target the ids it recorded, with the config's own winning", async () => {
    await run([{ plugin: "pebble-drafts" }]);
    await run([{ plugin: "pebble-drafts" }]);
    await run([{ plugin: "pebble-drafts", existing: { x: "d9" } }]);
    expect(seen).toEqual([{}, { x: "d1", bluesky: "d2" }, { x: "d9", bluesky: "d2" }]);
    const plan = await run([{ plugin: "pebble-drafts" }], { plan: true });
    expect(plan[0]?.plan?.actions).toEqual(["d9", "d2"]);
  });

  it("runs a target that takes no such setting, or not those ids, as the config has it", async () => {
    await run([{ plugin: "pebble-strict" }]);
    await expect(run([{ plugin: "pebble-strict" }])).resolves.toHaveLength(1);
    await run([{ plugin: "pebble-drafts" }]);
    seen.length = 0;
    const file = join(dir, PUBLISHED_JSON);
    const published = JSON.parse(await readFile(file, "utf8"));
    published.targets["pebble-drafts"].ids = { x: "../../etc", bluesky: 7 };
    await writeFile(file, JSON.stringify(published));
    await run([{ plugin: "pebble-drafts" }]);
    expect(seen).toEqual([{}]);
  });

  it("keeps a link or id shaped like a secret out of published.json and the outcome", async () => {
    const token = `ghp_${"a1B2".repeat(6)}`;
    const warnings: string[] = [];
    const outcomes = await publish([{ plugin: "pebble-folder", id: "signed", place: token }], {
      ctx: { ...ctx, logger: { ...ctx.logger, warn: (message) => warnings.push(message) } },
    });
    expect(outcomes).toEqual([{ id: "signed", plugin: "pebble-folder", links: [], ids: {} }]);
    // Said, by count, so a duplicate draft on the next run has a reason; never the value.
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/Target "signed" returned 2 link\(s\) or id\(s\)/);
    expect(warnings.join("\n")).not.toContain(token);
    const file = await readFile(join(dir, PUBLISHED_JSON), "utf8");
    expect(file).not.toContain(token);
    expect(JSON.parse(file).targets.signed).toEqual({
      publishedAt: "2026-05-04T12:00:00.000Z",
      links: [],
      ids: {},
    });
  });

  it("reads a published.json written before schemaVersion, keeping its ids", async () => {
    const file = join(dir, PUBLISHED_JSON);
    await writeFile(
      file,
      JSON.stringify({
        "pebble-drafts": { at: "2026-03-03T08:00:00.000Z", links: [], ids: { x: "d7" } },
        studio: { at: "2026-03-03T08:00:00.000Z", links: [], ids: { bluesky: "d8" } },
      }),
    );
    seen.length = 0;
    await run([{ plugin: "pebble-drafts" }]);
    expect(seen).toEqual([{ x: "d7" }]);
    const after = JSON.parse(await readFile(file, "utf8"));
    expect(after.schemaVersion).toBe(1);
    expect(after.targets.studio).toEqual({
      publishedAt: "2026-03-03T08:00:00.000Z",
      links: [],
      ids: { bluesky: "d8" },
    });
  });

  it("refuses to write over a published.json it cannot parse", async () => {
    const file = join(dir, PUBLISHED_JSON);
    const broken = '<<<<<<< HEAD\n{"schemaVersion": 1, "targets": {}}\n=======\n';
    await writeFile(file, broken);
    await expect(run([{ plugin: "pebble-drafts" }])).rejects.toThrow(TargetError);
    await expect(run([{ plugin: "pebble-drafts" }], { plan: true })).rejects.toThrow(
      /published\.json .* is not valid/,
    );
    expect(await readFile(file, "utf8")).toBe(broken);
    await rm(file);
  });
});

describe("publishTargets and a target that made something before it failed", () => {
  const partly = defineTargetPlugin({
    id: "pebble-partly",
    kind: "target",
    version: "0.0.0",
    capabilities: { drafts: true, approval: false, media: "none", channels: [] },
    settings: z.object({
      fail: z.enum(["no", "partly", "plain"]).default("no"),
      existing: z.record(z.string(), z.string()).default({}),
    }),
    async plan() {
      return { summary: "Partly", actions: [] };
    },
    async publish(_ctx, _bundle, settings) {
      if (settings.fail === "plain") throw new Error("plain failure");
      if (settings.fail === "partly") {
        throw new PartlyPublishedError(
          "made c2, then failed",
          {
            links: [{ label: "Draft", url: "https://pebble.example.com/c2" }],
            ids: { campaign: "c2" },
          },
          { cause: new Error("content refused") },
        );
      }
      return {
        links: [{ label: "Other", url: "https://pebble.example.com/o1" }],
        ids: { campaign: settings.existing.campaign ?? "c1", other: "o1" },
      };
    },
  });
  const run = (
    settings: Record<string, unknown>,
    rest: Partial<Parameters<typeof publishTargets>[0]> = {},
  ) => publish([{ plugin: "pebble-partly", ...settings }], { targets: [partly], ...rest });

  it("records what it made, added to its earlier ids, and still reports the failure", async () => {
    await run({});
    expect((await readPublished()).targets["pebble-partly"].ids).toEqual({
      campaign: "c1",
      other: "o1",
    });
    const failure = await run({ fail: "partly" }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(TargetError);
    expect((failure as Error).message).toBe('Target "pebble-partly" failed: made c2, then failed');
    const entry = (await readPublished()).targets["pebble-partly"];
    expect(entry.ids).toEqual({ campaign: "c2", other: "o1" });
    // The link of what the failed run did not reach stays beside its id.
    expect(entry.links).toEqual([
      { label: "Other", url: "https://pebble.example.com/o1" },
      { label: "Draft", url: "https://pebble.example.com/c2" },
    ]);
  });

  it("does not keep an earlier link shaped like a credential", async () => {
    await run({});
    const file = join(dir, PUBLISHED_JSON);
    const stored = JSON.parse(await readFile(file, "utf8"));
    // Built at run time so no scanner reads a token in this file.
    const token = ["ghp", "a".repeat(36)].join("_");
    stored.targets["pebble-partly"].links.push({
      label: "Signed",
      url: `https://pebble.example.com/?token=${token}`,
    });
    await writeFile(file, JSON.stringify(stored));
    await run({ fail: "partly" }).catch(() => {});
    expect(await readFile(file, "utf8")).not.toContain(token);
    expect((await readPublished()).targets["pebble-partly"].links).toEqual([
      { label: "Other", url: "https://pebble.example.com/o1" },
      { label: "Draft", url: "https://pebble.example.com/c2" },
    ]);
  });

  it("records nothing for a plain failure, or for a plan", async () => {
    const before = await readFile(join(dir, PUBLISHED_JSON), "utf8");
    await expect(run({ fail: "plain" })).rejects.toThrow(TargetError);
    await run({ fail: "partly" }, { plan: true });
    expect(await readFile(join(dir, PUBLISHED_JSON), "utf8")).toBe(before);
  });
});

describe("publishTargets and the drafts to the people who asked", () => {
  let dir: string;
  const asked: { to: string; key: string; existing: Record<string, string> }[] = [];
  const mailer = () =>
    defineTargetPlugin({
      id: "pebble-mail",
      kind: "target",
      version: "0.0.0",
      capabilities: { drafts: true, approval: false, media: "none", channels: [] },
      settings: z.object({
        requesters: z.boolean().default(false),
        existing: z.record(z.string(), z.string()).default({}),
      }),
      async plan() {
        return { summary: "Save a draft", actions: ["save the newsletter"] };
      },
      async publish() {
        return { links: [], ids: { campaign: "c-1" } };
      },
      async requesterDrafts(_ctx, request) {
        for (const draft of request.drafts) {
          asked.push({ to: draft.to, key: draft.key, existing: { ...request.existing } });
        }
        return {
          links: [],
          ids: Object.fromEntries(request.drafts.map((draft) => [draft.key, `d-${draft.key}`])),
        };
      },
    });
  const note = (key: string, requester: Record<string, string>) => ({
    key,
    requester,
    source: "jira",
    ticket: "ticket:jira:SUP-7",
    subject: "Export is here",
    text: "Hi,\n\nYou asked for this.\n",
    generatedHash: "0".repeat(64),
  });

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "justshipped-publish-requesters-"));
    await writeBundle(dir, bundle, { "changelog.md": "## New\n" });
    const { mkdir } = await import("node:fs/promises");
    await mkdir(join(dir, "internal", "requesters"), { recursive: true });
    await writeFile(
      join(dir, "internal", "requesters", "export.json"),
      JSON.stringify({
        schemaVersion: 1,
        version: "1.2.0",
        item: { id: "export", title: "Export" },
        notes: [
          note("withemail01", { name: "Dana Reyes", email: "dana@pebble-customer.example.com" }),
          note("noemail0001", { name: "Acme Gyms" }),
          note("handleonly1", { handle: "streak-keeper" }),
        ],
        comments: [],
      }),
    );
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const publish = (target: ReturnType<typeof mailer>, settings: object, plan = false) =>
    publishTargets({
      dir,
      config: Config.parse({ targets: [{ plugin: "pebble-mail", ...settings }] }),
      configFile: "justshipped.config.yaml",
      targets: [target],
      plan,
      ctx,
      now: () => new Date("2026-05-04T12:00:00.000Z"),
    });

  it("asks a first-party target for drafts to the people with an email only, and records them", async () => {
    asked.length = 0;
    const target = mailer();
    const [outcome] = await publish(target, { requesters: true });
    expect(asked).toEqual([
      { to: "dana@pebble-customer.example.com", key: "withemail01", existing: {} },
    ]);
    expect(outcome?.ids).toEqual({ campaign: "c-1", "requester:withemail01": "d-withemail01" });
    const recorded = await readFile(join(dir, PUBLISHED_JSON), "utf8");
    expect(recorded).not.toContain("dana@");
    expect(recorded).not.toContain("Dana");

    // A re-run hands back the draft it made, by note key.
    asked.length = 0;
    await publish(target, { requesters: true });
    expect(asked[0]?.existing).toEqual({ withemail01: "d-withemail01" });
  });

  it("asks nothing with the setting off, for a plan, or of a target that is not first-party", async () => {
    asked.length = 0;
    const target = mailer();
    await publish(target, { requesters: false });
    expect(asked).toEqual([]);

    const [planned] = await publish(target, { requesters: true }, true);
    expect(asked).toEqual([]);
    expect(planned?.plan?.actions).toContain("save 1 draft email to people who asked for a change");

    // A plugin loaded from elsewhere (not one of the first-party objects) never sees a requester.
    const [outcome] = await publishTargets({
      dir,
      config: Config.parse({ targets: [{ plugin: "pebble-mail", requesters: true }] }),
      configFile: "justshipped.config.yaml",
      targets: [],
      plan: false,
      ctx,
      now: () => new Date("2026-05-04T12:00:00.000Z"),
      loadPlugin: async () => mailer(),
    });
    expect(outcome?.ids).toEqual({ campaign: "c-1" });
    expect(asked).toEqual([]);
  });
  it("keeps the recorded draft ids through a run that makes no drafts, so none is made twice", async () => {
    const { rename, symlink, unlink } = await import("node:fs/promises");
    const notes = join(dir, "internal", "requesters");
    const aside = `${notes}-aside`;
    await rm(join(dir, PUBLISHED_JSON), { force: true });
    const target = mailer();
    const ids = async () =>
      JSON.parse(await readFile(join(dir, PUBLISHED_JSON), "utf8")).targets["pebble-mail"].ids;

    asked.length = 0;
    await publish(target, { requesters: true });
    expect(asked.map((draft) => draft.existing)).toEqual([{}]);
    expect(await ids()).toEqual({ campaign: "c-1", "requester:withemail01": "d-withemail01" });

    // The notes cannot be read: only the newsletter is made, and the draft's id stays recorded.
    await rename(notes, aside);
    await symlink(aside, notes);
    try {
      asked.length = 0;
      await publish(target, { requesters: true });
      expect(asked).toEqual([]);
      expect(await ids()).toEqual({ campaign: "c-1", "requester:withemail01": "d-withemail01" });
    } finally {
      await unlink(notes);
      await rename(aside, notes);
    }
    // And with the setting off for a run.
    await publish(target, { requesters: false });
    expect(await ids()).toEqual({ campaign: "c-1", "requester:withemail01": "d-withemail01" });

    // The next run hands the draft back, so the target updates it instead of making another.
    asked.length = 0;
    await publish(target, { requesters: true });
    expect(asked).toEqual([
      {
        to: "dana@pebble-customer.example.com",
        key: "withemail01",
        existing: { withemail01: "d-withemail01" },
      },
    ]);
  });

  it("skips only the drafts, with a warning, when the notes cannot be read", async () => {
    const { mkdir, symlink } = await import("node:fs/promises");
    const linked = await mkdtemp(join(tmpdir(), "justshipped-publish-linked-"));
    const elsewhere = await mkdtemp(join(tmpdir(), "justshipped-publish-elsewhere-"));
    try {
      await writeBundle(linked, bundle, { "changelog.md": "## New\n" });
      await mkdir(join(linked, "internal"), { recursive: true });
      await symlink(elsewhere, join(linked, "internal", "requesters"));
      asked.length = 0;
      const warnings: string[] = [];
      const [outcome] = await publishTargets({
        dir: linked,
        config: Config.parse({ targets: [{ plugin: "pebble-mail", requesters: true }] }),
        configFile: "justshipped.config.yaml",
        targets: [mailer()],
        plan: false,
        ctx: { ...ctx, logger: { ...ctx.logger, warn: (message) => warnings.push(message) } },
        now: () => new Date("2026-05-04T12:00:00.000Z"),
      });
      expect(outcome?.ids).toEqual({ campaign: "c-1" });
      expect(asked).toEqual([]);
      expect(warnings.join("\n")).toMatch(/no drafts to the people who asked.*symlink/);
    } finally {
      await rm(linked, { recursive: true, force: true });
      await rm(elsewhere, { recursive: true, force: true });
    }
  });
});
