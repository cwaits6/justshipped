// SPDX-License-Identifier: Apache-2.0
// Writes the generated tables of docs/config.md from the config JSON Schema. `--check` fails
// when they are stale or when a top-level config key has no table or more than one.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type JsonSchema, updateDoc } from "./config-docs";

const root = join(import.meta.dir, "..");
const docPath = join(root, "docs/config.md");
const schema = JSON.parse(
  readFileSync(join(root, "packages/sdk/schemas/config.schema.json"), "utf8"),
) as JsonSchema;

const current = readFileSync(docPath, "utf8");
const { text, missing, unknown, duplicate } = updateDoc(current, schema);

for (const key of missing) console.error(`docs/config.md has no generated block for "${key}"`);
for (const key of unknown) console.error(`docs/config.md has a block for unknown key "${key}"`);
for (const key of duplicate) console.error(`docs/config.md has more than one block for "${key}"`);
if (missing.length > 0 || unknown.length > 0 || duplicate.length > 0) process.exit(1);

if (process.argv.includes("--check")) {
  if (text !== current) {
    console.error("stale: docs/config.md");
    console.error('Run "bun run gen:schemas" and commit the result.');
    process.exit(1);
  }
} else if (text !== current) {
  writeFileSync(docPath, text);
  console.log("wrote docs/config.md");
}
