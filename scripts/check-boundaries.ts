// SPDX-License-Identifier: Apache-2.0
// The core, SDK, and plugins must run on Node too. Bun-only code belongs in the CLI packaging layer.
// Also checks every source file starts with an SPDX header.
import { readFileSync } from "node:fs";
import { Glob, Transpiler } from "bun";

const RUNTIME_AGNOSTIC = [
  "packages/cli/src",
  "packages/core/src",
  "packages/sdk/src",
  "packages/studio-server/src",
  "packages/widget/src",
  "plugins",
];
/**
 * Code with the text of every string and template literal blanked, keeping the code inside
 * `${}`, so only executable code is searched. Expects transpiled output (no comments).
 */
function codeOnly(code: string): string {
  let out = "";
  // Each open template, with the brace depth of its current `${}` (or -1 in its text).
  const templates: number[] = [];
  let quote: string | undefined;
  for (let i = 0; i < code.length; i++) {
    const c = code[i] as string;
    const inTemplateText = templates.length > 0 && templates[templates.length - 1] === -1;
    if (quote !== undefined || inTemplateText) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (quote !== undefined && c === quote) {
        quote = undefined;
        out += c;
      } else if (inTemplateText && c === "`") {
        templates.pop();
        out += c;
      } else if (inTemplateText && c === "$" && code[i + 1] === "{") {
        templates[templates.length - 1] = 0;
        out += "${";
        i++;
      }
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    else if (c === "`") templates.push(-1);
    else if (templates.length > 0 && (c === "{" || c === "}")) {
      const depth = templates.pop() as number;
      // Closing the `${}` itself returns to the template's text.
      templates.push(c === "{" ? depth + 1 : depth === 0 ? -1 : depth - 1);
    }
    out += c;
  }
  return out;
}

/** Bun-only uses in executable code: imports of `bun` or `bun:*`, and the `Bun` global. */
function bunUses(file: string, text: string): string[] {
  const transpiler = new Transpiler({ loader: file.endsWith(".tsx") ? "tsx" : "ts" });
  const uses = transpiler
    .scanImports(text)
    .filter(({ path }) => path === "bun" || path.startsWith("bun:"))
    .map(({ path, kind }) => `${kind} "${path}"`);
  // Transpiling drops comments and types; what is left outside literal text is code.
  const code = codeOnly(transpiler.transformSync(text));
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
