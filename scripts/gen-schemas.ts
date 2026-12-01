// SPDX-License-Identifier: Apache-2.0
// Writes JSON Schema files for the published contracts. `--check` fails if they are stale.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { Config, ExecRequest, ExecResponse, ReleaseBundle } from "../packages/sdk/src/index";

const outDir = join(import.meta.dir, "../packages/sdk/schemas");
const schemas: Record<string, z.ZodType> = {
  "config.schema.json": Config,
  "release.schema.json": ReleaseBundle,
  "exec-request.schema.json": ExecRequest,
  "exec-response.schema.json": ExecResponse,
};

const check = process.argv.includes("--check");
if (!check) mkdirSync(outDir, { recursive: true });
let stale = 0;
for (const [file, schema] of Object.entries(schemas)) {
  const json = `${JSON.stringify(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }), null, 2)}\n`;
  const path = join(outDir, file);
  if (check) {
    let current = "";
    try {
      current = readFileSync(path, "utf8");
    } catch {}
    if (current !== json) {
      console.error(`stale: packages/sdk/schemas/${file}`);
      stale++;
    }
  } else {
    writeFileSync(path, json);
    console.log(`wrote packages/sdk/schemas/${file}`);
  }
}
if (stale) {
  console.error('Run "bun run gen:schemas" and commit the result.');
  process.exit(1);
}
