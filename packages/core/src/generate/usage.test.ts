// SPDX-License-Identifier: Apache-2.0
import { type Change, Config, type Ctx, type Item } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import {
  applyUsage,
  eventsToCount,
  FIRST_RELEASE_DAYS,
  featuresOfItem,
  rankByUsage,
  type UsageSource,
  usageWindow,
} from "./usage";

const WINDOW = { from: "2026-11-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" };

const features = Config.parse({
  rules: {
    features: [
      { name: "reminders", paths: ["src/reminders"], events: ["reminder_snoozed"] },
      { name: "streaks", paths: ["src/streaks/**"], events: ["streak_level_up"] },
      { name: "export", labels: ["area:export"], events: ["export_done"] },
    ],
  },
}).rules.features;

function change(
  id: string,
  rest: { paths?: string[]; labels?: string[]; decidedBy?: Change["classification"]["decidedBy"] },
): Change {
  return {
    id,
    source: "git",
    title: `feat: ${id}`,
    labels: rest.labels ?? [],
    paths: rest.paths ?? [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    classification: {
      audience: "public",
      kind: "new",
      importance: 2,
      decidedBy: rest.decidedBy ?? "rule",
      reason: "A fixed reason.",
      security: false,
      embargoed: false,
      excluded: false,
    },
    folded: false,
    itemId: `item:${id}`,
  };
}

function item(id: string, importance = 2, kind: Item["kind"] = "new"): Item {
  return {
    id: `item:${id}`,
    title: id,
    summary: "",
    kind,
    importance,
    audience: "public",
    changeIds: [id],
  };
}

const changes = [
  change("snooze", { paths: ["src/reminders/snooze.ts"] }),
  change("levels", { paths: ["src/streaks/levels.ts"] }),
  change("csv", { labels: ["area:export"] }),
  change("theme", { paths: ["src/theme.ts"] }),
];

const counts = (users: Record<string, number>) =>
  Object.entries(users).map(([event, n]) => ({ event, users: n, events: n * 10 }));

describe("featuresOfItem", () => {
  it("ties an item to features by its changes' paths and labels only", () => {
    expect(featuresOfItem(item("snooze"), changes, features).map((f) => f.name)).toEqual([
      "reminders",
    ]);
    expect(featuresOfItem(item("csv"), changes, features).map((f) => f.name)).toEqual(["export"]);
    expect(featuresOfItem(item("theme"), changes, features)).toEqual([]);
    // A title naming a feature does not tie it.
    const named = { ...change("named", {}), title: "feat: reminders and streaks and export" };
    expect(featuresOfItem(item("named"), [named], features)).toEqual([]);
  });

  it("asks only for the events of features some item touches", () => {
    expect(eventsToCount([item("snooze"), item("theme")], changes, features)).toEqual([
      "reminder_snoozed",
    ]);
  });
});

describe("rankByUsage", () => {
  it("reorders a tie by usage, and an item with none comes after", () => {
    const ranked = rankByUsage({
      items: [item("snooze", 3), item("levels", 3), item("theme", 3)],
      changes,
      features,
      // 900 is at least half of 1000, so both are raised; the more used one leads.
      counts: counts({ reminder_snoozed: 900, streak_level_up: 1000 }),
      window: WINDOW,
    });
    expect(ranked.map((i) => [i.title, i.importance])).toEqual([
      ["levels", 4],
      ["snooze", 4],
      ["theme", 3],
    ]);
    const tie = rankByUsage({
      items: [item("snooze", 5), item("levels", 5)],
      changes,
      features,
      counts: counts({ reminder_snoozed: 10, streak_level_up: 1000 }),
      window: WINDOW,
    });
    expect(tie.map((i) => i.title)).toEqual(["levels", "snooze"]);
    expect(tie.map((i) => i.importance)).toEqual([5, 5]);
    expect(tie[0]?.usage?.reason).toBe(
      "Not raised: it is already of the highest importance; its features had 1000 people.",
    );
  });

  it("raises an item at most one step, and only one used at least half as much as the most", () => {
    const ranked = rankByUsage({
      items: [item("snooze"), item("levels")],
      changes,
      features,
      counts: counts({ reminder_snoozed: 499, streak_level_up: 1000 }),
      window: WINDOW,
    });
    expect(ranked.map((i) => [i.title, i.importance, i.usage?.raised])).toEqual([
      ["levels", 3, true],
      ["snooze", 2, false],
    ]);
    expect(ranked[1]?.usage).toEqual({
      users: 499,
      events: 4990,
      features: ["reminders"],
      since: WINDOW.from,
      until: WINDOW.to,
      raised: false,
      reason: "Not raised: its features had 499 people, under half the 1000 of the most used.",
    });
  });

  it("never lowers an item, and never moves one past a higher importance", () => {
    const ranked = rankByUsage({
      items: [item("theme", 4), item("snooze", 2), item("levels", 2)],
      changes,
      features,
      counts: counts({ reminder_snoozed: 0, streak_level_up: 5000 }),
      window: WINDOW,
    });
    expect(ranked.map((i) => [i.title, i.importance])).toEqual([
      ["theme", 4],
      ["levels", 3],
      ["snooze", 2],
    ]);
    expect(ranked[2]?.usage?.users).toBe(0);
  });

  it("never overrides a person's or a label's decision", () => {
    const decided = [
      change("snooze", { paths: ["src/reminders/snooze.ts"], decidedBy: "human" }),
      change("levels", { paths: ["src/streaks/levels.ts"], decidedBy: "label" }),
      change("csv", { labels: ["area:export"] }),
    ];
    const ranked = rankByUsage({
      items: [item("csv", 2), item("snooze", 2), item("levels", 2)],
      changes: decided,
      features,
      counts: counts({ reminder_snoozed: 1000, streak_level_up: 1000, export_done: 10 }),
      window: WINDOW,
    });
    expect(ranked.map((i) => [i.title, i.importance])).toEqual([
      ["snooze", 2],
      ["levels", 2],
      ["csv", 2],
    ]);
    expect(ranked[0]?.usage?.reason).toBe(
      "Not raised: a person set its importance; its features had 1000 people.",
    );
    expect(ranked[1]?.usage?.reason).toBe(
      "Not raised: a label set its importance; its features had 1000 people.",
    );
  });

  it("sums usage over the features an item touches", () => {
    const both: Item = { ...item("snooze"), changeIds: ["snooze", "levels"] };
    const [ranked] = rankByUsage({
      items: [both],
      changes,
      features,
      counts: counts({ reminder_snoozed: 5, streak_level_up: 7 }),
      window: WINDOW,
    });
    expect(ranked?.usage).toMatchObject({
      users: 12,
      events: 120,
      features: ["reminders", "streaks"],
    });
  });

  it("keeps importance, then kind, for items with equal or no usage", () => {
    const ranked = rankByUsage({
      items: [item("theme", 2, "fixed"), item("csv", 2, "new")],
      changes,
      features,
      counts: counts({ export_done: 0 }),
      window: WINDOW,
    });
    expect(ranked.map((i) => i.title)).toEqual(["csv", "theme"]);
  });
});

describe("usageWindow", () => {
  it("counts from the previous release to this one, or a fixed window for a first release", () => {
    const to = new Date("2026-12-01T00:00:00.000Z");
    expect(usageWindow(new Date("2026-11-10T08:00:00.000Z"), to)).toEqual({
      from: "2026-11-10T08:00:00.000Z",
      to: "2026-12-01T00:00:00.000Z",
    });
    expect(usageWindow(undefined, to).from).toBe(
      new Date(to.getTime() - FIRST_RELEASE_DAYS * 86_400_000).toISOString(),
    );
    // Never shorter than a day.
    expect(usageWindow(to, to).from).toBe("2026-11-30T00:00:00.000Z");
  });
});

describe("applyUsage", () => {
  const ctx: Ctx = {
    cwd: "/repo",
    fetch: () => Promise.reject(new Error("no network in tests")),
    env: () => undefined,
    signal: new AbortController().signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const source = (answer: () => Promise<unknown[]>): UsageSource => ({
    plugin: {
      id: "pebble-analytics",
      kind: "source",
      version: "0.0.0",
      settings: Config.shape.rules,
      collect: async () => [],
      usage: answer as never,
    },
    settings: {},
  });

  it("drops counts for events it did not ask for, and ones that are not whole numbers", async () => {
    const warned: string[] = [];
    const ranked = await applyUsage({
      items: [item("snooze"), item("levels")],
      changes,
      features,
      source: source(async () => [
        { event: "reminder_snoozed", users: 1.5, events: 3 },
        { event: "streak_level_up", users: -1, events: 3 },
        { event: "widget_added", users: 1000, events: 1000 },
      ]),
      window: async () => WINDOW,
      ctx,
      warn: (message) => void warned.push(message),
    });
    expect(ranked.every((i) => i.usage === undefined)).toBe(true);
    expect(warned).toEqual([]);
  });

  it("does not ask when no item touches a feature", async () => {
    let asked = false;
    await applyUsage({
      items: [item("theme")],
      changes,
      features,
      source: source(async () => {
        asked = true;
        return [];
      }),
      window: async () => WINDOW,
      ctx,
      warn() {},
    });
    expect(asked).toBe(false);
  });
});
