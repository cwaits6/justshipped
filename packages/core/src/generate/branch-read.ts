// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import type { Config } from "@justshipped/sdk";
import { bundleFolderName, linkOnBundlePath, safeJoin } from "../bundle";
import { bundleBranch, GitRemoteError, type GitRunner, givenVersion, remoteGit } from "../flow";
import { publicManifest, remoteTip } from "../flow/branch";
import {
  isBackdropPath,
  isPng,
  MAX_BRANCH_BACKDROP_BYTES,
  MAX_BRANCH_BACKDROPS_BYTES,
} from "./backdrops";
import {
  isVoiceAudio,
  MAX_BRANCH_VOICE_BYTES,
  MAX_BRANCH_VOICES_BYTES,
  voiceFormatOf,
} from "./voice-over";

/**
 * The same files `pushBundle` commits: text files, the pictures behind the words and the
 * voice-overs. Anything else on the branch is left there.
 */
const TEXT_EXTENSIONS = new Set([".json", ".md", ".txt", ".xml", ".html", ".yaml", ".yml"]);
const BRANCH = /^justshipped\/[A-Za-z0-9._@+-]+$/;
const RELEASE_JSON = "release.json";
/** How far back on the bundle branch a local file is looked for before it counts as an edit. */
const STALE_COPY_COMMITS = 200;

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
  /**
   * What a repository with no such remote means. `throw` (the default) is the plain
   * `GitRemoteError`. `absent` answers as for a branch that is not there: a rehearsal pushes
   * nothing, so it needs no remote.
   */
  missingRemote?: "throw" | "absent" | undefined;
  /**
   * What to do when a file on disk differs from the branch's and is not an earlier copy of it.
   * `refuse` writes nothing and throws `LocalEditsError`. `keep` writes nothing either and
   * answers with the edited files in `kept`, for a rehearsal that then uses the folder as it
   * is. The default, `replace`, is for a run that starts from a fresh checkout.
   */
  localEdits?: "replace" | "refuse" | "keep" | undefined;
}

export interface RestoredBundle {
  /** The branch tip the files came from; pass it to `pushBundle` as `expectedTip`. */
  tip: string;
  /** Bundle-relative paths written. */
  files: string[];
  /** Of `files`, how many were on disk with other bytes, and how many with the same bytes. */
  replaced: number;
  unchanged: number;
  /** With `localEdits: "keep"`: the edited files that were left alone. Nothing was written. */
  kept?: string[];
}

/** The bundle folder holds edits the bundle branch does not have; nothing was written. */
export class LocalEditsError extends Error {
  /** Bundle-relative paths of the edited files. */
  readonly files: readonly string[];
  readonly branch: string;

  constructor(branch: string, files: readonly string[], message: string) {
    super(message);
    this.name = "LocalEditsError";
    this.branch = branch;
    this.files = files;
  }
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
  let tip: string | undefined;
  try {
    tip = await remoteTip(git, remote, ref);
  } catch (error) {
    const missing = error instanceof GitRemoteError && error.kind === "no-remote";
    if (!missing || options.missingRemote !== "absent") throw error;
    return undefined;
  }
  if (tip === undefined) return undefined;
  await remoteGit(git, ["fetch", "--quiet", "--no-tags", remote, ref], {
    remote,
    action: "fetch",
    branch,
  });

  await mkdir(options.dir, { recursive: true });
  const dir = await realpath(options.dir);
  const root = await realpath((await git(["rev-parse", "--show-toplevel"])).trim());
  const prefix = options.path ?? relative(root, dir).split(sep).join("/");
  if (prefix === "" || prefix.split("/").some((part) => ["", ".", "..", ".git"].includes(part))) {
    throw new Error(`The bundle folder must be inside the repository: ${JSON.stringify(prefix)}`);
  }

  const local = await compareWithBranch({ git, tip, prefix, dir });
  const guard = options.localEdits ?? "replace";
  if (guard !== "replace" && local.edits.length > 0) {
    if (guard === "keep") {
      return { tip, files: [], replaced: 0, unchanged: local.same, kept: local.edits };
    }
    const folder = relative(root, dir).split(sep).join("/") || prefix;
    throw new LocalEditsError(
      branch,
      local.edits,
      `${folder} has edits ${branch} does not have: ${editedNames(local.edits)}. Nothing was changed. Push them first (Push to release in the studio), or take the branch's copy with ${takeBranchCommand(branch)}.`,
    );
  }
  const files = await writeTreeFiles({
    git,
    tip,
    prefix,
    dir,
    where: branch,
    warn: options.warn,
  });
  return { tip, files, replaced: local.differing, unchanged: local.same };
}

/** The first ten edited files by name, then a count. */
export function editedNames(files: readonly string[]): string {
  const more = files.length > 10 ? ` and ${files.length - 10} more` : "";
  return `${files.slice(0, 10).join(", ")}${more}`;
}

/** The command that replaces a bundle folder's edits with the branch's copy, as a code span. */
export function takeBranchCommand(branch: string): string {
  return `\`justshipped pull ${branch.slice("justshipped/".length)} --take-branch\``;
}

/**
 * Gets the bundle for a rehearsal (`preview --local`, `ship --plan`), which runs where a person
 * works: a missing `origin` is no branch, and a folder with edits the branch lacks is used as
 * it is, with a warning, instead of being replaced by the branch's copy.
 */
export async function restoreForRehearsal(
  options: Omit<RestoreBundleOptions, "missingRemote" | "localEdits"> & {
    warn: (message: string) => void;
  },
): Promise<RestoredBundle | undefined> {
  const restored = await restoreBundleBranch({
    ...options,
    missingRemote: "absent",
    localEdits: "keep",
  });
  if (restored?.kept !== undefined) {
    options.warn(
      `The bundle folder has edits ${options.branch} does not have (${editedNames(restored.kept)}), so this rehearsal used the folder as it is. The real run starts from the branch: push the edits first (Push to release in the studio), or take the branch's copy with ${takeBranchCommand(options.branch)}.`,
    );
  }
  return restored;
}

/** The entries of the tree at `tip` under `prefix/` that the bundle branch's rules let through. */
async function branchEntries(
  git: GitRunner,
  tip: string,
  prefix: string,
): Promise<{ rel: string; blob: string; picture: boolean; voice: boolean }[]> {
  const listing = await git(["ls-tree", "-r", "-z", "--full-tree", tip, "--", `${prefix}/`]);
  const entries: { rel: string; blob: string; picture: boolean; voice: boolean }[] = [];
  for (const entry of listing.split("\0")) {
    const match = /^(\d+) (\w+) ([0-9a-f]+)\t(.+)$/s.exec(entry);
    if (match === null) continue;
    const [, mode, type, blob, path] = match as unknown as [string, string, string, string, string];
    if (type !== "blob" || (mode !== "100644" && mode !== "100755")) continue;
    if (!path.startsWith(`${prefix}/`)) continue;
    const rel = path.slice(prefix.length + 1);
    const picture = isBackdropPath(rel);
    const voice = voiceFormatOf(rel) !== undefined;
    if (!picture && !voice && !TEXT_EXTENSIONS.has(extname(rel).toLowerCase())) continue;
    entries.push({ rel, blob, picture, voice });
  }
  return entries;
}

/**
 * How the bundle folder compares with the branch's files it would be overwritten by. A file
 * that differs is an edit unless the same bytes are that file in an earlier commit of the
 * branch: then the folder just holds an older copy of the branch, which is safe to bring up to
 * date. `release.json` is compared as a push would put it on the branch.
 */
async function compareWithBranch(options: {
  git: GitRunner;
  tip: string;
  prefix: string;
  dir: string;
}): Promise<{ edits: string[]; differing: number; same: number }> {
  const { git, tip, prefix, dir } = options;
  const edits: string[] = [];
  let differing = 0;
  let same = 0;
  const scratch = await mkdtemp(join(tmpdir(), "justshipped-compare-"));
  try {
    const entries = await branchEntries(git, tip, prefix);
    const onBranch = new Set(entries.map((entry) => entry.rel));
    // Local audio beside a voice-over sidecar the branch holds without its audio is deleted by
    // `writeTreeFiles`: an edit unless it is a copy the branch once held.
    for (const { rel } of entries) {
      const match = VOICE_SIDECAR.exec(rel);
      if (match === null) continue;
      for (const ext of ["mp3", "wav"]) {
        const audio = `${match[1]}.${ext}`;
        if (onBranch.has(audio)) continue;
        let target: string;
        try {
          target = safeJoin(dir, audio);
        } catch {
          continue;
        }
        const stat = await lstat(target).catch(() => undefined);
        if (stat === undefined || !stat.isFile()) continue;
        const local = (await git(["hash-object", "--no-filters", "--", target])).trim();
        differing++;
        if (!(await wasOnBranch(git, tip, `${prefix}/${audio}`, local))) edits.push(audio);
      }
    }
    for (const { rel, blob } of entries) {
      let target: string;
      try {
        target = safeJoin(dir, rel);
      } catch {
        // `writeTreeFiles` refuses it with its own message.
        continue;
      }
      const stat = await lstat(target).catch(() => undefined);
      if (stat === undefined || !stat.isFile()) continue;
      let source = target;
      if (rel === RELEASE_JSON) {
        source =
          (await publicManifest(dir, join(scratch, RELEASE_JSON)).catch(() => undefined)) ?? target;
      }
      const local = (await git(["hash-object", "--no-filters", "--", source])).trim();
      if (local === blob) {
        same++;
        continue;
      }
      differing++;
      if (!(await wasOnBranch(git, tip, `${prefix}/${rel}`, local))) edits.push(rel);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return { edits, differing, same };
}

/** True when `blob` was the file at `path` in one of the branch's recent commits. */
async function wasOnBranch(
  git: GitRunner,
  tip: string,
  path: string,
  blob: string,
): Promise<boolean> {
  const log = await git([
    "log",
    `--max-count=${STALE_COPY_COMMITS}`,
    "--root",
    "--raw",
    "--no-abbrev",
    "--no-renames",
    "--format=",
    tip,
    "--",
    path,
  ]);
  // `:100644 100644 <before> <after> M\t<path>`: every content the path has had.
  return log.split("\n").some((line) => {
    const [, , before, after] = line.split(" ");
    return line.startsWith(":") && (before === blob || after === blob);
  });
}

export interface PullBundleOptions {
  git: GitRunner;
  /** The repository directory the config is relative to. */
  cwd: string;
  config: Config;
  /** The release's version as a person typed it: `1.2.0`, or the tag `v1.2.0`. */
  version: string;
  /** Replace local edits with the branch's copy. Off, a folder with edits is left alone. */
  takeBranch?: boolean | undefined;
  warn?: ((message: string) => void) | undefined;
}

export type PulledBundle =
  | { found: false; branch: string }
  | ({
      found: true;
      branch: string /** The bundle folder, absolute. */;
      dir: string;
    } & RestoredBundle);

/** A version argument that can name a bundle branch: no option, path or ref syntax. */
const VERSION_ARGUMENT = /^[A-Za-z0-9][A-Za-z0-9._@+-]*$/;

/**
 * The release names a version a person typed can mean, as typed first and then without a
 * tag's leading "v" (`v1.2.0` is the release 1.2.0). Checked before any git call, so it can
 * only ever name a `justshipped/<version>` branch.
 */
function versionNames(version: string): string[] {
  const typed = version.trim();
  if (
    !VERSION_ARGUMENT.test(typed) ||
    typed.includes("..") ||
    typed.includes("@{") ||
    typed.endsWith(".") ||
    typed.endsWith(".lock") ||
    typed.length > 100
  ) {
    throw new Error(
      `${JSON.stringify(version)} is not a release version. Give the version the preview comment names, such as 1.2.0.`,
    );
  }
  return [...new Set([typed, givenVersion(typed) ?? typed])];
}

export type BranchCopy =
  | { found: false; branch: string }
  | {
      found: true;
      branch: string;
      /** A temporary folder holding the branch's bundle; remove it with `remove`. */
      dir: string;
      tip: string;
      remove: () => Promise<void>;
    };

/**
 * Fetches the bundle branch of `version` from `origin` into a temporary folder, leaving the
 * local bundle folder as it is: for a run that only reads the bundle (`check --from-branch`).
 */
export async function copyBundleBranch(options: {
  git: GitRunner;
  cwd: string;
  config: Config;
  version: string;
  warn?: ((message: string) => void) | undefined;
}): Promise<BranchCopy> {
  const { git, cwd, config } = options;
  const names = versionNames(options.version);
  const root = await realpath((await git(["rev-parse", "--show-toplevel"])).trim());
  const base = resolve(await realpath(cwd), config.outputs.bundle_dir);
  for (const name of names) {
    const branch = bundleBranch(name);
    const path = relative(root, resolve(base, bundleFolderName(name)))
      .split(sep)
      .join("/");
    const dir = await mkdtemp(join(tmpdir(), "justshipped-branch-"));
    const remove = () => rm(dir, { recursive: true, force: true });
    try {
      const restored = await restoreBundleBranch({ git, dir, branch, path, warn: options.warn });
      if (restored !== undefined) return { found: true, branch, dir, tip: restored.tip, remove };
    } catch (error) {
      await remove();
      throw error;
    }
    await remove();
  }
  return { found: false, branch: bundleBranch(names[0] as string) };
}

/**
 * Fetches the bundle branch of `version` from `origin` into the local bundle folder. The
 * version is a person's argument: it is checked before any git call and can only ever name a
 * `justshipped/<version>` branch. A folder holding edits the branch lacks is never overwritten
 * (`LocalEditsError`) unless `takeBranch` is set.
 */
export async function pullBundleBranch(options: PullBundleOptions): Promise<PulledBundle> {
  const { git, cwd, config } = options;
  const names = versionNames(options.version);
  const first = bundleBranch(names[0] as string);
  for (const name of names) {
    const branch = bundleBranch(name);
    const dir = resolve(cwd, config.outputs.bundle_dir, bundleFolderName(name));
    const restored = await restoreBundleBranch({
      git,
      dir,
      branch,
      warn: options.warn,
      localEdits: options.takeBranch === true ? "replace" : "refuse",
    });
    if (restored !== undefined) return { found: true, branch, dir, ...restored };
  }
  return { found: false, branch: first };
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
  const files: string[] = [];
  let pictureBytes = 0;
  let voiceBytes = 0;
  for (const { rel, blob, picture: isPicture, voice } of await branchEntries(git, tip, prefix)) {
    let bytes: string | Uint8Array;
    if (voice) {
      const size = Number((await git(["cat-file", "-s", blob])).trim());
      if (size > MAX_BRANCH_VOICE_BYTES || voiceBytes + size > MAX_BRANCH_VOICES_BYTES) {
        options.warn?.(
          `The voice-over ${rel} on ${where} is over the size cap, so it was not used.`,
        );
        await dropLocal(dir, rel);
        continue;
      }
      const audio = Buffer.from(
        await git(["cat-file", "blob", blob], { encoding: "base64" }),
        "base64",
      );
      const format = voiceFormatOf(rel);
      if (audio.length !== size || format === undefined || !isVoiceAudio(audio, format)) {
        options.warn?.(
          `The voice-over ${rel} on ${where} is not ${format} audio, so it was not used.`,
        );
        await dropLocal(dir, rel);
        continue;
      }
      voiceBytes += size;
      bytes = audio;
    } else if (isPicture) {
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
    } else {
      bytes = await git(["cat-file", "blob", blob]);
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
  // A sidecar whose audio the branch does not hold (left off when pushed, or refused above) must
  // not be paired with older local audio of the same name.
  const written = new Set(files);
  for (const rel of files) {
    const match = VOICE_SIDECAR.exec(rel);
    if (match === null) continue;
    for (const ext of ["mp3", "wav"]) {
      const audio = `${match[1]}.${ext}`;
      if (!written.has(audio)) await dropLocal(dir, audio);
    }
  }
  return files;
}

const VOICE_SIDECAR = /^(video\/voice\/[a-z0-9][a-z0-9-]{0,63})\.json$/;

/**
 * Removes a voice-over left by an earlier run where the branch's was not used: its sidecar is
 * still restored, and older audio beside it would be taken for the restored text.
 */
async function dropLocal(dir: string, rel: string): Promise<void> {
  if (await linkOnBundlePath(dir, rel, { missingOk: true })) {
    throw new Error(`Refusing ${JSON.stringify(rel)}: it passes through a symlink`);
  }
  await rm(safeJoin(dir, rel), { force: true });
}
