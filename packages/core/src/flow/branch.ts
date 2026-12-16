// SPDX-License-Identifier: Apache-2.0
import { lstat, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, relative, sep } from "node:path";
import { bundleFolderName, readBundle } from "../bundle";
import { isInternalPath, namesInternal, publicRelease } from "../bundle/internal";
import { isRequesterPath } from "../bundle/requesters";
import {
  isBackdropPath,
  MAX_BRANCH_BACKDROP_BYTES,
  MAX_BRANCH_BACKDROPS_BYTES,
  readBackdrop,
} from "../generate/backdrops";
import {
  isVoiceAudio,
  MAX_BRANCH_VOICE_BYTES,
  MAX_BRANCH_VOICES_BYTES,
  readVoiceFile,
  VOICE_PATH,
  voiceFormatOf,
} from "../generate/voice-over";
import type { GitRunner } from "./git";
import { remoteGit } from "./git-errors";

const BRANCH_PREFIX = "justshipped/";
const RELEASE_JSON = "release.json";
/**
 * The bundle's text files. Of binary files only the pictures behind the words
 * (`images/backdrops/<slug>.png`) and the voice-overs (`video/voice/<slug>.mp3|wav`) qualify;
 * rendered images, screenshots, recordings, clips and the zip never do.
 */
const TEXT_EXTENSIONS = new Set([".json", ".md", ".txt", ".xml", ".html", ".yaml", ".yml"]);
/** `justshipped engagement`'s snapshot: the owner's own numbers, kept on the machine. */
const ENGAGEMENT_JSON = "engagement.json";
/** The learned file: kept beside the voice profile, never on the branch even if copied in. */
const LEARNED_JSON = "justshipped.learned.json";
/** The team's comments and approvals: on the branch only when the config shares them. */
const REVIEWS_JSON = "reviews.json";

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
  /** Told about each picture left off the branch for its size. */
  warn?: ((message: string) => void) | undefined;
  /**
   * Put `reviews.json` on the branch too (`review.share_on_branch`). Off, it stays on this
   * computer, and a push leaves any earlier copy off the branch.
   */
  reviews?: boolean | undefined;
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
  /** Pictures behind the words and voice-overs left off the branch for their size, relative to the bundle. */
  leftOff: string[];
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
 * Commits the bundle's text files, and its pictures behind the words, to the bundle branch on
 * the remote, creating it or adding a commit on top. The commit is built with git plumbing
 * against a temporary index, so the working tree, the index, `HEAD` and every other branch
 * stay exactly as they were.
 */
export async function pushBundle(options: PushBundleOptions): Promise<PushBundleResult> {
  const { git, branch, message } = options;
  const remote = options.remote ?? "origin";
  assertBundleBranch(branch);
  assertRemote(remote);

  const dir = await realpath(options.dir);
  const root = await realpath((await git(["rev-parse", "--show-toplevel"])).trim());
  const prefix = bundlePath(options.path ?? relative(root, dir).split(sep).join("/"));
  const listed = await bundleFiles(dir, options.reviews === true);
  const names = listed.text;
  if (names.length === 0) throw new Error("The bundle folder has no text files to commit.");
  const pictures = await branchBackdrops(dir, listed.backdrops, options.warn);
  const voices = await branchVoices(dir, listed.voices, options.warn);
  names.push(...pictures.kept, ...voices.kept);
  names.sort();
  const leftOff = [...pictures.leftOff, ...voices.leftOff];

  const ref = `refs/heads/${branch}`;
  const tip = await remoteTip(git, remote, ref);
  if (options.expectedTip !== undefined && (options.expectedTip ?? undefined) !== tip) {
    throw new Error(
      `${branch} changed on ${remote} after the bundle was made. Make the bundle again from the branch as it is now.`,
    );
  }
  if (tip !== undefined) {
    await remoteGit(git, ["fetch", "--quiet", "--no-tags", remote, ref], {
      remote,
      action: "fetch",
      branch,
    });
  }

  const scratch = await mkdtemp(join(tmpdir(), "justshipped-index-"));
  try {
    const env = { GIT_INDEX_FILE: join(scratch, "index") };
    // A branch may be public: `release.json` goes without what names `internal/`, whose files
    // are not listed at all.
    const manifest = names.includes(RELEASE_JSON)
      ? await publicManifest(dir, join(scratch, RELEASE_JSON))
      : undefined;
    const files: string[] = [];
    for (const name of names) {
      const source =
        name === RELEASE_JSON && manifest !== undefined ? manifest : join(dir, ...name.split("/"));
      const blob = (await git(["hash-object", "-w", "--no-filters", "--", source])).trim();
      const path = `${prefix}/${name}`;
      await git(["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`], { env });
      files.push(path);
    }
    const tree = (await git(["write-tree"], { env })).trim();
    if (tip !== undefined) {
      const tipTree = (await git(["rev-parse", "--verify", `${tip}^{tree}`])).trim();
      if (tipTree === tree) return { commit: tip, created: false, changed: false, files, leftOff };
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
    await remoteGit(git, ["push", "--quiet", remote, `${commit}:${ref}`], {
      remote,
      action: "push",
      branch,
    });
    return { commit, created: tip === undefined, changed: true, files, leftOff };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * A `release.json` for the branch at `to` when the bundle's names a file under `internal/`, or
 * `undefined` when the bundle's own can go as it is. One that cannot be read as a bundle and
 * mentions `internal/` is refused rather than sent.
 */
export async function publicManifest(dir: string, to: string): Promise<string | undefined> {
  let release: Awaited<ReturnType<typeof readBundle>>;
  try {
    release = await readBundle(dir);
  } catch (error) {
    const text = await readFile(join(dir, RELEASE_JSON), "utf8").catch(() => "");
    if (!/internal[\\/]/i.test(text)) return undefined;
    throw new Error(
      `${RELEASE_JSON} could not be read, and it names files that stay off the bundle branch.`,
      { cause: error },
    );
  }
  if (!namesInternal(release)) return undefined;
  await writeFile(to, `${JSON.stringify(publicRelease(release), null, 2)}\n`);
  return to;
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
  await remoteGit(options.git, ["push", "--quiet", remote, "--delete", ref], {
    remote,
    action: "delete",
    branch: options.branch,
  });
  return true;
}

/**
 * One segment after the prefix: that can never be the release tool's branch, the default
 * branch, or the "since last run" marker ref (`justshipped/<app>/last`).
 */
export function assertBundleBranch(branch: string): void {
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

export function assertRemote(remote: string): void {
  if (remote === "" || remote.startsWith("-")) {
    throw new Error(`Refusing the git remote ${JSON.stringify(remote)}.`);
  }
}

export function bundlePath(path: string): string {
  const segments = path.split("/");
  if (path === "" || segments.some((segment) => ["", ".", "..", ".git"].includes(segment))) {
    throw new Error(
      `The bundle folder must be inside the repository, or given a path: ${JSON.stringify(path)}`,
    );
  }
  return path;
}

export async function remoteTip(
  git: GitRunner,
  remote: string,
  ref: string,
): Promise<string | undefined> {
  const stdout = await remoteGit(git, ["ls-remote", "--refs", remote, ref], {
    remote,
    action: "read",
  });
  for (const line of stdout.split("\n")) {
    const [sha, name] = line.split("\t");
    if (name === ref && sha !== undefined && /^[0-9a-f]{40,64}$/.test(sha)) return sha;
  }
  return undefined;
}

/**
 * Text files, backdrop-shaped files and voice-over-shaped files under `dir`, as sorted
 * `/`-separated relative paths. Symlinks are not followed.
 */
export async function bundleFiles(
  dir: string,
  reviews: boolean,
  prefix = "",
  found: { text: string[]; backdrops: string[]; voices: string[] } = {
    text: [],
    backdrops: [],
    voices: [],
  },
): Promise<{ text: string[]; backdrops: string[]; voices: string[] }> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const name = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    // The team's own files never go on the branch, which may be public; nor, checked twice,
    // the notes for the people who asked, which hold personal data.
    if (isInternalPath(name) || isRequesterPath(name)) continue;
    // How the posts did is never put on the branch, which may be public.
    if (name === ENGAGEMENT_JSON || entry.name === LEARNED_JSON) continue;
    // Nor are the team's comments, unless the config shares them there.
    if (!reviews && (name === REVIEWS_JSON || name.startsWith(`${REVIEWS_JSON}.`))) continue;
    if (entry.isDirectory()) {
      if (entry.name !== ".git") await bundleFiles(join(dir, entry.name), reviews, name, found);
    } else if (entry.isFile() && TEXT_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      found.text.push(name);
    } else if (entry.isFile() && isBackdropPath(name)) {
      found.backdrops.push(name);
    } else if (entry.isFile() && VOICE_PATH.test(name)) {
      found.voices.push(name);
    }
  }
  found.text.sort();
  found.backdrops.sort();
  found.voices.sort();
  return found;
}

/**
 * The voice-overs the branch carries: each one read as `readVoiceFile` reads it (the path
 * shape, no symlink on the way, inside the bundle) and of the container its name says, at most
 * `MAX_BRANCH_VOICE_BYTES` each and `MAX_BRANCH_VOICES_BYTES` together, in name order. One over
 * a cap is left off with a warning; a clip made from the branch then goes without it.
 */
export async function branchVoices(
  dir: string,
  names: readonly string[],
  warn: ((message: string) => void) | undefined,
): Promise<{ kept: string[]; leftOff: string[] }> {
  const kept: string[] = [];
  const leftOff: string[] = [];
  let total = 0;
  for (const name of names) {
    const size = (await lstat(join(dir, ...name.split("/")))).size;
    if (size > MAX_BRANCH_VOICE_BYTES || total + size > MAX_BRANCH_VOICES_BYTES) {
      warn?.(
        `The voice-over ${name} is over the bundle branch's size cap (${MAX_BRANCH_VOICE_BYTES / 1024 / 1024} MiB each, ${MAX_BRANCH_VOICES_BYTES / 1024 / 1024} MiB together), so it was left off the branch and clips made from there go without it.`,
      );
      leftOff.push(name);
      continue;
    }
    const format = voiceFormatOf(name);
    const bytes = await readVoiceFile(dir, name);
    if (format === undefined || bytes === undefined || !isVoiceAudio(bytes, format)) continue;
    total += size;
    kept.push(name);
  }
  return { kept, leftOff };
}

/**
 * The pictures behind the words the branch carries: each one `readBackdrop` accepts (the path
 * shape, no symlink on the way, inside the bundle, a PNG), at most `MAX_BRANCH_BACKDROP_BYTES`
 * each and `MAX_BRANCH_BACKDROPS_BYTES` together, in name order. A picture over a cap is left
 * off with a warning; its image is then drawn without it, as for any missing picture.
 */
export async function branchBackdrops(
  dir: string,
  names: readonly string[],
  warn: ((message: string) => void) | undefined,
): Promise<{ kept: string[]; leftOff: string[] }> {
  const kept: string[] = [];
  const leftOff: string[] = [];
  let total = 0;
  for (const name of names) {
    const size = (await lstat(join(dir, ...name.split("/")))).size;
    if (size > MAX_BRANCH_BACKDROP_BYTES) {
      warn?.(
        `The picture ${name} is larger than ${MAX_BRANCH_BACKDROP_BYTES / 1024 / 1024} MiB, so it was left off the bundle branch and its image is drawn without it from there.`,
      );
      leftOff.push(name);
      continue;
    }
    if (total + size > MAX_BRANCH_BACKDROPS_BYTES) {
      warn?.(
        `The pictures behind the words pass ${MAX_BRANCH_BACKDROPS_BYTES / 1024 / 1024} MiB together, so ${name} was left off the bundle branch and its image is drawn without it from there.`,
      );
      leftOff.push(name);
      continue;
    }
    try {
      await readBackdrop(dir, name);
    } catch {
      continue;
    }
    total += size;
    kept.push(name);
  }
  return { kept, leftOff };
}
