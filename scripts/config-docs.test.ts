// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { configRows, type JsonSchema, renderTable, updateDoc } from "./config-docs";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const small: JsonSchema = {
  type: "object",
  properties: {
    app: {
      default: {},
      type: "object",
      properties: {
        name: { type: "string", minLength: 1 },
        level: { default: 2, type: "integer", minimum: 1, maximum: 5 },
        color: { type: "string", pattern: "^(a|b)$" },
        url: { anyOf: [{ type: "string", format: "uri" }, { type: "null" }] },
      },
    },
    sources: {
      default: [{ plugin: "git" }],
      type: "array",
      items: {
        type: "object",
        properties: { plugin: { type: "string", enum: ["git", "exec"] } },
        required: ["plugin"],
        additionalProperties: {},
      },
    },
  },
};

describe("config reference", () => {
  it("lists a key, then every key below it", () => {
    expect(configRows("app", small.properties?.app as JsonSchema)).toEqual([
      { key: "app", type: "object", default: "", allowed: "" },
      { key: "app.name", type: "string", default: "", allowed: "not empty" },
      { key: "app.level", type: "integer", default: "`2`", allowed: "1 to 5" },
      { key: "app.color", type: "string", default: "", allowed: "matches `^(a|b)$`" },
      { key: "app.url", type: "string or null", default: "", allowed: "a URL" },
    ]);
    expect(configRows("sources", small.properties?.sources as JsonSchema)).toEqual([
      {
        key: "sources",
        type: "list of object",
        default: '`[{"plugin":"git"}]`',
        allowed: "plus the plugin's own settings",
      },
      { key: "sources[].plugin", type: "string", default: "", allowed: "required; `git`, `exec`" },
    ]);
  });

  it("prints every numeric bound a key declares", () => {
    const limits: JsonSchema = {
      type: "object",
      properties: {
        floor: { type: "integer", minimum: 1 },
        ceiling: { type: "integer", maximum: 9 },
        above: { type: "number", exclusiveMinimum: 0 },
        below: { type: "number", exclusiveMaximum: 1 },
        between: { type: "number", exclusiveMinimum: 0, maximum: 9 },
        whole: { type: "integer", exclusiveMinimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      },
    };
    expect(configRows("limits", limits).map((row) => row.allowed)).toEqual([
      "",
      "at least 1",
      "at most 9",
      "more than 0",
      "less than 1",
      "more than 0, at most 9",
      "more than 0",
    ]);
  });

  it("escapes a pipe inside a table cell", () => {
    expect(renderTable("app", small.properties?.app as JsonSchema)).toContain(
      "| `app.color` | string | | matches `^(a\\|b)$` |",
    );
  });

  it("replaces each marked block and reports keys without one", () => {
    const doc = [
      "# Config",
      "<!-- generated:app:start -->",
      "old",
      "<!-- generated:app:end -->",
      "<!-- generated:gone:start -->",
      "<!-- generated:gone:end -->",
      "",
    ].join("\n");
    const { text, missing, unknown } = updateDoc(doc, small);
    expect(missing).toEqual(["sources"]);
    expect(unknown).toEqual(["gone"]);
    expect(text).not.toContain("old");
    expect(text).toContain("| `app.name` | string | | not empty |");
    // A second pass changes nothing.
    expect(updateDoc(text, small).text).toBe(text);
  });

  it("reports a key with two blocks and leaves both alone", () => {
    const block = ["<!-- generated:app:start -->", "old", "<!-- generated:app:end -->"];
    const doc = ["# Config", ...block, ...block, ""].join("\n");
    const { text, duplicate } = updateDoc(doc, small);
    expect(duplicate).toEqual(["app"]);
    expect(text).toBe(doc);
  });

  it("docs/config.md has an up-to-date table for every top-level key", () => {
    const schema = JSON.parse(read("packages/sdk/schemas/config.schema.json")) as JsonSchema;
    const doc = read("docs/config.md");
    expect(updateDoc(doc, schema)).toEqual({ text: doc, missing: [], unknown: [], duplicate: [] });
  });
});
