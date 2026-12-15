// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  assertNoSecrets,
  bundleFolderName,
  type ClaimSettings,
  claimFiles,
  detectEdits,
  ENGAGEMENT_JSON,
  isRequesterPath,
  PUBLISHED_JSON,
  type PublishedTargets,
  publishedText,
  REVIEWS_JSON,
  readBundle,
  readPublished as readPublishedFile,
  refreshClaims,
  safeJoin,
  writeBundle,
} from "@justshipped/core";
import type { ReleaseBundle } from "@justshipped/sdk";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

const RELEASE_JSON = "release.json";
/** A roundup folder's manifest: left out of its text files, as `release.json` is. */
const ROUNDUP_JSON = "roundup.json";

export { PUBLISHED_JSON };
/** Larger text files are left out of the detail response and refused as an edit. */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;

export interface BundleSummary {
  version: string;
  date: string;
  counts: { changes: number; items: number; public: number; folded: number };
  published: boolean;
}

export interface LocatedBundle {
  dir: string;
  bundle: ReleaseBundle;
}

/**
 * What each target last published for this bundle, keyed by target id. The file is the one
 * `justshipped publish` and `ship` write, so a draft made in either place is updated by both.
 */
export type Published = PublishedTargets;

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** The bundle folder for a version from the URL. The folder name is rebuilt, never taken as given. */
export async function locateBundle(
  studio: Pick<Studio, "cwd" | "bundleDir">,
  version: string,
): Promise<LocatedBundle> {
  let dir: string;
  try {
    dir = safeJoin(studio.bundleDir(), bundleFolderName(version));
  } catch {
    throw new HttpError(404, "No bundle for that version.");
  }
  await refuseLinkedBundle(studio.cwd, dir);
  try {
    return { dir, bundle: await readBundle(dir) };
  } catch (error) {
    if (error instanceof Error && isMissing(error.cause)) {
      throw new HttpError(404, "No bundle for that version.");
    }
    throw error;
  }
}

/**
 * Refuses a bundle folder reached through a symlink below the repository directory (the
 * bundle root or the version folder): it would carry reads and writes outside the bundles.
 */
export async function refuseLinkedBundle(cwd: string, dir: string): Promise<void> {
  const below = relative(cwd, dir);
  const inside = below !== ".." && !below.startsWith(`..${sep}`) && !isAbsolute(below);
  // A bundle root outside the repository is the person's own choice; its version folder is still checked.
  const segments = inside ? below.split(sep) : [basename(dir)];
  let at = inside ? cwd : dirname(dir);
  for (const segment of segments) {
    at = join(at, segment);
    try {
      if ((await lstat(at)).isSymbolicLink()) {
        throw new HttpError(400, "That bundle folder is a link, so the studio does not open it.");
      }
    } catch (error) {
      if (isMissing(error)) throw new HttpError(404, "No bundle for that version.");
      throw error;
    }
  }
}

export async function listBundles(studio: Pick<Studio, "bundleDir">): Promise<BundleSummary[]> {
  const root = studio.bundleDir();
  let entries: Dirent[];
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
  const found: { at: number; summary: BundleSummary }[] = [];
  for (const entry of entries) {
    // A linked folder is not a directory entry, so it is skipped here.
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    const bundle = await readBundle(dir).catch(() => undefined);
    if (bundle === undefined) continue;
    const shown = bundle.changes.filter((change) => !change.classification.excluded);
    found.push({
      at: Date.parse(bundle.generatedAt),
      summary: {
        version: bundle.version,
        date: bundle.generatedAt.slice(0, 10),
        counts: {
          changes: bundle.changes.length,
          items: bundle.items.length,
          public: shown.filter((c) => c.classification.audience === "public" && !c.folded).length,
          folded: shown.filter((c) => c.folded).length,
        },
        // One that cannot be read still says something was published; opening it says what is wrong.
        published: await readPublished(dir).then(
          (published) => Object.keys(published).length > 0,
          () => true,
        ),
      },
    });
  }
  return found.sort((a, b) => b.at - a.at).map((entry) => entry.summary);
}

/** Whether text is shaped like a credential. Such text is never stored or sent to the browser. */
export function holdsSecret(text: string): boolean {
  try {
    assertNoSecrets(text, "");
    return false;
  } catch {
    return true;
  }
}

/**
 * The same check for a file's bytes. They are read as Latin-1 with NULs dropped, so an ASCII
 * credential is found in a binary file's metadata and in text stored as UTF-16 too.
 */
export function bytesHoldSecret(bytes: Uint8Array): boolean {
  return holdsSecret(new TextDecoder("latin1").decode(bytes).replaceAll("\0", ""));
}

/**
 * The bundle's text files, keyed by bundle-relative path. Links, binary files, and files
 * whose text or name is shaped like a credential are left out.
 */
export async function textFiles(dir: string): Promise<Record<string, string>> {
  const files = new Map<string, string>();
  await walk(dir, "", async (key, path) => {
    // The notes for the people who asked hold personal data: never listed or sent to the browser.
    if (isRequesterPath(key)) return;
    // Records read through their own routes, not text a person edits.
    if (
      key === PUBLISHED_JSON ||
      key === ENGAGEMENT_JSON ||
      key === REVIEWS_JSON ||
      key.startsWith(`${REVIEWS_JSON}.`) ||
      /^launch-checklist\.(?:json|md)(?:\..*)?$/.test(key)
    ) {
      return;
    }
    for (const manifest of [RELEASE_JSON, ROUNDUP_JSON]) {
      if (key === manifest || key.startsWith(`.${manifest}.`)) return;
    }
    if ((await lstat(path)).size > MAX_TEXT_BYTES) return;
    const bytes = await readFile(path);
    if (bytes.includes(0)) return;
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      // Not text.
      return;
    }
    if (!holdsSecret(text) && !holdsSecret(key)) files.set(key, text);
  });
  return Object.fromEntries([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Every regular file under the bundle folder, as `/`-separated keys. Symlinks are not followed. */
export async function walk(
  dir: string,
  prefix: string,
  visit: (key: string, path: string) => Promise<void>,
): Promise<void> {
  const entries = await readdir(prefix === "" ? dir : join(dir, prefix), { withFileTypes: true });
  for (const entry of entries) {
    const key = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (key === "__proto__") continue;
    if (entry.isDirectory()) await walk(dir, key, visit);
    else if (entry.isFile()) await visit(key, join(dir, key));
  }
}

/**
 * The path of a bundle file named in a URL. `safeJoin` is lexical, so every folder on the way
 * is also checked for a symlink that would carry the read or write outside the bundle.
 */
export async function bundleFile(
  dir: string,
  rel: string,
): Promise<{ path: string; exists: boolean }> {
  let path: string;
  try {
    path = safeJoin(dir, rel);
  } catch {
    throw new HttpError(400, "That is not a path inside the bundle.");
  }
  let at = dir;
  const segments = rel.split("/");
  for (const [index, segment] of segments.entries()) {
    at = join(at, segment);
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(at);
    } catch (error) {
      if (isMissing(error)) return { path, exists: false };
      throw error;
    }
    const last = index === segments.length - 1;
    if (stats.isSymbolicLink() || (last ? !stats.isFile() : !stats.isDirectory())) {
      throw new HttpError(400, "That is not a file inside the bundle.");
    }
  }
  return { path, exists: true };
}

/** The key of `fileHashes` a URL path names, or a 404: only generated files can be edited. */
export function generatedKey(bundle: Pick<ReleaseBundle, "fileHashes">, rel: string): string {
  if (!Object.hasOwn(bundle.fileHashes, rel)) {
    throw new HttpError(404, "The bundle has no generated file at that path.");
  }
  return rel;
}

/** The text of every file of a bundle the claim check reads, as it is on disk now. */
export async function claimTexts(
  dir: string,
  bundle: Pick<ReleaseBundle, "outputs">,
): Promise<Record<string, string>> {
  const texts: Record<string, string> = {};
  for (const rel of claimFiles(bundle.outputs)) {
    try {
      const { path, exists } = await bundleFile(dir, rel);
      if (exists) texts[rel] = await readFile(path, "utf8");
    } catch {
      // A file that cannot be read keeps the verdicts it has.
    }
  }
  return texts;
}

/**
 * The level to record with claims settled at `level` on `texts`. A checked file that could not
 * be read keeps the flags of the level it was checked at, so the recorded level stays where it
 * was and the next save reads every file again.
 */
export function settledLevel(
  bundle: Pick<ReleaseBundle, "outputs" | "claims" | "claimsLevel">,
  texts: Readonly<Record<string, string>>,
  level: NonNullable<ReleaseBundle["claimsLevel"]>,
): NonNullable<ReleaseBundle["claimsLevel"]> {
  const recorded = bundle.claimsLevel ?? "standard";
  if (level === recorded) return level;
  const skipped = claimFiles(bundle.outputs).some(
    (file) =>
      !Object.hasOwn(texts, file) && (bundle.claims ?? []).some((claim) => claim.file === file),
  );
  return skipped ? recorded : level;
}

/**
 * Saves a person's text for a generated file. The file is written, then edit detection turns
 * the difference from the generated hash into a text override, the same way an edit made in
 * any editor is found, so `generate` keeps it on a re-run.
 */
export async function saveEdits(
  dir: string,
  bundle: ReleaseBundle,
  edits: Readonly<Record<string, string>>,
  options: { byModel?: boolean; claims?: ClaimSettings | undefined } = {},
): Promise<ReleaseBundle> {
  const edited = await writeEdits(dir, bundle, edits, options);
  // The sentences of each saved file are checked again, so the flags and their offsets match
  // the new text; a model's verdict stays only on a sentence that is still there word for word.
  // A sentence the person wrote in this save, or accepted for every release, is not flagged.
  const { claims: _old, claimsLevel: _level, ...rest } = edited;
  const level = options.claims?.level ?? edited.claimsLevel ?? "standard";
  // The level changed since the claims were recorded, or none was recorded (a bundle made with
  // the check off): every checked file is settled at this one, so no file keeps the old level's
  // flags under the new level's name, or goes unchecked.
  const texts =
    level !== "off" && level !== edited.claimsLevel
      ? { ...(await claimTexts(dir, edited)), ...edits }
      : edits;
  const claims = refreshClaims(edited, texts, options.claims);
  return writeBundle(
    dir,
    claims === undefined || level === "off"
      ? rest
      : { ...rest, claims, claimsLevel: settledLevel(edited, texts, level) },
    {},
  );
}

/**
 * Writes text for generated files and returns the manifest with the edits found as text
 * overrides, as any editor's edit is found. Shared by a release bundle and a roundup; the
 * caller writes its own manifest.
 */
export async function writeEdits<B extends Pick<ReleaseBundle, "fileHashes" | "overrides">>(
  dir: string,
  bundle: B,
  edits: Readonly<Record<string, string>>,
  options: { byModel?: boolean } = {},
): Promise<B> {
  const planned: { path: string; text: string }[] = [];
  // What each file held while it still matched its generated hash: the text the edit replaces,
  // kept so the owner's voice can be learned from the pair. A model's rewrite keeps none.
  const before: Record<string, string> = {};
  for (const [rel, text] of Object.entries(edits)) {
    const key = generatedKey(bundle, rel);
    if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
      throw new HttpError(400, "That text is too long to save.");
    }
    try {
      assertNoSecrets(text, key);
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : "The text was refused.");
    }
    const file = await bundleFile(dir, key);
    if (file.exists && options.byModel !== true) {
      const bytes = await readFile(file.path);
      if (createHash("sha256").update(bytes).digest("hex") === bundle.fileHashes[key]) {
        before[key] = new TextDecoder().decode(bytes);
      }
    }
    planned.push({ path: file.path, text });
  }
  for (const { path, text } of planned) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
  const byModel = options.byModel === true ? Object.keys(edits) : [];
  return detectEdits(dir, bundle, { before, byModel });
}

/**
 * What the targets recorded; none only when there is no `published.json`. One that is a link,
 * unreadable or not valid is an error: writing over it would lose every target's recorded ids.
 */
export async function readPublished(dir: string): Promise<Published> {
  const file = await bundleFile(dir, PUBLISHED_JSON);
  if (!file.exists) return {};
  try {
    return await readPublishedFile(dir);
  } catch (error) {
    throw new HttpError(
      409,
      error instanceof Error ? error.message : "published.json is not valid.",
    );
  }
}

/**
 * `published.json` is not a generated file: it is written beside the bundle's files, not
 * through `writeBundle`, so it has no hash and a regeneration never removes it as stale.
 */
export async function writePublished(dir: string, published: Published): Promise<void> {
  const { path } = await bundleFile(dir, PUBLISHED_JSON);
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temp, publishedText(published));
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}
