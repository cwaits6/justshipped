// SPDX-License-Identifier: Apache-2.0
// The part of JSON Schema the settings forms understand. Anything else is shown as a
// setting to edit in the config file.
import type { FieldIssue } from "../api.js";

export interface JsonSchema {
  type?: string | string[];
  title?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  enum?: unknown[];
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  pattern?: string;
  format?: string;
}

export type FieldKind =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "enum"
  | "strings"
  | "object"
  | "env"
  | "unsupported";

export interface Field {
  key: string;
  label: string;
  kind: FieldKind;
  /** Must be given: listed as required and with no default to fall back on. */
  required: boolean;
  schema: JsonSchema;
  options?: string[];
  fields?: Field[];
}

export type Plain = Record<string, unknown>;

export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function isPlain(value: unknown): value is Plain {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `X | null` is treated as `X`: a form leaves an unset setting out instead of writing null. */
function unwrap(schema: JsonSchema): JsonSchema {
  if (!schema.anyOf) return schema;
  const rest = schema.anyOf.filter((option) => option.type !== "null");
  const [only] = rest;
  if (rest.length !== 1 || only === undefined) return schema;
  const { anyOf: _anyOf, ...outer } = schema;
  return { ...outer, ...only };
}

function labelOf(key: string, schema: JsonSchema): string {
  if (schema.title) return schema.title;
  const words = key.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function kindOf(key: string, schema: JsonSchema): FieldKind {
  const type = Array.isArray(schema.type) ? undefined : schema.type;
  if (schema.enum) {
    return schema.enum.every((option) => typeof option === "string") ? "enum" : "unsupported";
  }
  if (type === "string") return key.endsWith("_env") ? "env" : "string";
  if (type === "number" || type === "integer" || type === "boolean") return type;
  if (type === "array")
    return unwrap(schema.items ?? {}).type === "string" ? "strings" : "unsupported";
  if (type === "object" && schema.properties) return "object";
  return "unsupported";
}

/** The fields of an object schema, in the order the schema lists them. */
export function fieldsOf(schema: JsonSchema | undefined): Field[] {
  if (!schema?.properties) return [];
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties).map(([key, raw]) => {
    const property = unwrap(raw);
    const kind = kindOf(key, property);
    return {
      key,
      label: labelOf(key, property),
      kind,
      required: required.has(key) && property.default === undefined,
      schema: property,
      ...(kind === "enum" ? { options: property.enum as string[] } : {}),
      ...(kind === "object" ? { fields: fieldsOf(property) } : {}),
    };
  });
}

function isUrl(value: string): boolean {
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}

function problemWith(field: Field, value: unknown): string | undefined {
  const { schema } = field;
  switch (field.kind) {
    case "string":
    case "env": {
      if (typeof value !== "string") return "This must be text.";
      if (field.kind === "env" && !ENV_NAME.test(value)) {
        return "This must be the name of an environment variable, not its value.";
      }
      if (schema.minLength !== undefined && value.length < schema.minLength) {
        return schema.minLength === 1
          ? "This cannot be empty."
          : `This needs at least ${schema.minLength} characters.`;
      }
      if (schema.maxLength !== undefined && value.length > schema.maxLength) {
        return `This can have at most ${schema.maxLength} characters.`;
      }
      if (schema.format === "uri" && !isUrl(value)) return "This must be a full URL.";
      if (schema.pattern !== undefined) {
        let pattern: RegExp | undefined;
        try {
          // The pattern is from the settings schema of a plugin the person installed, which
          // already runs as code on their machine. It is never built from collected text, and
          // it is only tested against what the person types into their own form.
          // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
          pattern = new RegExp(schema.pattern);
        } catch {
          // A pattern this engine cannot read is left for the server to check.
        }
        if (pattern && !pattern.test(value)) return "This is not in the expected format.";
      }
      return undefined;
    }
    case "number":
    case "integer": {
      if (typeof value !== "number" || Number.isNaN(value)) return "This must be a number.";
      if (field.kind === "integer" && !Number.isInteger(value))
        return "This must be a whole number.";
      if (schema.minimum !== undefined && value < schema.minimum) {
        return `This must be ${schema.minimum} or more.`;
      }
      if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
        return `This must be more than ${schema.exclusiveMinimum}.`;
      }
      if (schema.maximum !== undefined && value > schema.maximum) {
        return `This must be ${schema.maximum} or less.`;
      }
      return undefined;
    }
    case "boolean":
      return typeof value === "boolean" ? undefined : "This must be on or off.";
    case "enum":
      return field.options?.includes(value as string) ? undefined : "Choose one of the options.";
    case "strings": {
      if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
        return "This must be a list of text lines.";
      }
      if (schema.minItems !== undefined && value.length < schema.minItems) {
        return schema.minItems === 1
          ? "This needs at least one line."
          : `This needs at least ${schema.minItems} lines.`;
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

/** Checks `value` against an object schema. Each issue's path is `prefix` plus the setting's dot path. */
export function validate(
  schema: JsonSchema | undefined,
  value: unknown,
  prefix = "",
): FieldIssue[] {
  const issues: FieldIssue[] = [];
  const object = isPlain(value) ? value : {};
  for (const field of fieldsOf(schema)) {
    const path = prefix === "" ? field.key : `${prefix}.${field.key}`;
    const current = object[field.key];
    if (current === undefined || current === null) {
      if (field.required) issues.push({ path, message: "This is required." });
      continue;
    }
    if (field.kind === "object") {
      issues.push(...validate(field.schema, current, path));
      continue;
    }
    const message = problemWith(field, current);
    if (message !== undefined) issues.push({ path, message });
  }
  return issues;
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((entry, index) => same(entry, b[index]));
  }
  if (isPlain(a) && isPlain(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) => same(a[key], b[key]));
  }
  return false;
}

/**
 * What to send so `before` becomes `after`: changed leaves only, `null` for a removed key, and
 * a changed array whole. `undefined` when nothing changed. Values the server filled in (defaults,
 * inferred values) are never sent back, so they are not written to the config file.
 */
export function diff(before: unknown, after: unknown): unknown {
  if (isPlain(before) && isPlain(after)) {
    const patch: Plain = {};
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (after[key] === undefined) {
        if (before[key] !== undefined && before[key] !== null) patch[key] = null;
        continue;
      }
      const change = diff(before[key], after[key]);
      if (change !== undefined) patch[key] = change;
    }
    return Object.keys(patch).length === 0 ? undefined : patch;
  }
  return same(before, after) ? undefined : after;
}

/** The id of the control for the setting at `path`. */
export function fieldId(path: string): string {
  return `setting-${path.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}
