// SPDX-License-Identifier: Apache-2.0
import type { Ctx, ModelRequest } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { TokenBudget } from "../ai/budget";
import type { ModelSession } from "../ai/call";
import { finishChat } from "../outputs/chat";
import { graphemeLength } from "../outputs/text";
import { type FakeModel, type FakeReply, fakeModel } from "../testing/fake-model";
import { type TranslateInput, translateRelease } from "./translate";

const ctx: Ctx = {
  cwd: "/repo",
  fetch: () => Promise.reject(new Error("no network in tests")),
  env: () => undefined,
  signal: new AbortController().signal,
  logger: { debug() {}, info() {}, warn() {}, error() {} },
};

function session(plugin: FakeModel, budget = new TokenBudget()): ModelSession {
  return { plugin, settings: {}, ctx, budget };
}

function block<T>(prompt: string, name: string): T | undefined {
  const open = `<data name="${name}">\n`;
  const start = prompt.indexOf(open);
  if (start < 0) return undefined;
  const end = prompt.indexOf("\n</data>", start + open.length - 1);
  return JSON.parse(prompt.slice(start + open.length, end)) as T;
}

const SECURITY = "Security improvements.";
const FR_SECURITY = "Améliorations de la sécurité.";

function input(plugin: FakeModel, extra: Partial<TranslateInput> = {}): TranslateInput {
  return {
    session: session(plugin),
    model: "m",
    app: "Pebble",
    version: "2.0.0",
    from: "en",
    language: "fr",
    texts: [
      { path: "changelog.md", text: `## New\n\n- Streak levels\n\n${SECURITY}` },
      { path: "social/x.md", text: "Pebble 2.0.0: streak levels.", limit: 40 },
    ],
    items: [{ id: "item-1", title: "Streak levels", summary: "Keep a habit going." }],
    images: [{ path: "images/feature-card-x.json", fields: { title: "Streak levels" } }],
    genericLine: null,
    securityLine: { source: SECURITY, target: FR_SECURITY },
    voice: { rules: [] },
    check: { bannedWords: ["incroyable"], glossary: {}, allowTokens: ["Pebble"] },
    ...extra,
  };
}

/** Translates by prefixing, with the fixed lines replaced; `first` shapes the first reply. */
function translator(
  first: (reply: Required<Reply>) => Required<Reply> = (reply) => reply,
): (req: ModelRequest<unknown>) => FakeReply {
  let calls = 0;
  return (req) => {
    calls += 1;
    const fixed = block<{ line: string; replacement: string | null }[]>(req.prompt, "fixed_lines");
    const fr = (text: string) => {
      let out = text;
      for (const { line, replacement } of fixed ?? [])
        out = out.replaceAll(line, replacement ?? line);
      return `FR ${out}`;
    };
    const reply: Required<Reply> = {
      texts: (block<{ key: string; text: string }[]>(req.prompt, "texts") ?? []).map(
        ({ key, text }) => ({ key, text: fr(text) }),
      ),
      items: (
        block<{ id: string; title: string; summary: string }[]>(req.prompt, "items") ?? []
      ).map((item) => ({ id: item.id, title: fr(item.title), summary: fr(item.summary) })),
      images: (
        block<{ key: string; fields: { name: string; value: string }[] }[]>(req.prompt, "images") ??
        []
      ).map(({ key, fields }) => ({
        key,
        fields: fields.map(({ name, value }) => ({ name, value: fr(value) })),
      })),
    };
    return { object: calls === 1 ? first(reply) : reply };
  };
}

interface Reply {
  texts?: { key: string; text: string }[];
  items?: { id: string; title: string; summary: string }[];
  images?: { key: string; fields: { name: string; value: string }[] }[];
}

describe("translateRelease", () => {
  it("translates texts, items and image words in one call, with the security line as configured", async () => {
    const model = fakeModel(translator());
    const result = await translateRelease(input(model));
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]?.prompt.startsWith("Output: translation into fr\n")).toBe(true);
    expect(result.texts["changelog.md"]).toBe(`FR ## New\n\n- Streak levels\n\n${FR_SECURITY}`);
    expect(result.items).toEqual([
      { id: "item-1", title: "FR Streak levels", summary: "FR Keep a habit going." },
    ]);
    expect(result.images).toEqual({ "images/feature-card-x.json": { title: "FR Streak levels" } });
    expect(result.warnings).toEqual([]);
  });

  it("sends back a text over its limit or with the language's banned word, then keeps the fix", async () => {
    const model = fakeModel(
      translator((reply) => ({
        ...reply,
        texts: reply.texts.map((entry) =>
          entry.key === "text-2"
            ? { key: entry.key, text: `${entry.text} incroyable ${"x".repeat(40)}` }
            : entry,
        ),
      })),
    );
    const result = await translateRelease(input(model));
    expect(model.calls).toHaveLength(2);
    const fix = block<{ key: string; problems: string[] }[]>(
      model.calls[1]?.prompt ?? "",
      "to_fix",
    );
    expect(fix).toHaveLength(1);
    expect(fix?.[0]?.key).toBe("text-2");
    expect(fix?.[0]?.problems.join(" ")).toMatch(/incroyable/);
    expect(fix?.[0]?.problems.join(" ")).toMatch(/40 characters or fewer/);
    expect(result.texts["social/x.md"]).toBe("FR Pebble 2.0.0: streak levels.");
  });

  it("checks chat copy's limit after its mentions are made safe, and sends it back when over", async () => {
    // 1990 characters as the model sends it; 20 more once each mention gets its zero-width space.
    const long = `${"@everyone ".repeat(20)}${"x".repeat(1790)}`;
    expect(long.length).toBe(1990);
    let calls = 0;
    const model = fakeModel(() => {
      calls += 1;
      return {
        object: {
          texts: [{ key: "text-1", text: calls === 1 ? long : "## Pebble 2.0.0 @here" }],
          items: [],
          images: [],
        },
      };
    });
    const result = await translateRelease(
      input(model, {
        texts: [
          {
            path: "chat/discord.md",
            text: "## Pebble 2.0.0",
            limit: 2000,
            format: "Discord Markdown.",
            finish: (text) => finishChat("discord", text),
          },
        ],
        items: [],
        images: [],
        securityLine: null,
      }),
    );
    expect(graphemeLength(finishChat("discord", long))).toBeGreaterThan(2000);
    expect(model.calls).toHaveLength(2);
    const fix = block<{ key: string; problems: string[] }[]>(
      model.calls[1]?.prompt ?? "",
      "to_fix",
    );
    expect(fix?.[0]?.problems.join(" ")).toMatch(/2000 characters or fewer/);
    expect(result.texts["chat/discord.md"]).toBe("## Pebble 2.0.0 @\u200Bhere");
    // The function is applied, never sent.
    expect(model.calls[0]?.prompt).not.toContain("finish");
  });

  it("holds the model to the security line word for word", async () => {
    const model = fakeModel(
      translator((reply) => ({
        ...reply,
        texts: reply.texts.map((entry) => ({
          key: entry.key,
          text: entry.text.replace(FR_SECURITY, "Sécurité renforcée pour les invitations."),
        })),
      })),
    );
    const result = await translateRelease(input(model));
    const fix = block<{ key: string; problems: string[] }[]>(
      model.calls[1]?.prompt ?? "",
      "to_fix",
    );
    expect(fix?.[0]?.problems).toContain(`Keep the line "${FR_SECURITY}" word for word.`);
    expect(result.texts["changelog.md"]).toContain(FR_SECURITY);
  });

  it("lets the model translate a generic line with no configured one", async () => {
    const model = fakeModel(translator());
    await translateRelease(
      input(model, { genericLine: { source: "Bug fixes.", target: undefined } }),
    );
    expect(block(model.calls[0]?.prompt ?? "", "fixed_lines")).toEqual([
      { line: "Bug fixes.", replacement: null },
      { line: SECURITY, replacement: FR_SECURITY },
    ]);
  });

  it("ignores keys, ids and field names it did not send", async () => {
    const model = fakeModel(
      translator((reply) => ({
        texts: [...reply.texts, { key: "text-9", text: "x" }, { key: "../x", text: "x" }],
        items: [...reply.items, { id: "item-9", title: "Other", summary: "" }],
        images: reply.images.map((image) => ({
          key: image.key,
          fields: [...image.fields, { name: "template", value: "../evil.tsx" }],
        })),
      })),
    );
    const result = await translateRelease(input(model));
    expect(Object.keys(result.texts)).toEqual(["changelog.md", "social/x.md"]);
    expect(result.items.map((item) => item.id)).toEqual(["item-1"]);
    expect(result.images["images/feature-card-x.json"]).toEqual({ title: "FR Streak levels" });
  });

  it("leaves out a text the model never sends and keeps an item's own words", async () => {
    const translate = translator();
    // Every reply, rewrites included, lacks the second text and the item.
    const model = fakeModel((req) => {
      const { object } = translate(req) as { object: Required<Reply> };
      return {
        object: { ...object, texts: object.texts.filter((t) => t.key === "text-1"), items: [] },
      };
    });
    const result = await translateRelease(input(model));
    expect(model.calls).toHaveLength(3);
    expect(Object.keys(result.texts)).toEqual(["changelog.md"]);
    expect(result.items).toEqual([
      { id: "item-1", title: "Streak levels", summary: "Keep a habit going." },
    ]);
    expect(result.warnings.join("\n")).toMatch(/fr\/social\/x\.md was left out/);
    expect(result.warnings.join("\n")).toMatch(/keeps its en words/);
  });

  it("reports a failed first call and translates nothing", async () => {
    const model = fakeModel(() => {
      throw new Error("provider down");
    });
    const result = await translateRelease(input(model));
    expect(result.failed).toMatch(/failed during write/);
    expect(result.texts).toEqual({});
  });

  it("makes no call once the token budget is spent", async () => {
    const model = fakeModel(translator());
    const budget = new TokenBudget(0);
    const result = await translateRelease({ ...input(model), session: session(model, budget) });
    expect(model.calls).toHaveLength(0);
    expect(result.failed).toMatch(/budget/i);
  });
});
