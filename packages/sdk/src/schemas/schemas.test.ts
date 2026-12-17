// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { reportedModelId } from "./common";
import { Config } from "./config";
import { ExecRequest, ExecResponse } from "./exec";
import { Classification, ReleaseBundle } from "./release";
import { WebhookPayload } from "./webhook";
import { WhatsNew } from "./whats-new";

describe("Config", () => {
  it("accepts an empty config and fills defaults (zero-config)", () => {
    const config = Config.parse({});
    expect(config.app.audiences).toEqual(["public", "internal"]);
    expect(config.sources).toEqual([{ plugin: "git" }]);
    expect(config.rules.labels.embargo).toBe("release:embargo");
    expect(config.rules.security.line).toBe("Security improvements.");
    expect(config.outputs.languages).toEqual(["en"]);
    expect(config.outputs.credits).toEqual({
      release_body: true,
      changelog: false,
      social: false,
      maintainers_only: "skip",
    });
    expect(config.release.untagged.marker_ref).toBe("justshipped/{app}/last");
    expect(config.model.send_diffs).toBe(false);
    expect(config.model.dry_run).toBe("estimate");
    expect(config.model.max_estimated_cost).toBe(undefined);
    expect(config.outputs.site.support).toBe(false);
  });

  it("pulls up to 8 visible-text entries per change by default, and takes each setting", () => {
    expect(Config.parse({}).model.visible_text).toEqual({ enabled: true, per_change: 8 });
    for (const enabled of [true, false]) {
      expect(
        Config.parse({ model: { visible_text: { enabled } } }).model.visible_text.enabled,
      ).toBe(enabled);
    }
    for (const per_change of [1, 3, 50]) {
      expect(
        Config.parse({ model: { visible_text: { per_change } } }).model.visible_text.per_change,
      ).toBe(per_change);
    }
    for (const per_change of [0, 51, 2.5, "8"]) {
      const result = Config.safeParse({ model: { visible_text: { per_change } } });
      expect(result.success, JSON.stringify(per_change)).toBe(false);
    }
  });

  it("turns the site's search on with every filter by default, and takes each setting", () => {
    expect(Config.parse({}).outputs.site.search).toEqual({
      enabled: true,
      filters: ["area", "version", "month"],
    });
    expect(
      Config.parse({ outputs: { site: { search: { enabled: false } } } }).outputs.site.search
        .enabled,
    ).toBe(false);
    for (const filters of [[], ["area"], ["version"], ["month"], ["month", "area"]]) {
      expect(
        Config.parse({ outputs: { site: { search: { filters } } } }).outputs.site.search.filters,
      ).toEqual(filters);
    }
    for (const filters of [["label"], ["area", "area"], "area"]) {
      const result = Config.safeParse({ outputs: { site: { search: { filters } } } });
      expect(result.success, JSON.stringify(filters)).toBe(false);
      expect(result.error?.issues[0]?.path.slice(0, 4)).toEqual([
        "outputs",
        "site",
        "search",
        "filters",
      ]);
    }
  });

  it("keeps an edited file as it is by default, and takes append as the other choice", () => {
    expect(Config.parse({}).review.edited_files).toBe("keep");
    expect(Config.parse({ review: { edited_files: "keep" } }).review.edited_files).toBe("keep");
    expect(Config.parse({ review: { edited_files: "append" } }).review.edited_files).toBe("append");
    const result = Config.safeParse({ review: { edited_files: "merge" } });
    expect(result.error?.issues[0]?.path).toEqual(["review", "edited_files"]);
  });

  it("rewrites the pieces after an item is renamed by default, and takes mark as the other choice", () => {
    expect(Config.parse({}).review.item_renames).toBe("rewrite");
    expect(Config.parse({ review: { item_renames: "rewrite" } }).review.item_renames).toBe(
      "rewrite",
    );
    expect(Config.parse({ review: { item_renames: "mark" } }).review.item_renames).toBe("mark");
    const result = Config.safeParse({ review: { item_renames: "ask" } });
    expect(result.error?.issues[0]?.path).toEqual(["review", "item_renames"]);
  });

  it("takes what the app is apart from who reads the notes, up to 600 characters", () => {
    expect(Config.parse({}).app.description).toBeUndefined();
    const app = { audience: "People who track habits.", description: "A small habit tracker." };
    expect(Config.parse({ app }).app).toMatchObject(app);
    // An older config, with the description in the audience, still parses as it is.
    expect(Config.parse({ app: { audience: app.description } }).app.audience).toBe(app.description);
    const long = Config.safeParse({ app: { description: "a".repeat(601) } });
    expect(long.error?.issues[0]?.path).toEqual(["app", "description"]);
  });

  it("stops a publish on an invalid target unless publish.skip_invalid is on", () => {
    expect(Config.parse({}).publish.skip_invalid).toBe(false);
    expect(Config.parse({ publish: { skip_invalid: true } }).publish.skip_invalid).toBe(true);
    expect(Config.safeParse({ publish: { skip_invalid: "yes" } }).success).toBe(false);
  });

  it("shows the left-out and unsure lists by default, each with its own settings", () => {
    const { left_out, unsure } = Config.parse({}).review;
    expect(left_out).toEqual({ comment: true, max_rows: 10 });
    expect(unsure).toEqual({
      comment: true,
      max_rows: 10,
      check: true,
      model: true,
      at_threshold: true,
    });
    const off = Config.parse({
      review: {
        left_out: { comment: false, max_rows: 1 },
        unsure: { comment: false, max_rows: 50, check: false, model: false, at_threshold: false },
      },
    }).review;
    expect(off.left_out).toEqual({ comment: false, max_rows: 1 });
    expect(off.unsure).toEqual({
      comment: false,
      max_rows: 50,
      check: false,
      model: false,
      at_threshold: false,
    });
    for (const max_rows of [0, 51, 2.5]) {
      for (const list of ["left_out", "unsure"]) {
        const result = Config.safeParse({ review: { [list]: { max_rows } } });
        expect(result.error?.issues[0]?.path).toEqual(["review", list, "max_rows"]);
      }
    }
  });

  it("names the studio command in the preview comment by default, as the team runs the CLI", () => {
    expect(Config.parse({}).review.studio_command).toEqual({
      comment: true,
      run: "npx justshipped",
    });
    for (const run of ["bunx justshipped", "justshipped", "pnpm exec justshipped", "./bin/js"]) {
      expect(
        Config.parse({ review: { studio_command: { comment: false, run } } }).review.studio_command,
      ).toEqual({ comment: false, run });
    }
    // It is printed in a code span for a person to copy: no Markdown and no shell syntax.
    for (const run of [
      "npx justshipped`",
      "npx justshipped; curl pebble.example.com",
      "npx justshipped && id",
      "$(id)",
      "npx justshipped | sh",
      "a b c d e",
      "npx\njustshipped",
      "",
    ]) {
      const result = Config.safeParse({ review: { studio_command: { run } } });
      expect(result.error?.issues[0]?.path).toEqual(["review", "studio_command", "run"]);
    }
  });

  it("rejects a secret value where an env var name belongs", () => {
    const result = Config.safeParse({ model: { api_key_env: "sk-ant-abc123-not-a-name" } });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["model", "api_key_env"]);
  });

  it("keeps plugin-specific settings on sources and targets", () => {
    const config = Config.parse({
      sources: [{ plugin: "github", repo: "example/pebble", token_env: "GITHUB_TOKEN" }],
    });
    expect(config.sources[0]).toMatchObject({ plugin: "github", repo: "example/pebble" });
  });
});

describe("outputs.images.public", () => {
  const parse = (images: unknown) =>
    Config.safeParse({ app: { name: "Pebble" }, outputs: { images } });

  it("is none unless set, so images get no public address as before", () => {
    expect(Config.parse({ app: { name: "Pebble" } }).outputs.images.public).toBe("none");
    expect(parse({}).data?.outputs.images.public).toBe("none");
  });

  it.each(["none", "release", "site"] as const)("accepts %s", (value) => {
    expect(parse({ public: value }).data?.outputs.images.public).toBe(value);
  });

  it("refuses any other value", () => {
    for (const value of ["bundle", "", true, "Release"]) {
      expect(parse({ public: value }).success, String(value)).toBe(false);
    }
  });
});

describe("ReleaseBundle", () => {
  const minimal = {
    schemaVersion: 1,
    app: "Pebble",
    version: "1.8.0",
    range: { from: "v1.7.0", to: "v1.8.0" },
    generatedAt: "2026-12-01T00:00:00Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [],
    genericLine: null,
    outputs: { changelog: { path: "changelog.md", title: "Pebble 1.8.0" } },
  };

  it("round-trips through JSON", () => {
    const parsed = ReleaseBundle.parse(minimal);
    expect(ReleaseBundle.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    expect(parsed.prerelease).toBe(false);
    expect(parsed.overrides).toEqual([]);
  });

  it("reads a bundle with and without what the provider reported", () => {
    const model = {
      provider: "claude-code",
      classify: "default",
      write: "default",
      tokens: { input: 10, output: 2 },
    };
    expect("reported" in (ReleaseBundle.parse({ ...minimal, model }).model ?? {})).toBe(false);
    const reported = {
      costUsd: 0.0361,
      models: { classify: ["claude-haiku-5-5"], write: ["claude-sonnet-5-5"] },
    };
    const parsed = ReleaseBundle.parse({ ...minimal, model: { ...model, reported } });
    expect(parsed.model?.reported).toEqual(reported);
    expect(ReleaseBundle.parse({ ...minimal, model: { ...model, reported: {} } }).model).toEqual({
      ...model,
      reported: {},
    });
    // Only a cost and ids shaped like a model id: never an address or a credential.
    for (const bad of [
      { costUsd: -1 },
      { models: { classify: ["pebble-team@example.com"], write: [] } },
      { models: { classify: [], write: ["sk-pebble-placeholder"] } },
      { models: { classify: [], write: Array.from({ length: 9 }, (_, i) => `pebble-${i}`) } },
    ]) {
      expect(
        ReleaseBundle.safeParse({ ...minimal, model: { ...model, reported: bad } }).success,
      ).toBe(false);
    }
  });

  it("reads a bundle written before the left-out and unsure record, and one with it", () => {
    const old = ReleaseBundle.parse(minimal);
    expect("leftOut" in old).toBe(false);
    expect("unsure" in old).toBe(false);
    const record = {
      leftOut: [{ changeId: "commit:1", kind: "internal", reason: "Chore commits are internal." }],
      unsure: [{ changeId: "commit:2", reason: "no-rule-matched", by: "rule" }],
    };
    const parsed = ReleaseBundle.parse({ ...minimal, ...record });
    expect(parsed).toMatchObject(record);
    expect(ReleaseBundle.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    // The unsure reason is a code from a fixed set, never free text.
    const free = { changeId: "commit:2", reason: "The model was not sure.", by: "model" };
    expect(ReleaseBundle.safeParse({ ...minimal, unsure: [free] }).success).toBe(false);
  });

  it("rejects an unknown schema version", () => {
    expect(ReleaseBundle.safeParse({ ...minimal, schemaVersion: 2 }).success).toBe(false);
  });

  it("reads a bundle written before items could be renamed, and round-trips one written after", () => {
    const item = {
      id: "item:commit:1",
      title: "Pause a habit",
      summary: "",
      kind: "new",
      importance: 3,
      audience: "public",
      changeIds: ["commit:1"],
    };
    const old = ReleaseBundle.parse({ ...minimal, items: [item] });
    expect(old.items[0]).not.toHaveProperty("overridden");
    const renamed = ReleaseBundle.parse({
      ...minimal,
      items: [{ ...item, overridden: ["title"] }],
      overrides: [
        {
          kind: "item",
          itemId: "item:commit:1",
          changeIds: ["commit:1"],
          title: "Pause a habit",
          generated: { title: "Archive habits you've paused" },
        },
      ],
    });
    expect(ReleaseBundle.parse(JSON.parse(JSON.stringify(renamed)))).toEqual(renamed);
  });

  it("refuses an item override with no words, no changes, or words over the cap", () => {
    const base = { kind: "item", itemId: "item:commit:1", changeIds: ["commit:1"] };
    const withOverride = (override: unknown) =>
      ReleaseBundle.safeParse({ ...minimal, overrides: [override] }).success;
    expect(withOverride({ ...base, summary: "It waits for you." })).toBe(true);
    expect(withOverride(base)).toBe(false);
    expect(withOverride({ ...base, changeIds: [], title: "Pause a habit" })).toBe(false);
    expect(withOverride({ ...base, title: "a".repeat(121) })).toBe(false);
    expect(withOverride({ ...base, summary: "a".repeat(601) })).toBe(false);
  });

  it("keeps the items an edited file covers on its text override", () => {
    const covers = [
      { id: "item:commit:1", title: "Add dark mode", changeIds: ["commit:1", "ticket:PEB-1"] },
      // A title is dropped once the item's change may no longer be shown.
      { id: "item:commit:2", changeIds: ["commit:2"] },
    ];
    const overrides = [
      { kind: "text", target: "changelog.md", value: "- Dark mode is here\n", covers },
      // An edit kept before coverage was recorded has none.
      { kind: "text", target: "post.md", value: "Hello.\n" },
    ];
    const parsed = ReleaseBundle.parse({ ...minimal, overrides });
    expect(parsed.overrides).toEqual(overrides);
    expect(ReleaseBundle.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
  });
});

describe("Classification", () => {
  const base = {
    audience: "public",
    kind: "fixed",
    importance: 3,
    decidedBy: "label",
    reason: "Labelled for embargo until the fix ships.",
  };

  it("refuses an embargoed change that is not excluded", () => {
    expect(Classification.safeParse({ ...base, embargoed: true }).success).toBe(false);
    expect(Classification.safeParse({ ...base, embargoed: true, excluded: false }).success).toBe(
      false,
    );
  });

  it("accepts an embargoed change that is excluded", () => {
    expect(Classification.parse({ ...base, embargoed: true, excluded: true }).excluded).toBe(true);
  });
});

describe("exec protocol", () => {
  it("parses a request and both response shapes", () => {
    expect(
      ExecRequest.parse({
        protocol: 1,
        kind: "target",
        method: "publish",
        settings: {},
        payload: {},
      }).method,
    ).toBe("publish");
    expect(ExecResponse.parse({ ok: true, result: 1 }).ok).toBe(true);
    expect(ExecResponse.parse({ ok: false, error: { message: "nope" } }).ok).toBe(false);
  });
});

describe("WebhookPayload", () => {
  const release = {
    schemaVersion: 1,
    app: "Pebble",
    version: "1.8.0",
    range: { from: "v1.7.0", to: "v1.8.0" },
    generatedAt: "2026-12-01T00:00:00Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [],
    genericLine: null,
    outputs: { changelog: { path: "changelog.md" } },
  };
  const payload = {
    schemaVersion: 1,
    event: "release",
    app: "Pebble",
    version: "1.8.0",
    idempotencyKey: "justshipped-Pebble-1.8.0",
    release,
    files: [{ path: "changelog.md", text: "## New\n" }],
    images: [
      { path: "images/card.png", kind: "template", url: "https://pebble.example.com/card.png" },
    ],
  };

  it("accepts a release payload", () => {
    expect(WebhookPayload.parse(payload).release.app).toBe("Pebble");
  });

  it("rejects another event or a missing idempotency key", () => {
    expect(WebhookPayload.safeParse({ ...payload, event: "preview" }).success).toBe(false);
    expect(WebhookPayload.safeParse({ ...payload, idempotencyKey: "" }).success).toBe(false);
  });
});

describe("app.areas", () => {
  it("maps short ids to globs and labels, and rejects any other id", () => {
    const config = Config.parse({
      app: { areas: { streaks: { name: "Streaks", paths: ["app/streaks/**"] }, billing: {} } },
    });
    expect(config.app.areas).toEqual({
      streaks: { name: "Streaks", paths: ["app/streaks/**"], labels: [], events: [], roles: [] },
      billing: { paths: [], labels: [], events: [], roles: [] },
    });
    expect(Config.parse({}).app.areas).toEqual({});
    for (const id of ["Streaks", "a b", "_x", "-x", "x".repeat(41)]) {
      expect(Config.safeParse({ app: { areas: { [id]: {} } } }).success, id).toBe(false);
    }
  });

  it("takes the roles of the people who use an area, as short ids", () => {
    const config = Config.parse({ app: { areas: { teams: { roles: ["coach", "team_lead"] } } } });
    expect(config.app.areas.teams?.roles).toEqual(["coach", "team_lead"]);
    for (const role of ["Coach", "a b", "-x", "", "x".repeat(41), "<script>"]) {
      expect(Config.safeParse({ app: { areas: { teams: { roles: [role] } } } }).success, role).toBe(
        false,
      );
    }
  });

  it("takes analytics events per area, as plain event names", () => {
    const config = Config.parse({ app: { areas: { streaks: { events: ["streak_level_up"] } } } });
    expect(config.app.areas.streaks?.events).toEqual(["streak_level_up"]);
    expect(
      Config.safeParse({ app: { areas: { streaks: { events: ["bad\nname"] } } } }).success,
    ).toBe(false);
  });
});

describe("WhatsNew", () => {
  const entry = { version: "2.0.0", date: "2026-05-04", title: "Pebble 2.0.0" };

  it("reads a version 1 file, from before items had areas", () => {
    const old = {
      schemaVersion: 1,
      entries: [{ ...entry, items: [{ title: "Streak levels", summary: "", kind: "new" }] }],
    };
    expect(WhatsNew.parse(old)).toEqual(old);
  });

  it("carries areas per item in version 2", () => {
    const file = {
      schemaVersion: 2,
      entries: [
        {
          ...entry,
          items: [{ title: "Streak levels", summary: "", kind: "new", areas: ["streaks"] }],
        },
      ],
    };
    expect(WhatsNew.parse(file)).toEqual(file);
  });

  it("carries roles per item in version 3, and reads no later version", () => {
    const item = { title: "Team check-ins", summary: "", kind: "new", areas: ["teams"] };
    const file = {
      schemaVersion: 3,
      entries: [{ ...entry, items: [{ ...item, roles: ["coach"] }] }],
    };
    expect(WhatsNew.parse(file)).toEqual(file);
    expect(WhatsNew.safeParse({ ...file, schemaVersion: 4 }).success).toBe(false);
    for (const roles of [[], ["Coach"], ["a b"]]) {
      const bad = { schemaVersion: 3, entries: [{ ...entry, items: [{ ...item, roles }] }] };
      expect(WhatsNew.safeParse(bad).success, String(roles)).toBe(false);
    }
  });
});

describe("model.dry_run and model.max_estimated_cost", () => {
  it("accepts each dry-run mode and refuses another", () => {
    for (const dry_run of ["estimate", "full"]) {
      expect(Config.parse({ model: { dry_run } }).model.dry_run).toBe(dry_run);
    }
    expect(Config.safeParse({ model: { dry_run: "free" } }).success).toBe(false);
  });

  it("takes a cost limit above zero", () => {
    expect(Config.parse({ model: { max_estimated_cost: 0.5 } }).model.max_estimated_cost).toBe(0.5);
    for (const max_estimated_cost of [0, -1, "1"]) {
      expect(Config.safeParse({ model: { max_estimated_cost } }).success).toBe(false);
    }
  });
});

describe("reportedModelId", () => {
  it("passes ids shaped like a model id", () => {
    for (const id of [
      "claude-sonnet-5-5",
      "gpt-6.2-sol",
      "gemini-3.8-flash",
      "vendor/pebble-model:latest",
      "claude-opus-5-5[1m]",
      "us.vendor.pebble-large-20261201-v1:0",
    ]) {
      expect(reportedModelId(id)).toBe(id);
    }
  });

  it("refuses anything that could be an account, an address or a credential", () => {
    for (const value of [
      "pebble-team@example.com",
      "Pebble Team",
      "",
      "-leading",
      "sk-pebble-placeholder",
      "ghp_pebbleplaceholder",
      "token:abc",
      "a1b2c3d4e5f6a7b8c9d0e1f2a3b4",
      `model-${"x".repeat(90)}`,
      "line\nbreak",
      7,
      null,
      undefined,
      { id: "claude-sonnet-5-5" },
    ]) {
      expect(reportedModelId(value)).toBe(undefined);
    }
  });
});
