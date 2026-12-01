// SPDX-License-Identifier: Apache-2.0
// The core, SDK, and plugins must run on Node too. Bun-only code belongs in the CLI packaging layer.
// Also checks every source file starts with an SPDX header.
import { readFileSync } from "node:fs";
import { Glob } from "bun";

const RUNTIME_AGNOSTIC = ["packages/cli/src", "packages/core/src", "packages/sdk/src", "plugins"];
const BUN_ONLY = [
  /from\s+["']bun(?::[^"']*)?["']/,
  /\bimport\s+["']bun(?::[^"']*)?["']/,
  /\bBun\./,
  /import\(\s*["']bun/,
];
const SPDX = "// SPDX-License-Identifier: Apache-2.0";

const problems: string[] = [];
for await (const file of new Glob("{packages,plugins,scripts}/**/*.{ts,tsx}").scan(".")) {
  if (file.includes("node_modules") || file.includes("/dist/")) continue;
  const text = readFileSync(file, "utf8");
  const head = text.startsWith("#!") ? text.split("\n").slice(1).join("\n") : text;
  if (!head.startsWith(SPDX)) problems.push(`${file}: missing "${SPDX}" header`);
  if (RUNTIME_AGNOSTIC.some((dir) => file.startsWith(dir))) {
    for (const pattern of BUN_ONLY) {
      if (pattern.test(text))
        problems.push(`${file}: Bun-only API in runtime-agnostic code (${pattern})`);
    }
  }
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log("boundaries ok");
