// SPDX-License-Identifier: Apache-2.0
import { Change, Config, type Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { TokenBudget } from "../ai/budget";
import { ModelError } from "../ai/errors";
import { groupWithAi } from "../ai/group";
import { fakeModel } from "../testing/fake-model";
import { renderChangelog } from "./changelog";
import { groupWithoutAi } from "./group";

const A = "Reminders now arrive in the evening. Turn them on in Settings.";
const B = "You can pick the hour.";

function change(id: string, title: string, fields: Record<string, unknown> = {}): Change {
  const { classification, ...rest } = fields;
  return Change.parse({
    id,
    source: "github",
    title,
    folded: false,
    ...rest,
    classification: {
      audience: "public",
      kind: "new",
      importance: 3,
      decidedBy: "rule",
      reason: "A feature.",
      ...(classification as object),
    },
  });
}

const changes = [
  change("pr:github:1", "wip reminders (#1)", { note: { text: A } }),
  change("pr:github:2", "feat: hour picker", { note: { text: B } }),
  change("pr:github:3", "fix: count streaks at midnight"),
  change("ticket:linear:PEB-9", "Reminders", { linked: ["pr:github:1"] }),
];

describe("groupWithoutAi with an author's note", () => {
  it("uses the note as the item text in place of the commit subject", () => {
    const { items } = groupWithoutAi(changes);
    expect(items.map(({ title, summary }) => ({ title, summary }))).toEqual([
      { title: "Reminders now arrive in the evening", summary: "Turn them on in Settings." },
      { title: "You can pick the hour", summary: "" },
      { title: "Count streaks at midnight", summary: "" },
    ]);
    expect(items[0]?.changeIds).toEqual(["pr:github:1", "ticket:linear:PEB-9"]);
    const changelog = renderChangelog({
      app: "Pebble",
      version: "2.4.0",
      date: "2026-05-04",
      items,
      genericLine: null,
      securityLine: null,
    });
    expect(changelog).toContain(
      "- Reminders now arrive in the evening\n\n  Turn them on in Settings.",
    );
    expect(changelog).not.toContain("wip");
  });

  it("cuts the summary to the given length", () => {
    const long = `Reminders are here. ${"They arrive in the evening. ".repeat(30)}`.trim();
    const [first] = groupWithoutAi(
      [change("pr:github:1", "wip", { note: { text: long } })],
      80,
    ).items;
    expect([...(first?.summary ?? "")].length).toBeLessThanOrEqual(80);
  });
});

describe("groupWithAi with authors' notes", () => {
  const noop = () => {};
  const ctx: Ctx = {
    logger: { debug: noop, info: noop, warn: noop, error: noop },
    fetch: () => {
      throw new Error("no network in tests");
    },
    env: () => undefined,
    cwd: "/",
    signal: new AbortController().signal,
  };
  const options = (plugin: ReturnType<typeof fakeModel>, maxLength = 600) => ({
    session: { plugin, settings: {}, ctx, budget: new TokenBudget() },
    model: "pebble-small",
    config: Config.parse({ rules: { author_note: { max_length: maxLength } } }),
  });

  it("combines the notes of one item's changes in change order", async () => {
    const fake = fakeModel(() => ({
      object: {
        groups: [
          { changeIds: ["pr:github:2", "pr:github:1"], kind: "new", importance: 4 },
          { changeIds: ["pr:github:3"], kind: "fixed", importance: 2 },
        ],
      },
    }));
    const { items } = await groupWithAi(changes, options(fake));
    expect(items.map(({ title, summary }) => ({ title, summary }))).toEqual([
      {
        title: "Reminders now arrive in the evening",
        summary: "Turn them on in Settings. You can pick the hour.",
      },
      { title: "Count streaks at midnight", summary: "" },
    ]);
    // The grouping prompt is not told about notes: it sends what it always did.
    expect(fake.calls[0]?.prompt).not.toContain("author_notes");
    expect(fake.calls[0]?.prompt).not.toContain('"note"');
  });

  it("honours max_length, and keeps the notes when the model fails", async () => {
    const failing = fakeModel(() => {
      throw new ModelError("The provider is down.");
    });
    const result = await groupWithAi(changes, options(failing, 50));
    expect(result.warnings).toHaveLength(1);
    expect(result.items[0]?.title).toBe("Reminders now arrive in the evening");
  });
});
