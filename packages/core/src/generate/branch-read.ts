// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { dirname, extname, relative, sep } from "node:path";
import { linkOnBundlePath, safeJoin } from "../bundle";
import type { GitRunner } from "../flow";
import {
  isBackdropPath,
  isPng,
  MAX_BRANCH_BACKDROP_BYTES,
  MAX_BRANCH_BACKDROPS_BYTES,
} from "./backdrops";

/**
 * The same files `pushBundle` commits: text files and the pictures behind the words. Anything
 * else on the branch is left there.
 */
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
  /** Told about each picture on the branch that is not written back. */
  warn?: ((message: string) => void) | undefined;
}

export interface RestoredBundle {
  /** The branch tip the files came from; pass it to `pushBundle` as `expectedTip`. */
  tip: string;
  /** Bundle-relative paths written. */
  files: string[];
}

/**
 * Writes the bundle branch's text files and pictures behind the words into the bundle folder,
 * so the bundle on disk is the one a person may have edited. Returns `undefined` when the
 * branch is not on the remote. Only regular files inside the bundle's path are written: no
 * symlinks, nothing outside. A picture is written only at `images/backdrops/<slug>.png`, as a
 * PNG within the branch's size caps; it is checked again when it is drawn.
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

  const files = await writeTreeFiles({
    git,
    tip,
    prefix,
    dir,
    where: branch,
    warn: options.warn,
  });
  return { tip, files };
}

/**
 * Writes the files of the tree at `tip` under `prefix/` into `dir`, by the rules of the bundle
 * branch: regular blobs only, text files and the pictures behind the words (PNG, within the
 * size caps), nothing outside `dir` and nothing through a symlink. Returns the paths written,
 * relative to `dir`.
 */
export async function writeTreeFiles(options: {
  git: GitRunner;
  /** A commit or tree already in the local repository. */
  tip: string;
  /** The repository path whose files are written, without a trailing `/`. */
  prefix: string;
  /** The folder on disk, real path. */
  dir: string;
  /** How the place the files come from is named in a warning. */
  where: string;
  warn?: ((message: string) => void) | undefined;
}): Promise<string[]> {
  const { git, tip, prefix, dir, where } = options;
  const listing = await git(["ls-tree", "-r", "-z", "--full-tree", tip, "--", `${prefix}/`]);
  const files: string[] = [];
  let pictureBytes = 0;
  for (const entry of listing.split("\0")) {
    const match = /^(\d+) (\w+) ([0-9a-f]+)\t(.+)$/s.exec(entry);
    if (match === null) continue;
    const [, mode, type, blob, path] = match as unknown as [string, string, string, string, string];
    if (type !== "blob" || (mode !== "100644" && mode !== "100755")) continue;
    if (!path.startsWith(`${prefix}/`)) continue;
    const rel = path.slice(prefix.length + 1);
    let bytes: string | Uint8Array;
    if (isBackdropPath(rel)) {
      const size = Number((await git(["cat-file", "-s", blob])).trim());
      if (size > MAX_BRANCH_BACKDROP_BYTES || pictureBytes + size > MAX_BRANCH_BACKDROPS_BYTES) {
        options.warn?.(`The picture ${rel} on ${where} is over the size cap, so it was not used.`);
        continue;
      }
      const picture = Buffer.from(
        await git(["cat-file", "blob", blob], { encoding: "base64" }),
        "base64",
      );
      if (picture.length !== size || !isPng(picture)) {
        options.warn?.(`The picture ${rel} on ${where} is not a PNG, so it was not used.`);
        continue;
      }
      pictureBytes += size;
      bytes = picture;
    } else if (TEXT_EXTENSIONS.has(extname(rel).toLowerCase())) {
      bytes = await git(["cat-file", "blob", blob]);
    } else {
      continue;
    }
    const target = safeJoin(dir, rel);
    // Checked before any folder is made, so a linked folder is never written through.
    if (await linkOnBundlePath(dir, rel, { missingOk: true })) {
      throw new Error(`Refusing ${JSON.stringify(rel)}: it passes through a symlink`);
    }
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
    files.push(rel);
  }
  return files;
}
