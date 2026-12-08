// SPDX-License-Identifier: Apache-2.0
import { type Change, Config, type Item } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { applyAreas, areasByRule, knownAreas } from "./areas";

const { areas } = Config.parse({
  app: {
    areas: {
      streaks: { name: "Streaks", paths: ["app/streaks/**"] },
      reminders: { paths: ["app/reminders"] },
      billing: { labels: ["area:billing"] },
      sharing: {},
    },
  },
}).app;

function change(id: string, extra: Partial<Change> = {}): Change {
  return {
    id,
    source: "git",
    title: id,
    labels: [],
    paths: [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    folded: false,
    classification: {
      audience: "public",
      kind: "new",
      importance: 3,
      decidedBy: "rule",
      reason: "A feature.",
      security: false,
      embargoed: false,
      excluded: false,
    },
    ...extra,
  };
}

function item(id: string, changeIds: string[], extra: Partial<Item> = {}): Item {
  return {
    id,
    title: id,
    summary: "",
    kind: "new",
    importance: 3,
    audience: "public",
    changeIds,
    ...extra,
  };
}

const changes = [
  change("commit:a", { paths: ["app/streaks/levels.ts"] }),
  change("commit:b", { paths: ["app/reminders/snooze.ts", "app/streaks/freeze.ts"] }),
  change("commit:c", { labels: ["area:billing"] }),
  change("commit:d", { paths: ["README.md"], title: "touches app/streaks and billing" }),
];

describe("areasByRule", () => {
  it("matches path globs, folders and labels, in config order", () => {
    expect(areasByRule(item("x", ["commit:a"]), changes, areas)).toEqual(["streaks"]);
    expect(areasByRule(item("x", ["commit:b"]), changes, areas)).toEqual(["streaks", "reminders"]);
    expect(areasByRule(item("x", ["commit:c", "commit:a"]), changes, areas)).toEqual([
      "streaks",
      "billing",
    ]);
  });

  it("never reads collected text", () => {
    expect(areasByRule(item("x", ["commit:d"]), changes, areas)).toEqual([]);
  });
});

describe("knownAreas", () => {
  it("keeps only configured ids, de-duplicated, in config order", () => {
    expect(knownAreas(["sharing", "admin", "streaks", "streaks", "__proto__"], areas)).toEqual([
      "streaks",
      "sharing",
    ]);
  });
});

describe("applyAreas", () => {
  it("joins the model's areas with the rules' and leaves out an empty list", () => {
    const items = [
      item("a", ["commit:a"], { areas: ["sharing", "made-up"] }),
      item("d", ["commit:d"]),
      item("d2", ["commit:d"], { areas: ["made-up"] }),
    ];
    const result = applyAreas(items, changes, areas);
    expect(result.map((i) => i.areas)).toEqual([["streaks", "sharing"], undefined, undefined]);
    expect("areas" in (result[1] as Item)).toBe(false);
  });

  it("drops every area with no app.areas", () => {
    const result = applyAreas([item("a", ["commit:a"], { areas: ["streaks"] })], changes, {});
    expect("areas" in (result[0] as Item)).toBe(false);
  });
});
