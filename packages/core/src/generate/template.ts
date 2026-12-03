// SPDX-License-Identifier: Apache-2.0
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { safeJoin } from "../bundle";

export interface ChangelogTemplate {
  /** The file's content, or `undefined` to use the built-in template. */
  template: string | undefined;
  warnings: string[];
}

const FALLBACK = "the built-in changelog template is used.";

/**
 * Reads `outputs.changelog_template`. The path is relative to the repo and confined to it:
 * an absolute path, `..`, or a symlink that leads outside is refused without being read.
 */
export async function readChangelogTemplate(
  cwd: string,
  path: string | undefined,
): Promise<ChangelogTemplate> {
  if (path === undefined) return { template: undefined, warnings: [] };
  const refuse = (why: string): ChangelogTemplate => ({
    template: undefined,
    warnings: [`outputs.changelog_template ${why}; ${FALLBACK}`],
  });
  let file: string;
  try {
    file = safeJoin(cwd, path);
  } catch {
    return refuse("must be a relative path inside the repo");
  }
  try {
    const root = await realpath(cwd);
    const real = await realpath(file);
    const fromRoot = relative(root, real);
    if (fromRoot === "" || fromRoot.split(sep)[0] === ".." || isAbsolute(fromRoot)) {
      return refuse("is a symlink, or under one, that leads outside the repo");
    }
    return { template: await readFile(real, "utf8"), warnings: [] };
  } catch {
    return refuse("could not be read");
  }
}
