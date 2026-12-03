// SPDX-License-Identifier: Apache-2.0
import { lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative, sep } from "node:path";
import { safeJoin } from "../bundle";
import type { GitRunner } from "../flow";

/** The same text files `pushBundle` commits; anything else on the branch is left there. */
const TEXT_EXTENSIONS = new Set([".json", ".md", ".txt", ".xml", ".html", ".yaml", ".yml"]);
const BRANCH = /^justshipped\/[A-Za-z0-9._@+-]+$/;

export interface RestoreBundleOptions {
  git: GitRunner;
  /** The bundle folder on disk. */
  dir: string;
  branch: string;
  remote?: string;
  /** Where the bundle sits inside the branch. Defaults to `dir` relative to the repository root. */
  path?: string;
}

export interface RestoredBundle {
  /** The branch tip the files came from; pass it to `pushBundle` as `expectedTip`. */
  tip: string;
  /** Bundle-relative paths written. */
  files: string[];
}

/**
 * Writes the bundle branch's text files into the bundle folder, so the bundle on disk is the
 * one a person may have edited. Returns `undefined` when the branch is not on the remote.
 * Only regular files inside the bundle's path are written: no symlinks, nothing outside.
 */
export async function restoreBundleBranch(
  options: RestoreBundleOptions,
): Promise<RestoredBundle | undefined> {
  const { git, branch } = options;
  const remote = options.remote ?? "origin";
  if (!BRANCH.test(branch) || branch.includes("..")) {
    throw new Error(`${JSON.stringify(branch)} is not a bundle branch.`);
  }
  if (remote === "" || remote.startsWith("-")) {
    throw new Error(`Refusing the git remote ${JSON.stringify(remote)}.`);
  }
  const ref = `refs/heads/${branch}`;
  const tip = (await git(["ls-remote", "--refs", remote, ref]))
    .split("\n")
    .map((line) => line.split("\t"))
    .find(([sha, name]) => name === ref && /^[0-9a-f]{40,64}$/.test(sha ?? ""))?.[0];
  if (tip === undefined) return undefined;
  await git(["fetch", "--quiet", "--no-tags", remote, ref]);

  await mkdir(options.dir, { recursive: true });
  const dir = await realpath(options.dir);
  const root = await realpath((await git(["rev-parse", "--show-toplevel"])).trim());
  const prefix = options.path ?? relative(root, dir).split(sep).join("/");
  if (prefix === "" || prefix.split("/").some((part) => ["", ".", "..", ".git"].includes(part))) {
    throw new Error(`The bundle folder must be inside the repository: ${JSON.stringify(prefix)}`);
  }

  const listing = await git(["ls-tree", "-r", "-z", "--full-tree", tip, "--", `${prefix}/`]);
  const files: string[] = [];
  for (const entry of listing.split("\0")) {
    const match = /^(\d+) (\w+) ([0-9a-f]+)\t(.+)$/s.exec(entry);
    if (match === null) continue;
    const [, mode, type, blob, path] = match as unknown as [string, string, string, string, string];
    if (type !== "blob" || (mode !== "100644" && mode !== "100755")) continue;
    if (!path.startsWith(`${prefix}/`)) continue;
    const rel = path.slice(prefix.length + 1);
    if (!TEXT_EXTENSIONS.has(extname(rel).toLowerCase())) continue;
    const target = safeJoin(dir, rel);
    await mkdir(dirname(target), { recursive: true });
    if (await passesThroughLink(dir, rel)) {
      throw new Error(`Refusing ${JSON.stringify(rel)}: it passes through a symlink`);
    }
    await writeFile(target, await git(["cat-file", "blob", blob]));
    files.push(rel);
  }
  return { tip, files };
}

async function passesThroughLink(dir: string, rel: string): Promise<boolean> {
  let path = dir;
  for (const segment of rel.split("/")) {
    path = join(path, segment);
    try {
      if ((await lstat(path)).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}
