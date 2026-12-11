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
