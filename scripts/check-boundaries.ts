// SPDX-License-Identifier: Apache-2.0
// The core, SDK, and plugins must run on Node too. Bun-only code belongs in the CLI packaging layer.
// Also checks every source file starts with an SPDX header.
import { readFileSync } from "node:fs";
import { Glob, Transpiler } from "bun";

const RUNTIME_AGNOSTIC = ["packages/cli/src", "packages/core/src", "packages/sdk/src", "plugins"];
// Quoted strings, so a mention of the global inside one is not a use of it. Template
// literals stay: code inside `${}` runs, and over-reporting beats a miss.
const STRINGS = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g;

/** Bun-only uses in executable code: imports of `bun` or `bun:*`, and the `Bun` global. */
function bunUses(file: string, text: string): string[] {
  const transpiler = new Transpiler({ loader: file.endsWith(".tsx") ? "tsx" : "ts" });
  const uses = transpiler
    .scanImports(text)
    .filter(({ path }) => path === "bun" || path.startsWith("bun:"))
    .map(({ path, kind }) => `${kind} "${path}"`);
  // Transpiling drops comments and types; what is left outside strings is code.
  const code = transpiler.transformSync(text).replace(STRINGS, '""');
  if (/\bBun\b/.test(code)) uses.push("the Bun global");
  return uses;
}

const SPDX = "// SPDX-License-Identifier: Apache-2.0";

const problems: string[] = [];
for await (const file of new Glob("{packages,plugins,scripts}/**/*.{ts,tsx}").scan(".")) {
  if (file.includes("node_modules") || file.includes("/dist/")) continue;
  const text = readFileSync(file, "utf8");
  const head = text.startsWith("#!") ? text.split("\n").slice(1).join("\n") : text;
  if (!head.startsWith(SPDX)) problems.push(`${file}: missing "${SPDX}" header`);
  if (RUNTIME_AGNOSTIC.some((dir) => file.startsWith(dir))) {
    for (const use of bunUses(file, head)) {
      problems.push(`${file}: Bun-only API in runtime-agnostic code (${use})`);
    }
  }
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log("boundaries ok");
