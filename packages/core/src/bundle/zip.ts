// SPDX-License-Identifier: Apache-2.0
import { lstat, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { zipSync } from "fflate";
import { refuseLinkedFolder } from "./bundle";
import { shownPath } from "./paths";

/** The names `writeBundle` gives its `release.json` temp files. */
const TEMP_FILE = /^\.release\.json\..*\.tmp$/;
/** `reviews.json` and the temp files it is written through. */
const REVIEWS = /^reviews\.json(?:\..*\.tmp)?$/;

// The zip format stores local time and fflate reads the Date's local fields, so a date
// built from local fields gives the same bytes in every time zone. 1980 is the format's
// earliest year.
const FIXED_TIME = new Date(1980, 0, 1, 0, 0, 0);

/**
 * The whole bundle folder as a zip, byte-identical for identical contents: entries are
 * sorted by code unit and carry a fixed timestamp. A symlink anywhere in the folder is
 * refused, as `writeBundle` refuses them: it could carry a file from outside the bundle
 * into a public release asset.
 */
export async function zipBundle(dir: string): Promise<Uint8Array> {
  const root = resolve(dir);
  // Every folder from the working directory down, as `writeBundle` checks them.
  await refuseLinkedFolder(dir);
  if ((await lstat(root)).isSymbolicLink()) {
    throw new Error(`Refusing bundle ${dir}: it is a symlink`);
  }
  const files = new Map<string, Uint8Array>();
  await walk(root, "", files);
  const sorted: Record<string, Uint8Array> = {};
  for (const key of [...files.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    sorted[key] = files.get(key) as Uint8Array;
  }
  return zipSync(sorted, { level: 6, mtime: FIXED_TIME });
}

async function walk(root: string, prefix: string, files: Map<string, Uint8Array>): Promise<void> {
  const entries = await readdir(prefix === "" ? root : join(root, prefix), {
    withFileTypes: true,
  });
  for (const entry of entries) {
    const key = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isSymbolicLink()) throw new Error(`Refusing ${shownPath(key)}: it is a symlink`);
    if (entry.isDirectory()) {
      await walk(root, key, files);
    } else if (entry.isFile()) {
      if (prefix === "" && TEMP_FILE.test(entry.name)) continue;
      // The team's comments and approvals stay with the bundle, never in a zip that is shared.
      if (prefix === "" && REVIEWS.test(entry.name)) continue;
      // Assigning `__proto__` on a plain object (here and in fflate) sets its prototype, so
      // the file would be lost or the zip filled with junk; `writeBundle` refuses the name too.
      if (key === "__proto__") throw new Error(`${shownPath(key)} is not a usable file name`);
      files.set(key, new Uint8Array(await readFile(join(root, key))));
    }
  }
}
