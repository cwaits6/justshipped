// SPDX-License-Identifier: Apache-2.0
// The keep branch (`outputs.keep.mode: branch`): a branch of its own, with no history in common
// with the code, that holds every shipped bundle under `<bundle_dir>/<version>/`. `keepOnBranch`
// adds one bundle to it; `restoreKeptBundles` writes the bundles it holds into the bundle folder
// for the commands that read bundles from disk. Nothing here touches the default branch, the
// working tree's tracked files, the index or `HEAD`.
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import type { Config } from "@justshipped/sdk";
import { refuseLinkedFolder } from "../bundle/bundle";
import { writeTreeFiles } from "../generate/branch-read";
import {
  assertRemote,
  branchBackdrops,
  branchVoices,
  bundleFiles,
  bundlePath,
  publicManifest,
  remoteTip,
} from "./branch";
import { type GitRunner, showFile } from "./git";

/**
 * The file at the root of the keep branch that says the tool made it. A branch without it is
 * never written to: it is somebody's branch that happens to have the configured name.
 */
export const KEEP_MARKER = ".justshipped-bundles.json";
const MARKER_TEXT = `${JSON.stringify(
  {
    generator: "justshipped",
    holds: "Release bundles kept by `outputs.keep.mode: branch`, one folder per version.",
  },
  null,
  2,
)}\n`;

const RELEASE_JSON = "release.json";
/** The same shape the config schema asks of `outputs.keep.branch`. */
const KEEP_BRANCH =
  /^(?![-./])(?!.*(?:\.\.|\/\/|\/\.|@\{|\.lock(?:\/|$)))[A-Za-z0-9._@+/-]+(?<![./])$/;
/** A version folder on the branch: one plain segment, as `bundleFolderName` makes them. */
const VERSION_FOLDER = /^[A-Za-z0-9_@+][A-Za-z0-9._@+-]*$/;
/** Two ships at once both push the branch; the loser builds on the winner's commit. */
const PUSH_ATTEMPTS = 3;

export function isKeepBranch(branch: string): boolean {
  return KEEP_BRANCH.test(branch);
}

export interface KeepOnBranchOptions {
  git: GitRunner;
  /** The bundle folder on disk. */
  dir: string;
  branch: string;
  /** Where the bundle goes on the branch: `<bundle_dir>/<version>`, relative to the repository root. */
  path: string;
  message: string;
  remote?: string;
  /** Author and committer of the commit. Defaults to git's configured identity. */
  author?: { name: string; email: string } | undefined;
  /** Told about each picture left off the branch for its size. */
  warn?: ((message: string) => void) | undefined;
}

export interface KeepOnBranchResult {
  commit: string;
  /** True when the branch did not exist on the remote before. */
  created: boolean;
  /** False when the branch already held exactly this bundle, and nothing was pushed. */
  changed: boolean;
  /** Paths of this bundle on the branch, relative to the repository root. */
  files: string[];
}

/**
 * Commits the bundle's text files and its pictures behind the words (what the bundle branch
 * carries, `published.json` included) under `path` on the keep branch, replacing an earlier
 * copy of the same version and leaving every other version as it is. The branch is created
 * with no parent when it is not there. Refused: the remote's default branch, the branch
 * checked out here, and a branch the tool did not make. Pushed without force.
 */
export async function keepOnBranch(options: KeepOnBranchOptions): Promise<KeepOnBranchResult> {
  const { git, branch, message } = options;
  const remote = options.remote ?? "origin";
  if (!isKeepBranch(branch)) {
    throw new Error(`Refusing to keep bundles on ${JSON.stringify(branch)}: not a plain branch.`);
  }
  assertRemote(remote);
  const prefix = bundlePath(options.path);
  const ref = `refs/heads/${branch}`;
  if ((await defaultBranch(git, remote)) === branch || (await currentBranch(git)) === branch) {
    throw new Error(
      `Refusing to keep bundles on ${branch}: it is the branch the code is on. Set outputs.keep.branch to a branch of its own, such as justshipped/bundles.`,
    );
  }

  const dir = await realpath(options.dir);
  const listed = await bundleFiles(dir, false);
  if (listed.text.length === 0) throw new Error("The bundle folder has no text files to keep.");
  const pictures = await branchBackdrops(dir, listed.backdrops, options.warn);
  const voices = await branchVoices(dir, listed.voices, options.warn);
  const names = [...listed.text, ...pictures.kept, ...voices.kept].sort();

  let lastError: unknown;
  for (let attempt = 0; attempt < PUSH_ATTEMPTS; attempt++) {
    const tip = await remoteTip(git, remote, ref);
    if (tip !== undefined) {
      await git(["fetch", "--quiet", "--no-tags", remote, ref]);
      if (!(await hasMarker(git, tip))) {
        throw new Error(
          `Refusing to keep bundles on ${branch}: the branch is already there and was not made by this tool (it has no ${KEEP_MARKER}). Set outputs.keep.branch to a name no branch has.`,
        );
      }
    }
    const scratch = await mkdtemp(join(tmpdir(), "justshipped-keep-"));
    try {
      const env = { GIT_INDEX_FILE: join(scratch, "index") };
      if (tip !== undefined) {
        await git(["read-tree", tip], { env });
        // The version's earlier copy goes first, so a file this bundle no longer has is not kept.
        await git(
          [
            "rm",
            "--cached",
            "-r",
            "-f",
            "--quiet",
            "--ignore-unmatch",
            "--",
            `:(top,literal)${prefix}`,
          ],
          { env },
        );
      }
      const add = async (source: string, path: string) => {
        const blob = (await git(["hash-object", "-w", "--no-filters", "--", source])).trim();
        await git(["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`], { env });
      };
      const marker = join(scratch, KEEP_MARKER);
      await writeFile(marker, MARKER_TEXT);
      await add(marker, KEEP_MARKER);
      // The branch may be public: `release.json` goes without what names `internal/`.
      const manifest = names.includes(RELEASE_JSON)
        ? await publicManifest(dir, join(scratch, RELEASE_JSON))
        : undefined;
      const files: string[] = [];
      for (const name of names) {
        const source =
          name === RELEASE_JSON && manifest !== undefined
            ? manifest
            : join(dir, ...name.split("/"));
        await add(source, `${prefix}/${name}`);
        files.push(`${prefix}/${name}`);
      }
      const tree = (await git(["write-tree"], { env })).trim();
      if (tip !== undefined) {
        const tipTree = (await git(["rev-parse", "--verify", `${tip}^{tree}`])).trim();
        if (tipTree === tree) return { commit: tip, created: false, changed: false, files };
      }
      const identity = options.author && {
        GIT_AUTHOR_NAME: options.author.name,
        GIT_AUTHOR_EMAIL: options.author.email,
        GIT_COMMITTER_NAME: options.author.name,
        GIT_COMMITTER_EMAIL: options.author.email,
      };
      const commit = (
        await git(["commit-tree", tree, ...(tip === undefined ? [] : ["-p", tip]), "-m", message], {
          env: { ...identity },
        })
      ).trim();
      try {
        // No force: a commit another run pushed meanwhile is built on, never discarded.
        await git(["push", "--quiet", remote, `${commit}:${ref}`]);
      } catch (error) {
        if ((await remoteTip(git, remote, ref)) === tip) throw error;
        lastError = error;
        continue;
      }
      return { commit, created: tip === undefined, changed: true, files };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
  throw new Error(`${branch} kept changing on ${remote} while this bundle was being added.`, {
    cause: lastError,
  });
}

/** The branch the remote's `HEAD` names, when the remote says. */
async function defaultBranch(git: GitRunner, remote: string): Promise<string | undefined> {
  const stdout = await git(["ls-remote", "--symref", remote, "HEAD"]).catch(() => "");
  return /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(stdout)?.[1];
}

async function currentBranch(git: GitRunner): Promise<string | undefined> {
  const name = await git(["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => "");
  return name.trim() || undefined;
}

async function hasMarker(git: GitRunner, tip: string): Promise<boolean> {
  const listing = await git(["ls-tree", "-z", "--full-tree", tip, "--", KEEP_MARKER]);
  return listing
    .split("\0")
    .some((entry) => /^100(?:644|755) blob [0-9a-f]+\t/.test(entry) && entry.endsWith(KEEP_MARKER));
}

/**
 * `outputs.bundle_dir` as a path from the repository root, the folder version folders sit
 * under on the keep branch, or `undefined` when `cwd` is not in a git repository or the bundle
 * folder is outside it.
 */
export async function keptBundlesPath(
  git: GitRunner,
  cwd: string,
  config: Config,
): Promise<string | undefined> {
  let root: string;
  let here: string;
  try {
    root = await realpath((await git(["rev-parse", "--show-toplevel"])).trim());
    here = await realpath(cwd);
  } catch {
    return undefined;
  }
  const path = relative(root, resolve(here, config.outputs.bundle_dir)).split(sep).join("/");
  if (path === "" || path.split("/").some((part) => ["", ".", "..", ".git"].includes(part))) {
    return undefined;
  }
  return path;
}

export interface KeptBundles {
  /** The ref the bundles were read from, or `undefined` when the branch is not in this clone. */
  ref: string | undefined;
  /** The version folders written into the bundle folder. */
  restored: string[];
}

export interface RestoreKeptOptions {
  git: GitRunner;
  /** The repository directory the config and the bundle folder are relative to. */
  cwd: string;
  config: Config;
  warn: (message: string) => void;
}

/**
 * With `outputs.keep.mode: branch`, writes each version folder of the keep branch into the
 * bundle folder, unless a folder of that name is already there: a bundle on disk is never
 * replaced. The branch is read from this clone only, the fetched `origin/<branch>` first, else
 * a local branch; nothing is fetched here. Any other mode, no git repository, or no such
 * branch does nothing. Only regular text files and the pictures behind the words are written,
 * inside the bundle folder and never through a symlink.
 */
export async function restoreKeptBundles(options: RestoreKeptOptions): Promise<KeptBundles> {
  const { git, cwd, config, warn } = options;
  const none: KeptBundles = { ref: undefined, restored: [] };
  const { mode, branch } = config.outputs.keep;
  if (mode !== "branch" || !isKeepBranch(branch)) return none;
  const prefix = await keptBundlesPath(git, cwd, config);
  if (prefix === undefined) return none;
  const found = await keptRef(git, branch);
  // A branch of that name the tool did not make is somebody's: it is not read as bundles.
  if (found === undefined || !(await hasMarker(git, found.tip).catch(() => false))) return none;

  const bundleDir = resolve(cwd, config.outputs.bundle_dir);
  const restored: string[] = [];
  try {
    await refuseLinkedFolder(bundleDir);
    const listing = await git(["ls-tree", "-z", "--full-tree", found.tip, "--", `${prefix}/`]);
    for (const entry of listing.split("\0")) {
      const match = /^040000 tree [0-9a-f]+\t(.+)$/s.exec(entry);
      const folder = match?.[1]?.slice(prefix.length + 1);
      if (folder === undefined || !VERSION_FOLDER.test(folder)) continue;
      const dir = join(bundleDir, folder);
      if (await onDisk(dir)) continue;
      await mkdir(dir, { recursive: true });
      try {
        await writeTreeFiles({
          git,
          tip: found.tip,
          prefix: `${prefix}/${folder}`,
          dir: await realpath(dir),
          where: branch,
          warn,
        });
      } catch (error) {
        // A half-written folder would pass for the bundle on the next run.
        await rm(dir, { recursive: true, force: true });
        throw error;
      }
      restored.push(folder);
    }
  } catch (error) {
    warn(
      `The bundles kept on ${branch} could not all be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return { ref: found.ref, restored };
}

/** The keep branch in this clone: what was fetched from `origin`, else a local branch. */
async function keptRef(
  git: GitRunner,
  branch: string,
): Promise<{ ref: string; tip: string } | undefined> {
  for (const ref of [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`]) {
    try {
      const tip = (
        await git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`])
      ).trim();
      if (/^[0-9a-f]{40,64}$/.test(tip)) return { ref, tip };
    } catch {
      // Not in this clone under that name.
    }
  }
  return undefined;
}

async function onDisk(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

/**
 * The text of one file of a version kept on the remote's keep branch, fetched for the purpose,
 * or `undefined` when the branch or the file is not there.
 */
export async function readKeptFile(options: {
  git: GitRunner;
  branch: string;
  /** The file's path on the branch, relative to the repository root. */
  path: string;
  remote?: string;
}): Promise<string | undefined> {
  const { git, branch } = options;
  const remote = options.remote ?? "origin";
  if (!isKeepBranch(branch)) return undefined;
  assertRemote(remote);
  const ref = `refs/heads/${branch}`;
  const tip = await remoteTip(git, remote, ref);
  if (tip === undefined) return undefined;
  await git(["fetch", "--quiet", "--no-tags", remote, ref]);
  if (!(await hasMarker(git, tip))) return undefined;
  return showFile(git, tip, bundlePath(options.path));
}
