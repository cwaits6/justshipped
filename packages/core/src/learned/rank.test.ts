// SPDX-License-Identifier: Apache-2.0
import type { Change, Item } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { rankByUsage } from "../generate/usage";
import type { LearnedFile, LearnedRelease } from "./file";
import { applyLearned, learnedReason } from "./rank";
import { summarizeLearned } from "./summarize";

function change(id: string, decidedBy: "rule" | "ai" | "human" | "label" = "rule"): Change {
  return {
    id,
    source: "git",
    title: `feat: ${id}`,
    labels: [],
    paths: [`src/${id}.ts`],
    breaking: false,
    type: "feat",
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    itemId: `item-${id}`,
    folded: false,
    classification: {
      audience: "public",
      kind: "new",
      importance: 3,
      decidedBy,
      reason: "A new feature people can use.",
      security: false,
      embargoed: false,
      excluded: false,
    },
  };
}

function item(id: string, rest: Partial<Item> = {}): Item {
  return {
    id: `item-${id}`,
    title: id,
    summary: "",
    kind: "new",
    importance: 3,
    audience: "public",
    changeIds: [id],
    ...rest,
  };
}

const learned = (
  areas: Record<string, "up" | "down" | "none">,
  kinds: Partial<Record<Item["kind"], "up" | "down" | "none">> = {},
): Pick<LearnedFile, "areas" | "kinds"> => ({
  areas: Object.fromEntries(Object.entries(areas).map(([id, verdict]) => [id, { verdict }])),
  kinds: Object.fromEntries(Object.entries(kinds).map(([kind, verdict]) => [kind, { verdict }])),
});

describe("applyLearned", () => {
  it("raises an item one step when its area and kind did well, never two, and says why", () => {
    const changes = [change("streaks"), change("export")];
    const items = [item("export", { importance: 4 }), item("streaks", { areas: ["streaks"] })];
    const result = applyLearned({
      items,
      changes,
      learned: learned({ streaks: "up" }, { new: "up" }),
    });
    const streaks = result.items.find((i) => i.id === "item-streaks");
    // Both the area and the kind are up: still one step.
    expect(streaks?.importance).toBe(4);
    // Export is new too, so the kind lifts it one step as well.
    expect(result.items.find((i) => i.id === "item-export")?.importance).toBe(5);
    expect(result.changes.find((c) => c.id === "streaks")?.classification.reason).toBe(
      "A new feature people can use. Ranked one step higher from earlier releases: the streaks area and new items did well.",
    );
    expect(result.changes.find((c) => c.id === "export")?.classification.reason).toBe(
      "A new feature people can use. Ranked one step higher from earlier releases: new items did well.",
    );
  });

  it("lowers an item one step when what it touches did poorly, and re-sorts", () => {
    const changes = [change("a"), change("b")];
    const items = [item("a", { areas: ["reminders"] }), item("b", { importance: 2 })];
    const result = applyLearned({ items, changes, learned: learned({ reminders: "down" }) });
    expect(result.items.map((i) => [i.id, i.importance])).toEqual([
      ["item-a", 2],
      ["item-b", 2],
    ]);
    expect(result.changes[0]?.classification.reason).toBe(
      `A new feature people can use. ${learnedReason("down", ["the reminders area"])}`,
    );
    expect(learnedReason("down", ["the reminders area"])).toBe(
      "Ranked one step lower from earlier releases: the reminders area did poorly.",
    );
    expect(result.changes[1]).toBe(changes[1]);
  });

  it("does not move an item on conflicting signals, or past 1 or 5", () => {
    const changes = [change("a"), change("b"), change("c")];
    const items = [
      item("a", { areas: ["streaks", "reminders"] }),
      item("b", { areas: ["streaks"], importance: 5 }),
      item("c", { areas: ["reminders"], importance: 1 }),
    ];
    const result = applyLearned({
      items,
      changes,
      learned: learned({ streaks: "up", reminders: "down" }),
    });
    expect(result.items.map((i) => i.importance)).toEqual([3, 5, 1]);
    expect(result.changes).toEqual(changes);
  });

  it("never moves an item a person or a label decided", () => {
    for (const by of ["human", "label"] as const) {
      const changes = [change("a", by), change("b")];
      const items = [item("a", { changeIds: ["a", "b"], areas: ["streaks"] })];
      const result = applyLearned({ items, changes, learned: learned({ streaks: "up" }) });
      expect(result.items[0]?.importance).toBe(3);
      expect(result.changes).toEqual(changes);
    }
  });

  it("leaves items and changes as they were when nothing applies", () => {
    const changes = [change("a")];
    const items = [item("a", { areas: ["streaks"] })];
    const result = applyLearned({ items, changes, learned: learned({ streaks: "none" }) });
    expect(result).toEqual({ items, changes });
  });

  it("composes with feature usage: learning gives one step, usage at most one more", () => {
    const changes = [change("streaks")];
    const items = [item("streaks", { areas: ["streaks"] })];
    const nudged = applyLearned({
      items,
      changes,
      learned: learned({ streaks: "up" }, { new: "up" }),
    });
    const ranked = rankByUsage({
      items: nudged.items,
      changes: nudged.changes,
      features: [{ name: "streaks", paths: ["src/streaks.ts"], labels: [], events: ["e"] }],
      counts: [{ event: "e", events: 10, users: 5 }],
      window: { from: "2026-11-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" },
    });
    expect(ranked[0]?.importance).toBe(5);
    expect(ranked[0]?.usage?.raised).toBe(true);
  });
});

describe("summarizeLearned", () => {
  const release = (
    version: string,
    rest: Partial<LearnedRelease> & Pick<LearnedRelease, "items">,
  ): LearnedRelease => ({ version, at: "2026-11-01T00:00:00.000Z", ...rest });
  const moved = (before: number, after: number) => ({
    before: { users: before, events: before * 10, days: 28 },
    after: { users: after, events: after * 10, days: 28 },
  });

  it("calls an area up when use rose after two releases touching it", () => {
    const summary = summarizeLearned([
      release("1.2.0", {
        items: [{ kind: "new", areas: ["streaks"] }],
        adoption: { streaks: moved(400, 600) },
      }),
      release("1.1.0", {
        items: [{ kind: "improved", areas: ["streaks"] }],
        adoption: { streaks: moved(300, 390) },
      }),
    ]);
    expect(summary.areas.streaks).toEqual({ use: { ratio: 1.4, releases: 2 }, verdict: "up" });
    // One release each is not enough to call a kind.
    expect(summary.kinds.new).toEqual({ use: { ratio: 1.5, releases: 1 }, verdict: "none" });
  });

  it("calls a lead area down when its posts did worse than the average", () => {
    const posts = (interactions: number) => ({ count: 1, interactions, impressions: 0 });
    const summary = summarizeLearned([
      release("1.3.0", { items: [{ kind: "fixed", areas: ["billing"] }], posts: posts(10) }),
      release("1.2.0", { items: [{ kind: "new", areas: ["streaks"] }], posts: posts(100) }),
      release("1.1.0", { items: [{ kind: "fixed", areas: ["billing"] }], posts: posts(10) }),
      release("1.0.0", { items: [{ kind: "new", areas: ["streaks"] }], posts: posts(80) }),
    ]);
    expect(summary.areas.billing?.verdict).toBe("down");
    expect(summary.areas.streaks?.verdict).toBe("up");
    expect(summary.kinds.fixed?.verdict).toBe("down");
    expect(summary.kinds.new?.verdict).toBe("up");
  });

  it("calls nothing from conflicting signals", () => {
    const summary = summarizeLearned([
      release("1.1.0", {
        items: [{ kind: "new", areas: ["streaks"] }],
        adoption: { streaks: moved(400, 200) },
        posts: { count: 1, interactions: 100, impressions: 0 },
      }),
      release("1.0.0", {
        items: [{ kind: "new", areas: ["streaks"] }],
        adoption: { streaks: moved(400, 200) },
        posts: { count: 1, interactions: 100, impressions: 0 },
      }),
      release("0.9.0", {
        items: [{ kind: "fixed", areas: [] }],
        posts: { count: 1, interactions: 10, impressions: 0 },
      }),
    ]);
    expect(summary.areas.streaks?.verdict).toBe("none");
  });
});
