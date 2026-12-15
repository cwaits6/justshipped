// SPDX-License-Identifier: Apache-2.0
// The one place that decides what of a bundle may leave it for a public place. Files under
// `internal/` (the support memo) are for the owner's team: a target is handed a copy of the
// bundle without them, and a `release.json` that no longer names them, unless it is the
// first-party folder or zip target with `include_internal: true`. The bundle branch and the
// preview comment, which may be public, use the same rules. Targets do not check this
// themselves: what they are handed is all they can send.
import type { Dirent } from "node:fs";
import { copyFile, link, lstat, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { BundleHandle, ReleaseBundle, ReleaseOutputs, TargetPlugin } from "@justshipped/sdk";
import { isLeftOut, leftOutPaths, releaseWithout } from "../review/gate";
import type { ReviewPiece } from "../review/reviews";
import { readBundle, refuseLinkedFolder, writeBundle } from "./bundle";
import { comparedPath, shownPath } from "./paths";
import { isRequesterPath } from "./requesters";

/** The bundle folder whose files are for the owner's team only. */
export const INTERNAL_DIR = "internal";

/** The support memo: what changed, for support and sales. */
export const SUPPORT_MEMO = `${INTERNAL_DIR}/support.md`;

/** First-party targets that may be given `internal/`, and only with `include_internal: true`. */
const MAY_INCLUDE_INTERNAL: ReadonlySet<string> = new Set(["folder", "zip"]);

const RELEASE_JSON = "release.json";
/**
 * What each target made, written beside the bundle's files during a publish: the run's own
 * record, not part of the bundle, so a copy made before the targets run leaves it out.
 */
const PUBLISHED_JSON = "published.json";
/**
 * How the posts did, read back from the schedulers (`justshipped engagement`): the owner's own
 * numbers, kept in the bundle folder and never handed to a target.
 */
const ENGAGEMENT_JSON = "engagement.json";
/**
 * The learned file (`outputs.learn_from_engagement`) lives beside the voice profile and may never
 * be written in the bundle folder; one copied there by hand is still never public.
 */
const LEARNED_JSON = "justshipped.learned.json";
/**
 * The launch checklist (`publish.checklist`): what still needs a person, with its tick state.
 * The run's own record, like `published.json`, never handed to a target or put in a download.
 */
const CHECKLIST_FILES: ReadonlySet<string> = new Set([
  "launch-checklist.json",
  "launch-checklist.md",
]);
/** The names the run's own records are written through before a rename. */
const OWN_TEMP_FILE =
  /^(?:(?:published|engagement)\.json\.|launch-checklist\.(?:json|md)\.|\.roundup\.json\.).*\.tmp$/;
/** The names `writeBundle` gives its `release.json` temp files. */
const TEMP_FILE = /^\.release\.json\..*\.tmp$/;
/** The team's comments and approvals: for the team and the bundle branch, never a target. */
const REVIEWS_JSON = "reviews.json";
/** The names `writeReviews` gives its temp files. */
const REVIEWS_TEMP = /^reviews\.json\..*\.tmp$/;

/**
 * Whether a bundle-relative path is in `internal/` or is that folder. Compared without case,
 * since a file system that ignores case reads `Internal/` as the same folder, and in the form
 * `comparedPath` gives, so `sub/../internal/support.md` is in it. A path that leaves the bundle
 * counts as internal, so it is kept off everything public.
 */
export function isInternalPath(path: string): boolean {
  const key = comparedPath(path);
  return key === undefined || key === INTERNAL_DIR || key.startsWith(`${INTERNAL_DIR}/`);
}

function publicOutputs(outputs: ReleaseOutputs): ReleaseOutputs {
  const { versions, ...rest } = outputs;
  if (versions === undefined) return outputs;
  const kept = Object.fromEntries(
    Object.entries(versions).filter(([, file]) => file !== undefined && !isInternalPath(file.path)),
  );
  return Object.keys(kept).length === 0 ? rest : { ...rest, versions: kept };
}

function withoutInternal<T>(byPath: Readonly<Record<string, T>>): Record<string, T> {
  return Object.fromEntries(Object.entries(byPath).filter(([path]) => !isInternalPath(path)));
}

/**
 * `release.json` as a public place may see it: no output, file hash, text edit (whose value
 * is the memo's text), checked sentence, writer or fingerprint that names a file under
 * `internal/`. Everything else is kept.
 */
export function publicRelease(bundle: ReleaseBundle): ReleaseBundle {
  return {
    ...bundle,
    outputs: publicOutputs(bundle.outputs),
    ...(bundle.translations === undefined
      ? {}
      : {
          translations: Object.fromEntries(
            Object.entries(bundle.translations).map(([tag, translation]) => [
              tag,
              { ...translation, outputs: publicOutputs(translation.outputs) },
            ]),
          ),
        }),
    fileHashes: Object.fromEntries(
      Object.entries(bundle.fileHashes).filter(([path]) => !isInternalPath(path)),
    ),
    overrides: bundle.overrides.filter(
      (override) => override.kind !== "text" || !isInternalPath(override.target),
    ),
    ...(bundle.writtenBy === undefined ? {} : { writtenBy: withoutInternal(bundle.writtenBy) }),
    ...(bundle.fingerprints === undefined
      ? {}
      : {
          fingerprints: {
            ...bundle.fingerprints,
            files: withoutInternal(bundle.fingerprints.files),
          },
        }),
    // A checked sentence carries its text, so none from a file under `internal/` is kept.
    ...(bundle.claims === undefined
      ? {}
      : { claims: bundle.claims.filter((claim) => !isInternalPath(claim.file)) }),
  };
}

/** Whether `release.json` names anything under `internal/`. */
export function namesInternal(bundle: ReleaseBundle): boolean {
  return JSON.stringify(publicRelease(bundle)) !== JSON.stringify(bundle);
}

/**
 * Whether a target is handed the whole bundle, `internal/` included: only the first-party
 * folder and zip targets (the very objects in `firstParty`, not a plugin that takes their
 * name), and only when their settings say `include_internal: true`.
 */
export function targetSeesInternal(
  plugin: TargetPlugin,
  settings: unknown,
  firstParty: readonly TargetPlugin[],
): boolean {
  return (
    MAY_INCLUDE_INTERNAL.has(plugin.id) &&
    firstParty.includes(plugin) &&
    typeof settings === "object" &&
    settings !== null &&
    (settings as Record<string, unknown>).include_internal === true
  );
}

/** What a copy of the bundle handed to a target leaves out beyond `internal/`. */
export interface BundleCopyOptions {
  /**
   * Pieces not approved under `review.require_approval`: their files are not copied and
   * `release.json` no longer names them (`releaseWithout`).
   */
  leaveOut?: readonly ReviewPiece[] | undefined;
  /** Keep `internal/`, for a target that may see it (`targetSeesInternal`). */
  keepInternal?: boolean | undefined;
}

/**
 * Runs `use` with a private copy of the bundle in `dir` that a public place may be given:
 * every file but those under `internal/`, `published.json`, `engagement.json` and
 * `reviews.json` (hard-linked where it can be, else copied), and `publicRelease` as its
 * `release.json`. The copy
 * is removed afterwards, whatever happens. A symlink anywhere in the bundle is refused, as the
 * zip refuses one: it could carry a file from outside the bundle.
 */
export async function withPublicBundle<T>(
  dir: string,
  use: (publicDir: string) => Promise<T>,
  options: BundleCopyOptions = {},
): Promise<T> {
  await refuseLinkedFolder(dir);
  const bundle = await readBundle(dir);
  const leaveOut = options.leaveOut ?? [];
  const leftOut = leftOutPaths(leaveOut.filter((piece) => piece.id !== "changelog"));
  const keepInternal = options.keepInternal === true;
  return withPublicFiles(
    dir,
    async (staged) => {
      const shown = releaseWithout(keepInternal ? bundle : publicRelease(bundle), leaveOut);
      // No files given: the hashes are kept as recorded, so an edit still reads as one.
      await writeBundle(staged, shown, {});
      return use(staged);
    },
    { keepInternal, leftOut },
  );
}

/**
 * As `withPublicBundle`, for any folder a person may download or share: a release bundle gets
 * its public copy, and a folder with no `release.json` (a roundup) the same files, without
 * `internal/`, `published.json`, `engagement.json`, `reviews.json` and temp files. Every zip
 * the studio serves is made from this, so a file kept off the public copy is kept out of every
 * download.
 */
export async function withPublicFolder<T>(
  dir: string,
  use: (publicDir: string) => Promise<T>,
): Promise<T> {
  const hasRelease = await lstat(join(dir, RELEASE_JSON)).then(
    () => true,
    () => false,
  );
  if (hasRelease) return withPublicBundle(dir, use);
  await refuseLinkedFolder(dir);
  return withPublicFiles(dir, use);
}

/** A temporary copy of the folder's files a copy may hold, removed afterwards whatever happens. */
async function withPublicFiles<T>(
  dir: string,
  use: (publicDir: string) => Promise<T>,
  options: { keepInternal?: boolean; leftOut?: ReadonlySet<string> } = {},
): Promise<T> {
  const leftOut = options.leftOut ?? new Set<string>();
  const files = (await bundleFiles(resolve(dir), options.keepInternal === true)).filter(
    (rel) => !isLeftOut(leftOut, rel.toLowerCase()),
  );
  const staged = await mkdtemp(join(tmpdir(), "justshipped-public-"));
  try {
    for (const rel of files) {
      const to = join(staged, ...rel.split("/"));
      await mkdir(dirname(to), { recursive: true });
      await linkOrCopy(join(dir, ...rel.split("/")), to);
    }
    return await use(staged);
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}

/**
 * Runs `use` with the bundle a target may be handed: the folder itself when the target sees
 * `internal/` (`targetSeesInternal`) and there is nothing else to leave out, else a copy
 * (`withPublicBundle`), with `source` naming the folder it was made from. The team's
 * `reviews.json` is never handed over.
 */
export async function withTargetBundle<T>(
  dir: string,
  seesInternal: boolean,
  use: (handle: BundleHandle) => Promise<T>,
  options: Pick<BundleCopyOptions, "leaveOut"> = {},
): Promise<T> {
  if (seesInternal && !(await needsCopy(dir, options.leaveOut))) return use({ dir });
  return withPublicBundle(dir, (publicDir) => use({ dir: publicDir, source: dir }), {
    ...options,
    keepInternal: seesInternal,
  });
}

/** Whether a target that sees `internal/` still needs a copy: to leave out reviews or pieces. */
export async function needsCopy(
  dir: string,
  leaveOut: readonly ReviewPiece[] | undefined,
): Promise<boolean> {
  if ((leaveOut ?? []).length > 0) return true;
  const hasReviews = await lstat(join(dir, REVIEWS_JSON)).then(
    () => true,
    () => false,
  );
  // The notes for the people who asked are never handed over, even with `internal/`.
  return hasReviews || (await hasRequesterNotes(dir));
}

/** Whether the bundle has a requesters folder, in any letter case. */
async function hasRequesterNotes(dir: string): Promise<boolean> {
  const list = (path: string) => readdir(path, { withFileTypes: true }).catch(() => [] as Dirent[]);
  for (const top of await list(dir)) {
    if (!isInternalPath(top.name) || !top.isDirectory()) continue;
    for (const entry of await list(join(dir, top.name))) {
      if (isRequesterPath(`${top.name}/${entry.name}`)) return true;
    }
  }
  return false;
}

/**
 * Puts a file into the public copy as a hard link, so a large picture or clip costs no copy,
 * and copies it where a link cannot be made (another volume, a file system without them, no
 * permission). Never a symlink: the targets refuse those. A hard link shares the file's bytes
 * with the bundle, so a target writing into the copy would write into the bundle; no
 * first-party target writes into the folder it is handed (`folder` and `zip` write elsewhere
 * and refuse a place inside it), and before the copy existed every target was handed the
 * bundle folder itself. `release.json` is never linked: it is written fresh.
 */
async function linkOrCopy(from: string, to: string): Promise<void> {
  try {
    await link(from, to);
  } catch {
    await copyFile(from, to);
  }
}

/** The bundle's files a copy holds, as `/`-separated relative paths. */
async function bundleFiles(root: string, keepInternal: boolean, prefix = ""): Promise<string[]> {
  const found: string[] = [];
  const entries = await readdir(prefix === "" ? root : join(root, ...prefix.split("/")), {
    withFileTypes: true,
  });
  for (const entry of entries) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (!keepInternal && isInternalPath(rel)) continue;
    // Personal data: left out even of a copy that keeps `internal/`.
    if (isRequesterPath(rel)) continue;
    if (entry.isSymbolicLink()) throw new Error(`Refusing ${shownPath(rel)}: it is a symlink`);
    if (entry.isDirectory()) {
      found.push(...(await bundleFiles(root, keepInternal, rel)));
    } else if (entry.isFile()) {
      const own =
        entry.name === RELEASE_JSON ||
        entry.name === PUBLISHED_JSON ||
        entry.name === ENGAGEMENT_JSON ||
        entry.name === LEARNED_JSON ||
        entry.name === REVIEWS_JSON ||
        CHECKLIST_FILES.has(entry.name) ||
        OWN_TEMP_FILE.test(entry.name) ||
        REVIEWS_TEMP.test(entry.name);
      if (prefix === "" && (own || TEMP_FILE.test(entry.name))) continue;
      // The learned file is never public, at any depth.
      if (entry.name === LEARNED_JSON) continue;
      found.push(rel);
    }
  }
  return found;
}
