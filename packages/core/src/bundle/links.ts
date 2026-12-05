// SPDX-License-Identifier: Apache-2.0
// The one check for "does this bundle path pass through a symlink". Each entry from the bundle
// folder down to the file is looked at with `lstat`; realpaths are never compared. Bun's
// `realpath` on macOS can answer with another hard link's name for a file, and a target's
// public copy of the bundle (`withPublicBundle`) is hard-linked to the bundle, so a realpath
// comparison refused files that pass through no link at all (#160).
import { lstat, readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { safeJoin, shownPath } from "./paths";

export interface LinkCheckOptions {
  /**
   * Stop quietly at an entry that does not exist yet (or at a file where a folder would be),
   * for a path about to be written: nothing past it can be a link. Otherwise the file system's
   * error is thrown, as a read would throw it.
   */
  missingOk?: boolean;
}

/**
 * Whether any entry on the way from the bundle folder `dir` to `rel`, the file included, is a
 * symbolic link. `rel` is joined with `safeJoin`, so a path outside the bundle is refused
 * first. The bundle folder itself is not judged: callers that refuse a linked bundle folder
 * use `refuseLinkedFolder`.
 */
export async function linkOnBundlePath(
  dir: string,
  rel: string,
  options: LinkCheckOptions = {},
): Promise<boolean> {
  const root = resolve(dir);
  const path = safeJoin(root, rel);
  let at = root;
  for (const segment of relative(root, path).split(sep)) {
    at = join(at, segment);
    try {
      if ((await lstat(at)).isSymbolicLink()) return true;
    } catch (error) {
      if (options.missingOk === true && isMissing(error)) return false;
      throw error;
    }
  }
  return false;
}

/**
 * The absolute path of the bundle file `rel` in `dir`, refused when it lies outside the bundle
 * or when it, or any folder on the way to it, is a symbolic link.
 */
export async function insideBundle(dir: string, rel: string): Promise<string> {
  if (await linkOnBundlePath(dir, rel)) {
    throw new Error(`Refusing the bundle file ${shownPath(rel)}: it passes through a symlink`);
  }
  return safeJoin(resolve(dir), rel);
}

/** A bundle file's bytes, refused as `insideBundle` refuses its path. */
export async function readInsideBundle(dir: string, rel: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await readFile(await insideBundle(dir, rel)));
}

function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}
