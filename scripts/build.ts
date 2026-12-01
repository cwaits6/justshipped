// SPDX-License-Identifier: Apache-2.0
// Packaging layer (Bun-only by design). `--compile [target]` builds a single-file executable.
import { chmodSync } from "node:fs";

const compileIdx = process.argv.indexOf("--compile");
if (compileIdx === -1) {
  const result = await Bun.build({
    entrypoints: ["packages/cli/src/main.ts"],
    outdir: "packages/cli/dist",
    naming: "justshipped.js",
    target: "node",
    format: "esm",
    minify: false,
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
      `--target=${target}`,
      `--outfile=${outfile}`,
    ],
    { stdout: "inherit", stderr: "inherit" },
  );
  if (proc.exitCode !== 0) process.exit(proc.exitCode ?? 1);
  console.log(`built ${outfile}`);
}
