// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

/** `sha256sum -c` compatible lines (`<hex>  <basename>`), sorted by file name. */
export function sha256sums(files: string[]): string {
  return files
    .map((file) => ({
      name: basename(file),
      hex: createHash("sha256").update(readFileSync(file)).digest("hex"),
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(({ name, hex }) => `${hex}  ${name}\n`)
    .join("");
}
