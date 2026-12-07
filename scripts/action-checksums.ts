// SPDX-License-Identifier: Apache-2.0
// Records a release's executable checksums in the action, so the commit a workflow pins
// also fixes which executable action/install.sh accepts:
//
//   bun scripts/action-checksums.ts <version> <path to the release's SHA256SUMS>
//
// writes action/checksums/<version>.sha256. Run by the pin workflow after each release.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The executables install.sh can install; each must have exactly one checksum. */
export const ACTION_ASSETS = [
  "justshipped-darwin-arm64",
  "justshipped-darwin-x64",
  "justshipped-linux-arm64",
  "justshipped-linux-x64",
  "justshipped-windows-x64.exe",
] as const;

/**
 * The action's checksum file for a release, from the release's SHA256SUMS: one
 * `<hex>  <asset>` line per executable, sorted. Throws unless every executable is listed once
 * with a valid digest and nothing else is listed.
 */
export function actionChecksums(sha256sums: string): string {
  const digests = new Map<string, string>();
  for (const line of sha256sums.split("\n")) {
    if (line.trim() === "") continue;
    const match = /^([0-9a-f]{64}) [ *]([^\s/\\]+)\r?$/.exec(line);
    if (!match) throw new Error(`unexpected line in SHA256SUMS: ${JSON.stringify(line)}`);
    const [, hex, name] = match as unknown as [string, string, string];
    if (!(ACTION_ASSETS as readonly string[]).includes(name)) {
      throw new Error(`unexpected file in SHA256SUMS: ${name}`);
    }
    if (digests.has(name)) throw new Error(`${name} is listed more than once in SHA256SUMS`);
    digests.set(name, hex);
  }
  const missing = ACTION_ASSETS.filter((name) => !digests.has(name));
  if (missing.length > 0) throw new Error(`SHA256SUMS has no checksum for ${missing.join(", ")}`);
  return ACTION_ASSETS.map((name) => `${digests.get(name)}  ${name}\n`).join("");
}

if (import.meta.main) {
  const [version, sumsPath] = process.argv.slice(2);
  if (!version || !/^\d+\.\d+\.\d+$/.test(version) || !sumsPath) {
    console.error(
      "Usage: bun scripts/action-checksums.ts <stable version, such as 1.2.3> <SHA256SUMS>",
    );
    process.exit(2);
  }
  const dir = join(ROOT, "action", "checksums");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${version}.sha256`), actionChecksums(readFileSync(sumsPath, "utf8")));
  console.log(`recorded action/checksums/${version}.sha256`);
}
