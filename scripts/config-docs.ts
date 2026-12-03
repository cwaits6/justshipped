// SPDX-License-Identifier: Apache-2.0
// Renders the config reference tables of docs/config.md from the config JSON Schema.

export interface JsonSchema {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  enum?: unknown[];
  default?: unknown;
  format?: string;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  minLength?: number;
  minItems?: number;
  additionalProperties?: JsonSchema | boolean;
}

export interface Row {
  key: string;
  type: string;
  default: string;
  allowed: string;
}

const code = (text: string) => `\`${text}\``;

function typeOf(schema: JsonSchema): string {
  if (schema.anyOf) return schema.anyOf.map(typeOf).join(" or ");
  if (schema.type === "array") return `list of ${schema.items ? typeOf(schema.items) : "any"}`;
  if (schema.type === "object" && !schema.properties && schema.additionalProperties) {
    const values = schema.additionalProperties === true ? {} : schema.additionalProperties;
    return `map of string to ${typeOf(values)}`;
  }
  return schema.type ?? "any";
}

/** A bound at the edge of the safe integers only says "an integer", so it is not a limit worth printing. */
const bound = (value: number | undefined) =>
  value !== undefined && Math.abs(value) < Number.MAX_SAFE_INTEGER ? value : undefined;

function boundsOf(schema: JsonSchema): string {
  const minimum = bound(schema.minimum);
  const maximum = bound(schema.maximum);
  if (minimum !== undefined && maximum !== undefined) return `${minimum} to ${maximum}`;
  const exclusiveMinimum = bound(schema.exclusiveMinimum);
  const exclusiveMaximum = bound(schema.exclusiveMaximum);
  const parts: string[] = [];
  if (minimum !== undefined) parts.push(`at least ${minimum}`);
  else if (exclusiveMinimum !== undefined) parts.push(`more than ${exclusiveMinimum}`);
  if (maximum !== undefined) parts.push(`at most ${maximum}`);
  else if (exclusiveMaximum !== undefined) parts.push(`less than ${exclusiveMaximum}`);
  return parts.join(", ");
}

function allowedOf(schema: JsonSchema, required: boolean): string {
  const value = schema.anyOf?.find((option) => option.type !== "null") ?? schema;
  const scalar = value.type === "array" && value.items ? value.items : value;
  const parts: string[] = [];
  if (required) parts.push("required");
  if (scalar.enum) parts.push(scalar.enum.map((entry) => code(String(entry))).join(", "));
  if (scalar.format === "uri") parts.push("a URL");
  if (scalar.pattern) parts.push(`matches ${code(scalar.pattern)}`);
  const bounds = boundsOf(scalar);
  if (bounds) parts.push(bounds);
  if (scalar.minLength === 1) parts.push("not empty");
  else if (scalar.minLength !== undefined) parts.push(`at least ${scalar.minLength} characters`);
  if (value.minItems !== undefined) parts.push(`at least ${value.minItems}`);
  if (scalar.type === "object" && scalar.properties && scalar.additionalProperties) {
    parts.push("plus the plugin's own settings");
  }
  return parts.join("; ");
}

function defaultOf(schema: JsonSchema): string {
  if (schema.default === undefined) return "";
  // An object's default is spelled out by the rows of its own keys.
  if (schema.type === "object" && schema.properties) return "";
  return code(JSON.stringify(schema.default));
}

/** One row for the key itself, then one for every key below it, depth first. */
export function configRows(key: string, schema: JsonSchema, required = false): Row[] {
  const rows: Row[] = [
    { key, type: typeOf(schema), default: defaultOf(schema), allowed: allowedOf(schema, required) },
  ];
  const [holder, prefix] =
    schema.type === "array" && schema.items ? [schema.items, `${key}[]`] : [schema, key];
  for (const [name, child] of Object.entries(holder.properties ?? {})) {
    rows.push(...configRows(`${prefix}.${name}`, child, holder.required?.includes(name) === true));
  }
  return rows;
}

const cell = (text: string) => text.replaceAll("|", "\\|");

export function renderTable(key: string, schema: JsonSchema): string {
  const lines = ["| Key | Type | Default | Allowed |", "| --- | --- | --- | --- |"];
  for (const row of configRows(key, schema)) {
    lines.push(
      `| ${[code(row.key), row.type, row.default, row.allowed].map(cell).join(" | ")} |`.replace(
        / +\|/g,
        " |",
      ),
    );
  }
  return lines.join("\n");
}

const start = (key: string) => `<!-- generated:${key}:start -->`;
const end = (key: string) => `<!-- generated:${key}:end -->`;

/**
 * The document with each `<!-- generated:<key>:start -->` block replaced by that key's table.
 * `missing` names the top-level schema keys with no block, `unknown` the blocks with no key,
 * and `duplicate` the keys with more than one block, which are left as they are.
 */
export function updateDoc(
  doc: string,
  schema: JsonSchema,
): { text: string; missing: string[]; unknown: string[]; duplicate: string[] } {
  const properties = schema.properties ?? {};
  const missing: string[] = [];
  const duplicate: string[] = [];
  let text = doc;
  for (const [key, child] of Object.entries(properties)) {
    if (doc.split(start(key)).length > 2 || doc.split(end(key)).length > 2) {
      duplicate.push(key);
      continue;
    }
    const from = text.indexOf(start(key));
    const to = text.indexOf(end(key));
    if (from < 0 || to < from) {
      missing.push(key);
      continue;
    }
    text = `${text.slice(0, from)}${start(key)}\n${renderTable(key, child)}\n${text.slice(to)}`;
  }
  const unknown = [...doc.matchAll(/<!-- generated:([^:]+):start -->/g)]
    .map((match) => match[1] as string)
    .filter((key) => !(key in properties));
  return { text, missing, unknown, duplicate };
}
