// SPDX-License-Identifier: Apache-2.0
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep, win32 } from "node:path";

/**
 * Resolves a path from config or a render job to a real file inside the repository.
 * Throws before the file is read when the path is absolute, climbs out with `..`,
 * or reaches outside through a symlink.
 */
export async function confinedPath(cwd: string, path: string, what: string): Promise<string> {
  const refused = new Error(
    `${what} must be a path inside the repository: ${JSON.stringify(path)}`,
  );
  if (
    path === "" ||
    path.includes("\0") ||
    isAbsolute(path) ||
    win32.isAbsolute(path) ||
    path.split(/[\\/]/).includes("..")
  ) {
    throw refused;
  }
  const root = await realpath(cwd);
  let real: string;
  try {
    real = await realpath(resolve(root, path));
  } catch {
    throw new Error(`${what} not found: ${JSON.stringify(path)}`);
  }
  const rel = relative(root, real);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw refused;
  return real;
}
