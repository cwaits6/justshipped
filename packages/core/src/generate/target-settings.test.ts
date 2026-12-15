// SPDX-License-Identifier: Apache-2.0
import { Config, defineTargetPlugin } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ConfigError } from "../config";
import { checkTargets } from "./target-settings";

const capabilities = {
  drafts: true,
  approval: false,
  media: "none" as const,
  channels: [] as string[],
};
const never = () => Promise.reject(new Error("a check never runs a target"));
const release = defineTargetPlugin({
  id: "github-release",
  kind: "target",
  version: "0.0.0",
  capabilities,
  settings: z.object({
    repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
    draft: z.boolean().optional(),
  }),
  plan: never,
  publish: never,
});
const folder = defineTargetPlugin({
  id: "pebble-folder",
  kind: "target",
  version: "0.0.0",
  capabilities,
  settings: z.object({
    place: z.string(),
    existing: z.object({ place: z.string() }).optional(),
  }),
  plan: never,
  publish: never,
});

function check(targets: unknown[], rest: Partial<Parameters<typeof checkTargets>[0]> = {}) {
  return checkTargets({
    config: Config.parse({ app: { name: "Pebble" }, targets }),
    configFile: "justshipped.config.yaml",
    targets: [release, folder],
    ...rest,
  });
}

describe("checkTargets", () => {
  it("answers the parsed settings of a target that is ready", async () => {
    const checks = await check([{ plugin: "pebble-folder", place: "drafts" }]);
    expect(checks).toEqual([
      {
        id: "pebble-folder",
        index: 0,
        plugin: folder,
        settings: { place: "drafts" },
        problems: [],
      },
    ]);
  });

  it("says in plain words that no repository was found, naming the target and the setting", async () => {
    const [found] = await check([{ id: "gh", plugin: "github-release" }]);
    expect(found?.problems).toEqual([
      "targets (gh): no repository found: GITHUB_REPOSITORY is not set and no `origin` remote names one. Set `repo: owner/name` on the github-release target",
    ]);
    expect(found?.settings).toBeUndefined();
  });

  it("fills a missing setting from the defaults, and lets the entry and the overrides win", async () => {
    const targets = [{ id: "gh", plugin: "github-release" }];
    const defaults = { gh: { repo: "example/pebble" } };
    expect((await check(targets, { defaults }))[0]).toMatchObject({
      settings: { repo: "example/pebble" },
      problems: [],
    });
    const own = [{ id: "gh", plugin: "github-release", repo: "example/pebble-site" }];
    expect((await check(own, { defaults }))[0]?.settings).toEqual({ repo: "example/pebble-site" });
    const overrides = { gh: { draft: true } };
    expect((await check(own, { defaults, overrides }))[0]?.settings).toEqual({
      repo: "example/pebble-site",
      draft: true,
    });
  });

  it("names any other missing setting and its target", async () => {
    const [found] = await check([{ plugin: "pebble-folder", id: "site" }]);
    expect(found?.problems).toEqual([
      "targets (site): `place` is not set. Set `place` on the pebble-folder target",
    ]);
  });

  describe("a `settings:` key nested in a target entry", () => {
    const optional = defineTargetPlugin({
      id: "pebble-notes",
      kind: "target",
      version: "0.0.0",
      capabilities,
      settings: z.object({ place: z.string().optional(), draft: z.boolean().optional() }),
      plan: never,
      publish: never,
    });
    const keeps = defineTargetPlugin({
      ...optional,
      id: "pebble-keeps",
      settings: z.looseObject({ place: z.string().optional() }),
    });
    const own = defineTargetPlugin({
      ...optional,
      id: "pebble-own",
      settings: z.object({ settings: z.object({ place: z.string() }) }),
    });
    const transformed = defineTargetPlugin({
      ...optional,
      id: "pebble-transformed",
      settings: z.object({ place: z.string() }).transform((value) => value),
    });
    const targets = [release, folder, optional, keeps, own, transformed];

    it("names the key to move, in place of saying it is not set", async () => {
      const [found] = await check([
        { plugin: "pebble-folder", id: "out", settings: { place: "drafts" } },
      ]);
      expect(found?.problems).toEqual([
        "targets (out): put `place` directly in the target entry, not under `settings:`. A target's settings are written flat, beside `plugin`",
      ]);
      expect(found?.settings).toBeUndefined();
    });

    it("reads the keys of a schema behind a transform", async () => {
      const [found] = await check(
        [{ plugin: "pebble-transformed", settings: { place: "drafts" } }],
        { targets },
      );
      expect(found?.problems).toEqual([
        expect.stringContaining("put `place` directly in the target entry"),
      ]);
    });

    it("still lists the target's other problems", async () => {
      const [found] = await check([
        { plugin: "github-release", id: "gh", draft: "yes", settings: { draft: true } },
      ]);
      expect(found?.problems).toHaveLength(3);
      expect(found?.problems[0]).toMatch(
        /^targets \(gh\): put `draft` directly in the target entry/,
      );
      // `repo` is not in the nested block, so it is still missing.
      expect(found?.problems[1]).toMatch(/^targets \(gh\): no repository found/);
      expect(found?.problems[2]).toMatch(/^targets \(gh\)\.draft: /);
    });

    it("flags a nested block that would be ignored without a word", async () => {
      const [found] = await check(
        [{ plugin: "pebble-notes", settings: { place: "drafts", draft: true } }],
        { targets },
      );
      expect(found?.problems).toEqual([
        expect.stringMatching(/^targets \(pebble-notes\): put `place`, `draft` directly in/),
      ]);
    });

    it("never repeats a nested key the plugin does not know", async () => {
      const [found] = await check(
        [{ plugin: "pebble-folder", settings: { "pasted-token-abc123": "x", plcae: "drafts" } }],
        { targets },
      );
      expect(found?.problems).toEqual([
        "targets (pebble-folder): put its keys directly in the target entry, not under `settings:`. A target's settings are written flat, beside `plugin`",
        "targets (pebble-folder): `place` is not set. Set `place` on the pebble-folder target",
      ]);
    });

    it("leaves the key alone when another setting is what is wrong", async () => {
      const wrapped = defineTargetPlugin({
        ...optional,
        id: "pebble-wrapped",
        // An optional wrapper hides the keys one level down; the plugin's functions are never
        // called here, so the settings type they take is not what is under test.
        settings: z
          .object({ settings: z.object({ place: z.string() }), draft: z.boolean() })
          .optional() as unknown as typeof optional.settings,
      });
      const found = await check(
        [
          { plugin: "pebble-keeps", place: 7, settings: { place: "drafts" } },
          { plugin: "pebble-wrapped", draft: "yes", settings: { place: "drafts" } },
        ],
        { targets: [...targets, wrapped] },
      );
      for (const one of found) {
        expect(one.problems).toHaveLength(1);
        expect(one.problems[0]).not.toContain("directly in the target entry");
      }
    });

    it("leaves alone a plugin that has a `settings` key or keeps the key as it is", async () => {
      const checks = await check(
        [
          { plugin: "pebble-own", settings: { place: "drafts" } },
          { plugin: "pebble-keeps", settings: { place: "drafts" } },
          // Not a block of settings.
          { plugin: "pebble-notes", settings: "drafts" },
        ],
        { targets },
      );
      expect(checks.map((found) => found.problems)).toEqual([[], [], []]);
      expect(checks[1]?.settings).toEqual({ settings: { place: "drafts" } });
    });

    it("leaves a flat entry as it was", async () => {
      const [found] = await check([{ plugin: "pebble-folder", place: "drafts" }]);
      expect(found).toMatchObject({ settings: { place: "drafts" }, problems: [] });
    });
  });

  it("keeps the setting path for a value that is there but wrong", async () => {
    const [found] = await check([{ id: "gh", plugin: "github-release", repo: "not a repo" }]);
    expect(found?.problems).toHaveLength(1);
    expect(found?.problems[0]).toMatch(/^targets \(gh\)\.repo: /);
  });

  it("reports a second target with the same id, whatever ids are asked for", async () => {
    const targets = [
      { plugin: "pebble-folder", place: "drafts" },
      { plugin: "pebble-folder", place: "site" },
    ];
    for (const ids of [undefined, [], ["pebble-folder"]]) {
      const checks = await check(targets, { ids });
      expect(checks.flatMap((found) => found.problems)).toEqual([
        'targets[1]: another target already has the id "pebble-folder"; give this one its own id',
      ]);
      expect(checks.find((found) => found.problems.length > 0)?.index).toBe(1);
    }
  });

  it("checks only the ids asked for, and none for an empty list", async () => {
    const targets = [{ id: "gh", plugin: "github-release" }, { plugin: "pebble-folder" }];
    expect((await check(targets, { ids: ["gh"] })).map((found) => found.id)).toEqual(["gh"]);
    expect(await check(targets, { ids: [] })).toEqual([]);
    expect((await check(targets, { ids: ["pebble"] }))[0]?.problems).toEqual([
      'targets: no target with the id "pebble" is configured',
    ]);
  });

  it("reports a plugin that is not available and an exec entry with no command", async () => {
    const checks = await check([{ plugin: "pebble-poster" }, { plugin: "exec", id: "script" }]);
    expect(checks[0]?.problems).toEqual([
      'targets (pebble-poster).plugin: no target plugin named "pebble-poster" is available',
    ]);
    expect(checks[1]?.problems[0]).toMatch(/^targets \(script\)\.command: /);
  });

  it("offers recorded ids as `existing`, and runs without them when the target takes none", async () => {
    const existing = { "pebble-folder": { place: "drafts" }, gh: { release: "41" } };
    const checks = await check(
      [
        { plugin: "pebble-folder", place: "drafts" },
        { id: "gh", plugin: "github-release", repo: "example/pebble" },
      ],
      { existing },
    );
    expect(checks[0]?.settings).toEqual({ place: "drafts", existing: { place: "drafts" } });
    expect(checks[1]?.settings).toEqual({ repo: "example/pebble" });
  });

  it("takes what the caller adds for a target, and its config errors as that target's problems", async () => {
    const targets = [{ plugin: "pebble-folder" }, { id: "gh", plugin: "github-release" }];
    const checks = await check(targets, {
      async adjust(id) {
        if (id === "gh")
          throw new ConfigError("justshipped.config.yaml", ["outputs.docs.target: no"]);
        return { defaults: { place: "docs" } };
      },
    });
    expect(checks[0]?.settings).toEqual({ place: "docs" });
    expect(checks[1]).toMatchObject({ plugin: release, problems: ["outputs.docs.target: no"] });
    const nothing = await check(targets, {
      ids: ["pebble-folder"],
      adjust: async () => ({ nothing: "No docs." }),
    });
    expect(nothing).toEqual([
      { id: "pebble-folder", index: 0, plugin: folder, nothing: "No docs.", problems: [] },
    ]);
  });
});
