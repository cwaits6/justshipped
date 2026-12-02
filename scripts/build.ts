// SPDX-License-Identifier: Apache-2.0
// Packaging layer (Bun-only by design). `--compile [target]` builds a single-file executable.
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { sha256sums } from "./checksums";

/** Every platform a release carries an executable for (`--compile all`). */
const TARGETS = [
  "bun-linux-x64",
  "bun-linux-arm64",
  "bun-darwin-x64",
  "bun-darwin-arm64",
  "bun-windows-x64",
];

const compileIdx = process.argv.indexOf("--compile");

/** Builds one executable and returns its path. Bun adds `.exe` to Windows outfiles itself. */
function compile(target: string): string {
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
  const built = target.includes("windows") ? `${outfile}.exe` : outfile;
  console.log(`built ${built}`);
  return built;
}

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
  const arg = process.argv[compileIdx + 1] ?? "bun";
  if (arg === "all") {
    // Removed first so a failed build never leaves sums that describe an older set of files.
    rmSync("dist/SHA256SUMS", { force: true });
    const built = TARGETS.map(compile);
    writeFileSync("dist/SHA256SUMS", sha256sums(built));
    console.log("wrote dist/SHA256SUMS");
  } else {
    compile(arg);
  }
}
