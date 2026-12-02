// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, relative, sep } from "node:path";
import { bundleFolderName } from "../bundle";
import type { GitRunner } from "./git";

const BRANCH_PREFIX = "justshipped/";
/** The bundle's text files. Images, the zip and anything else binary never qualify. */
const TEXT_EXTENSIONS = new Set([".json", ".md", ".txt", ".xml", ".html", ".yaml", ".yml"]);

export interface PushBundleOptions {
  git: GitRunner;
  /** The bundle folder on disk. */
  dir: string;
  branch: string;
  message: string;
  remote?: string;
  /** Where the files go inside the branch. Defaults to `dir` relative to the repository root. */
  path?: string;
  /** Author and committer of the commit. Defaults to git's configured identity. */
  author?: { name: string; email: string };
  /**
   * The branch tip the bundle on disk was made from, or `null` when the branch was not there.
   * When given, a branch that has moved since is refused: committing on top of it would
   * replace a person's newer edit with the older files on disk.
   */
  expectedTip?: string | null;
}

export interface PushBundleResult {
  /** The branch tip after the run; pass it as `expectedTip` on the next one. */
  commit: string;
  /** True when the branch did not exist on the remote before. */
  created: boolean;
  /** False when the bundle's text files already match the branch, and nothing was pushed. */
  changed: boolean;
  /** Paths committed, relative to the repository root. */
  files: string[];
}

/** `justshipped/<version>`, with the version made safe for a ref name. */
export function bundleBranch(version: string): string {
  // Git refuses ".." inside a ref name and ".lock" at its end.
  const name = bundleFolderName(version)
    .replace(/\.{2,}/g, ".")
    .replace(/\.lock$/, "-lock");
  return `${BRANCH_PREFIX}${name}`;
}

/**
 * Commits the bundle's text files to the bundle branch on the remote, creating it or adding a
 * commit on top. The commit is built with git plumbing against a temporary index, so the
 * working tree, the index, `HEAD` and every other branch stay exactly as they were.
 */
export async function pushBundle(options: PushBundleOptions): Promise<PushBundleResult> {
  const { git, branch, message } = options;
  const remote = options.remote ?? "origin";
  assertBundleBranch(branch);
  assertRemote(remote);

  const dir = await realpath(options.dir);
  const root = await realpath((await git(["rev-parse", "--show-toplevel"])).trim());
  const prefix = bundlePath(options.path ?? relative(root, dir).split(sep).join("/"));
  const names = await textFiles(dir);
  if (names.length === 0) throw new Error("The bundle folder has no text files to commit.");

  const ref = `refs/heads/${branch}`;
  const tip = await remoteTip(git, remote, ref);
  if (options.expectedTip !== undefined && (options.expectedTip ?? undefined) !== tip) {
    throw new Error(
      `${branch} changed on ${remote} after the bundle was made. Make the bundle again from the branch as it is now.`,
    );
  }
  if (tip !== undefined) await git(["fetch", "--quiet", "--no-tags", remote, ref]);

  const scratch = await mkdtemp(join(tmpdir(), "justshipped-index-"));
  try {
    const env = { GIT_INDEX_FILE: join(scratch, "index") };
    const files: string[] = [];
    for (const name of names) {
      const blob = (
        await git(["hash-object", "-w", "--no-filters", "--", join(dir, ...name.split("/"))])
      ).trim();
      const path = `${prefix}/${name}`;
      await git(["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`], { env });
      files.push(path);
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
    // No force: if someone pushed to the bundle branch meanwhile, this fails instead of
    // discarding their edit.
    await git(["push", "--quiet", remote, `${commit}:${ref}`]);
    return { commit, created: tip === undefined, changed: true, files };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Deletes the bundle branch on the remote. Returns false when it was not there. */
export async function deleteBundleBranch(options: {
  git: GitRunner;
  branch: string;
  remote?: string;
}): Promise<boolean> {
  const remote = options.remote ?? "origin";
  assertBundleBranch(options.branch);
  assertRemote(remote);
  const ref = `refs/heads/${options.branch}`;
  if ((await remoteTip(options.git, remote, ref)) === undefined) return false;
  await options.git(["push", "--quiet", remote, "--delete", ref]);
  return true;
}

/**
 * One segment after the prefix: that can never be the release tool's branch, the default
 * branch, or the "since last run" marker ref (`justshipped/<app>/last`).
 */
function assertBundleBranch(branch: string): void {
  const name = branch.startsWith(BRANCH_PREFIX) ? branch.slice(BRANCH_PREFIX.length) : "";
  if (
    !/^[A-Za-z0-9._@+-]+$/.test(name) ||
    name.startsWith(".") ||
    name.endsWith(".") ||
    name.endsWith(".lock") ||
    name.includes("..") ||
    name.includes("@{")
  ) {
    throw new Error(
      `Refusing to touch ${JSON.stringify(branch)}: a bundle branch is ${BRANCH_PREFIX}<version>.`,
    );
  }
}

function assertRemote(remote: string): void {
  if (remote === "" || remote.startsWith("-")) {
    throw new Error(`Refusing the git remote ${JSON.stringify(remote)}.`);
  }
}

function bundlePath(path: string): string {
  const segments = path.split("/");
  if (path === "" || segments.some((segment) => ["", ".", "..", ".git"].includes(segment))) {
    throw new Error(
      `The bundle folder must be inside the repository, or given a path: ${JSON.stringify(path)}`,
    );
  }
  return path;
}

async function remoteTip(git: GitRunner, remote: string, ref: string): Promise<string | undefined> {
  const stdout = await git(["ls-remote", "--refs", remote, ref]);
  for (const line of stdout.split("\n")) {
    const [sha, name] = line.split("\t");
    if (name === ref && sha !== undefined && /^[0-9a-f]{40,64}$/.test(sha)) return sha;
  }
  return undefined;
}

/** Text files under `dir`, as sorted `/`-separated relative paths. Symlinks are not followed. */
async function textFiles(dir: string, prefix = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const name = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== ".git") found.push(...(await textFiles(join(dir, entry.name), name)));
    } else if (entry.isFile() && TEXT_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      found.push(name);
    }
  }
  return found.sort();
}
