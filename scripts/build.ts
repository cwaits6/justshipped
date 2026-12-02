// SPDX-License-Identifier: Apache-2.0
// Packaging layer (Bun-only by design). `--compile [target]` builds a single-file executable.
import { chmodSync } from "node:fs";

const compileIdx = process.argv.indexOf("--compile");

/** The published SDK: JavaScript for Node consumers plus .d.ts declarations. */
async function buildSdk(): Promise<void> {
  const result = await Bun.build({
    entrypoints: ["packages/sdk/src/index.ts"],
    outdir: "packages/sdk/dist",
    target: "node",
    format: "esm",
    external: ["zod"],
    conditions: ["source"],
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
  const tsc = Bun.spawnSync(["bunx", "tsc", "-p", "packages/sdk/tsconfig.build.json"], {
    stdout: "inherit",
    stderr: "inherit",
  });
  if (tsc.exitCode !== 0) process.exit(tsc.exitCode ?? 1);
  console.log("built packages/sdk/dist (JS + declarations)");
}

if (compileIdx === -1) {
  await buildSdk();
  const result = await Bun.build({
    entrypoints: ["packages/cli/src/main.ts"],
    outdir: "packages/cli/dist",
    naming: "justshipped.js",
    target: "node",
    format: "esm",
    minify: false,
    conditions: ["source"],
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
  chmodSync("packages/cli/dist/justshipped.js", 0o755);
  console.log("built packages/cli/dist/justshipped.js (Node)");
} else {
  const target = process.argv[compileIdx + 1] ?? "bun";
  const outfile = `dist/justshipped-${target.replace(/^bun-/, "")}`;
  const proc = Bun.spawnSync(
    [
      "bun",
      "build",
      "packages/cli/src/main.ts",
      "--compile",
      "--minify",
      "--conditions=source",
      `--target=${target}`,
      `--outfile=${outfile}`,
    ],
    { stdout: "inherit", stderr: "inherit" },
  );
  if (proc.exitCode !== 0) process.exit(proc.exitCode ?? 1);
  console.log(`built ${outfile}`);
}
