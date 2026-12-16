// SPDX-License-Identifier: Apache-2.0
// The live smoke test: runs each target not yet run against its live service once, through
// its normal publish path, with a Pebble fixture labelled as a test. Opt-in only, from
// .github/workflows/live-smoke.yml; never part of `bun run test` or `bun run verify`.
//
//   bun --conditions=source scripts/live-smoke.ts --target all
//   bun --conditions=source scripts/live-smoke.ts --target resend
import { appendFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { TARGETS } from "../packages/cli/src/registry";
import { masker, runSmoke, secretNames, summaryTable } from "./live-smoke-lib";
import { SMOKE_TARGETS } from "./live-smoke-targets";

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: { target: { type: "string", default: "all" } },
  strict: true,
});
const only = values.target ?? "all";
if (only !== "all" && !SMOKE_TARGETS.some((spec) => spec.id === only)) {
  console.error(`live-smoke: no smoke test named ${JSON.stringify(only)}`);
  process.exit(2);
}

const env = (name: string): string | undefined => Bun.env[name];
const results = await runSmoke({
  specs: SMOKE_TARGETS,
  plugins: TARGETS,
  only,
  env,
  fetch: globalThis.fetch,
  now: () => new Date(),
  log: (line) => console.log(line),
});

const secrets = TARGETS.filter((plugin) => SMOKE_TARGETS.some((s) => s.id === plugin.id)).flatMap(
  secretNames,
);
const table = summaryTable(results, masker(env, secrets));
console.log(`\n${table}`);
const summary = Bun.env.GITHUB_STEP_SUMMARY;
if (summary) await appendFile(summary, table);
process.exit(results.some((result) => result.status === "failed") ? 1 : 0);
