// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { AppId, Config } from "../index.js";

const issues = (input: unknown) => {
  const result = Config.safeParse(input);
  return result.success
    ? []
    : result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
};

describe("apps", () => {
  it("takes a list of apps, each with an id and its own overrides", () => {
    const config = Config.parse({
      apps: [
        {
          id: "pebble-web",
          app: { name: "Pebble for the web", site: "https://pebble.example.com" },
          release: { tag_pattern: "pebble-web@*", paths: ["apps/web/**"] },
          outputs: { bundle_dir: "releases/web" },
          model: { max_estimated_cost: 0.5 },
        },
        { id: "web_2" },
      ],
    });
    expect(config.apps?.map((app) => app.id)).toEqual(["pebble-web", "web_2"]);
  });

  it("leaves apps out of a config that has none", () => {
    expect("apps" in Config.parse({})).toBe(false);
  });

  it("refuses an unknown key in an entry or in one of its blocks", () => {
    expect(issues({ apps: [{ id: "pebble-web", voice: { tone: "warm" } }] })).toEqual([
      'apps.0: Unrecognized key: "voice"',
    ]);
    expect(issues({ apps: [{ id: "pebble-web", outputs: { post: true } }] })).toEqual([
      'apps.0.outputs: Unrecognized key: "post"',
    ]);
    expect(issues({ apps: [{ id: "pebble-web", model: { provider: "openai" } }] })).toEqual([
      'apps.0.model: Unrecognized key: "provider"',
    ]);
    expect(issues({ apps: [{ id: "pebble-web", release: { tag: "x" } }] })).toEqual([
      'apps.0.release: Unrecognized key: "tag"',
    ]);
  });

  it("refuses a duplicate id and an empty list", () => {
    expect(issues({ apps: [{ id: "pebble-web" }, { id: "pebble-web" }] })).toEqual([
      "apps.1.id: duplicate app id",
    ]);
    expect(issues({ apps: [] })).toHaveLength(1);
  });

  it.each(["../x", "a/b", "a\\b", ".hidden", "Web", "a..b", "", "-web", "a b", "x".repeat(65)])(
    "refuses the id %j, which could not name one plain folder",
    (id) => {
      expect(AppId.safeParse(id).success).toBe(false);
      expect(issues({ apps: [{ id }] }).length).toBeGreaterThan(0);
    },
  );

  it.each(["pebble-web", "web_2", "a", "x".repeat(64)])("takes the id %j", (id) => {
    expect(AppId.safeParse(id).success).toBe(true);
  });
});
