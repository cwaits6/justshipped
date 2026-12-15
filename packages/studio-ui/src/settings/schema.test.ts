// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "vitest";
import { TICKETS_SCHEMA } from "../testing/fixtures.js";
import { diff, fieldsOf, validate } from "./schema.js";

test("names the kind of each field, and requires only what has no default", () => {
  const fields = fieldsOf(TICKETS_SCHEMA);
  expect(fields.map((field) => [field.key, field.kind, field.required])).toEqual([
    ["project", "string", true],
    ["page_size", "integer", false],
    ["include_drafts", "boolean", false],
    ["state", "enum", false],
    ["labels", "strings", false],
    ["token_env", "env", false],
    ["retry", "object", false],
    ["mapping", "unsupported", false],
  ]);
  expect(fields[0]?.label).toBe("Project");
  expect(fields[5]?.label).toBe("Token env");
});

test("a nullable setting is read as the type it wraps", () => {
  const [field] = fieldsOf({
    type: "object",
    properties: { base_url: { anyOf: [{ type: "string", format: "uri" }, { type: "null" }] } },
  });
  expect(field?.kind).toBe("string");
  expect(field?.schema.format).toBe("uri");
});

test("reports each problem at its dot path", () => {
  const issues = validate(
    TICKETS_SCHEMA,
    {
      page_size: 500,
      state: "merged",
      token_env: "a pasted value",
      retry: { backoff: "slow" },
    },
    "sources.1",
  );
  expect(issues).toEqual([
    { path: "sources.1.project", message: "This is required." },
    { path: "sources.1.page_size", message: "This must be 100 or less." },
    { path: "sources.1.state", message: "Choose one of the options." },
    {
      path: "sources.1.token_env",
      message: "This must be the name of an environment variable, not its value.",
    },
    { path: "sources.1.retry.attempts", message: "This is required." },
  ]);
  expect(validate(TICKETS_SCHEMA, { project: "pebble" })).toEqual([]);
});

test("checks the longest a text may be", () => {
  const schema = { type: "object", properties: { description: { type: "string", maxLength: 12 } } };
  expect(validate(schema, { description: "Tracks habits" })).toEqual([
    { path: "description", message: "This can have at most 12 characters." },
  ]);
  expect(validate(schema, { description: "Habits" })).toEqual([]);
});

test("checks URLs, patterns and whole numbers", () => {
  const schema = {
    type: "object",
    properties: {
      site: { type: "string", format: "uri" },
      color: { type: "string", pattern: "^#[0-9a-f]{6}$" },
      count: { type: "integer", exclusiveMinimum: 0 },
    },
  };
  expect(
    validate(schema, { site: "pebble", color: "mint", count: 1.5 }).map((issue) => issue.path),
  ).toEqual(["site", "color", "count"]);
  expect(validate(schema, { count: 0 })).toEqual([
    { path: "count", message: "This must be more than 0." },
  ]);
  expect(validate(schema, { site: "https://pebble.example.com", color: "#3ee08f" })).toEqual([]);
});

test("a patch holds changed leaves, null for removed keys, and changed lists whole", () => {
  const before = {
    app: { name: "Pebble", site: "https://pebble.example.com", audiences: ["public"] },
    voice: { tone: "warm", rules: [] },
    sources: [{ plugin: "git" }],
    model: { base_url: null },
  };
  expect(diff(before, structuredClone(before))).toBeUndefined();
  expect(
    diff(before, {
      app: { name: "Pebble", audiences: ["public", "team"] },
      voice: { tone: "plain", rules: [] },
      sources: [{ plugin: "git", paths: ["app/"] }],
      model: {},
      brand: { colors: { accent: "#3ee08f" } },
    }),
  ).toEqual({
    app: { site: null, audiences: ["public", "team"] },
    voice: { tone: "plain" },
    sources: [{ plugin: "git", paths: ["app/"] }],
    brand: { colors: { accent: "#3ee08f" } },
  });
});
