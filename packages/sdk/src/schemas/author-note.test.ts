// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { Config } from "./config";
import { CollectedChange } from "./release";

describe("rules.author_note", () => {
  const parse = (fields: Record<string, unknown>) =>
    Config.safeParse({ rules: { author_note: fields } });

  it("is on by default, with the default names, skip words and cap", () => {
    expect(Config.parse({}).rules.author_note).toEqual({
      enabled: true,
      headings: ["Release note", "Release notes"],
      skip_words: ["none", "internal", "n/a", "skip"],
      skip_as: "internal",
      max_length: 600,
    });
    expect(Config.parse({ rules: {} }).rules.author_note.enabled).toBe(true);
  });

  it.each([
    [{ enabled: false }],
    [{ enabled: true }],
    [{ headings: ["Changelog"] }],
    [{ skip_words: [] }],
    [{ skip_words: ["no-notes"] }],
    [{ skip_as: "internal" }],
    [{ skip_as: "excluded" }],
    [{ max_length: 50 }],
    [{ max_length: 4000 }],
  ])("accepts %j and keeps the other defaults", (fields) => {
    const result = parse(fields);
    expect(result.success).toBe(true);
    expect(result.data?.rules.author_note).toMatchObject(fields);
    expect(Object.keys(result.data?.rules.author_note ?? {})).toHaveLength(5);
  });

  it.each([
    ["headings", { headings: [] }],
    ["headings", { headings: ["  "] }],
    ["headings", { headings: ["x".repeat(81)] }],
    ["skip_words", { skip_words: [""] }],
    ["skip_as", { skip_as: "public" }],
    ["max_length", { max_length: 49 }],
    ["max_length", { max_length: 4001 }],
    ["max_length", { max_length: 99.5 }],
    ["enabled", { enabled: "yes" }],
  ])("rejects a bad %s: %j", (key, fields) => {
    const result = parse(fields);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path.slice(0, 3)).toEqual(["rules", "author_note", key]);
  });

  it("trims a heading and a skip word", () => {
    const result = parse({ headings: ["  Release note "], skip_words: [" none "] });
    expect(result.data?.rules.author_note).toMatchObject({
      headings: ["Release note"],
      skip_words: ["none"],
    });
  });
});

describe("CollectedChange.note", () => {
  const change = (note: unknown) =>
    CollectedChange.safeParse({ id: "pr:github:12", source: "github", title: "feat: x", note });

  it("is a text or a skip word, and nothing else", () => {
    expect(change({ text: "Reminders are here." }).success).toBe(true);
    expect(change({ skip: "none" }).success).toBe(true);
    expect(change(undefined).data?.note).toBeUndefined();
    expect(change({ text: "" }).success).toBe(false);
    expect(change({ text: "x".repeat(4001) }).success).toBe(false);
    expect(change({ text: "Reminders.", skip: "none" }).success).toBe(false);
    expect(change({ text: "Reminders.", html: "<b>x</b>" }).success).toBe(false);
    expect(change("Reminders.").success).toBe(false);
  });
});
