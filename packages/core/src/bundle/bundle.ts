// SPDX-License-Identifier: Apache-2.0
import type { Dirent } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { type Override, ReleaseBundle } from "@justshipped/sdk";
import { sha256Hex } from "./hash";
import { safeJoin, shownPath } from "./paths";
import { assertNoSecrets, looksLikeSecret } from "./secrets";

const RELEASE_JSON = "release.json";
const TEMP_PREFIX = `.${RELEASE_JSON}.`;

type TextOverride = Extract<Override, { kind: "text" }>;

/**
 * Writes every file, records its hash, then writes `release.json` last through a temp file
 * and a rename, so a crash never leaves a partial `release.json` describing missing files.
 * Paths, secrets, and the bundle are all checked before anything is written.
 * Files are overwritten in place, so a write that fails partway leaves the bundle's
 * files out of step with its `release.json`; write the bundle again before using it.
 * A bundle folder has one writer at a time: two overlapping writes (in this process or
 * another) can leave a `release.json` whose hashes describe the other write's files.
 * Returns the bundle exactly as written.
 */
export async function writeBundle(
  dir: string,
  bundle: ReleaseBundle,
  files: Readonly<Record<string, string | Uint8Array<ArrayBuffer>>>,
): Promise<ReleaseBundle> {
  const encoder = new TextEncoder();
  const hashes: Record<string, string> = {};
  const seen = new Set<string>();
  const planned: { path: string; bytes: Uint8Array<ArrayBuffer> }[] = [];
  // Private copies taken before the first await, so a caller mutating its arrays cannot
  // make the written bytes differ from the recorded hash. `Buffer.slice` shares storage,
  // so each copy is a new `Uint8Array`.
  const inputs = Object.entries(files).map(([rel, content]) => ({
    rel,
    content,
    bytes: typeof content === "string" ? encoder.encode(content) : new Uint8Array(content),
  }));
  for (const { rel, content, bytes } of inputs) {
    const { path, key } = locate(dir, rel);
    await refuseSymlinks(dir, key);
    await refuseFolderConflicts(dir, key);
    const folded = key.toLowerCase();
    if (seen.has(folded)) throw new Error(`${shownPath(rel)} names a file given twice`);
    seen.add(folded);
    if (typeof content === "string") {
      assertNoSecrets(content, key);
    } else {
      // NULs are dropped so ASCII stored as UTF-16 (a NUL beside each letter) is found.
      assertNoSecrets(decodeAny(bytes).replaceAll("\0", ""), key);
      // Binary assets are also read as Latin-1, so ASCII credentials in metadata are found even
      // when a leading byte order mark makes the decoded view read them as UTF-16.
      assertNoSecrets(new TextDecoder("latin1").decode(bytes).replaceAll("\0", ""), key);
    }
    hashes[key] = await sha256Hex(bytes);
    planned.push({ path, bytes });
  }
  // A file and a path under it (`notes` and `notes/a.md`) can't both be written.
  for (const folded of seen) {
    const parts = folded.split("/");
    for (let i = 1; i < parts.length; i++) {
      if (seen.has(parts.slice(0, i).join("/"))) {
        throw new Error(`${shownPath(parts.slice(0, i).join("/"))} is both a file and a folder`);
      }
    }
  }
  const kept: Record<string, string> = {};
  for (const [rel, hash] of Object.entries(bundle.fileHashes)) {
    let key: string;
    try {
      key = locate(dir, rel).key;
    } catch {
      // A hand-edited key that is unsafe or reserved names no file this bundle owns.
      continue;
    }
    // A rewrite can turn a file into a folder (`notes` → `notes/a.md`) or back; the old
    // hash then names something that is no longer that file.
    if (!seen.has(key.toLowerCase()) && !overlapsWritten(key.toLowerCase(), seen)) {
      kept[key] = hash;
    }
  }
  const fileHashes = { ...kept, ...hashes };
  const written = validate(dir, { ...bundle, fileHashes });
  const json = `${JSON.stringify(written, null, 2)}\n`;
  assertNoSecrets(json, RELEASE_JSON);

  // Checked here too, so a write with no files still can't go through a linked folder.
  await refuseLinkedFolder(dir);
  await mkdir(dir, { recursive: true });
  for (const { path, bytes } of planned) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
  const temp = safeJoin(dir, `${TEMP_PREFIX}${crypto.randomUUID()}.tmp`);
  try {
    await writeFile(temp, json);
    await rename(temp, safeJoin(dir, RELEASE_JSON));
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  return written;
}

/** Whether `folded` is a folder of, or lies inside, any written key. */
function overlapsWritten(folded: string, seen: ReadonlySet<string>): boolean {
  for (const written of seen) {
    if (written.startsWith(`${folded}/`) || folded.startsWith(`${written}/`)) return true;
  }
  return false;
}

/**
 * The absolute path of a bundle file and the one `/`-separated key it is recorded under,
 * refusing paths outside the bundle and any alias of its own `release.json` or temp file.
 * The first segment is checked, so `release.json/x` cannot create a folder in its place.
 */
function locate(dir: string, rel: string): { path: string; key: string } {
  const path = safeJoin(dir, rel);
  const key = relative(resolve(dir), path).split(sep).join("/");
  // Windows drops trailing dots and spaces, so `release.json.` would land on the manifest.
  const head = (key.split("/")[0] ?? "").toLowerCase().replace(/[. ]+$/, "");
  if (head === RELEASE_JSON || head.startsWith(TEMP_PREFIX)) {
    throw new Error(`${shownPath(rel)} is reserved for the bundle's own ${RELEASE_JSON}`);
  }
  // Assigning `__proto__` on a plain object sets its prototype, so the hash would be lost.
  if (key === "__proto__") throw new Error(`${shownPath(rel)} is not a usable file name`);
  return { path, key };
}

/**
 * `safeJoin` is lexical, so a symlink committed inside the bundle could still carry a read
 * or write outside it; refuse any link on the way from the bundle folder to the file.
 */
async function refuseSymlinks(dir: string, key: string): Promise<void> {
  if (!(await refuseLinkedFolder(dir))) return;
  let path = resolve(dir);
  for (const segment of key.split("/")) {
    path = join(path, segment);
    try {
      if ((await lstat(path)).isSymbolicLink()) {
        throw new Error(`Refusing ${shownPath(key)}: it passes through a symlink`);
      }
    } catch (error) {
      // Nothing past a missing entry or a file can be a link; the write checks report those.
      if (isMissing(error) || hasCode(error, "ENOTDIR")) return;
      throw error;
    }
  }
}

/**
 * Refuses a write that would fail partway on what is already on disk: a folder where the
 * file goes, or a file where one of its folders goes. Checked before any byte is written.
 */
async function refuseFolderConflicts(dir: string, key: string): Promise<void> {
  const segments = key.split("/");
  let path = resolve(dir);
  for (const [i, segment] of segments.entries()) {
    path = join(path, segment);
    let isDirectory: boolean;
    try {
      isDirectory = (await lstat(path)).isDirectory();
    } catch (error) {
      if (isMissing(error)) return;
      throw error;
    }
    const last = i === segments.length - 1;
    if (last && isDirectory)
      throw new Error(`Refusing ${shownPath(key)}: a folder is in its place`);
    if (!last && !isDirectory) {
      throw new Error(
        `Refusing ${shownPath(key)}: ${shownPath(segments.slice(0, i + 1).join("/"))} is a file`,
      );
    }
  }
}

/**
 * Refuses a bundle folder reached through a link: a committed one could carry reads and writes
 * outside the checkout. Every folder from the working directory (the trusted checkout boundary)
 * down to the bundle folder is checked; a bundle folder outside it is checked alone, since
 * system paths above it (such as macOS's `/tmp`) are often links. Returns whether it exists.
 */
async function refuseLinkedFolder(dir: string): Promise<boolean> {
  const target = resolve(dir);
  const boundary = resolve(process.cwd());
  const below = relative(boundary, target);
  // A `..` segment, not a `..` prefix: a folder named `..bundles` is still inside.
  const inside =
    below !== "" && below !== ".." && !below.startsWith(`..${sep}`) && !isAbsolute(below);
  const segments = inside ? below.split(sep) : [basename(target)];
  let path = inside ? boundary : dirname(target);
  for (const segment of segments) {
    path = join(path, segment);
    try {
      if ((await lstat(path)).isSymbolicLink()) {
        throw new Error(`Refusing bundle ${dir}: a folder on its path is a symlink`);
      }
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }
  return true;
}

/** Reads and validates `release.json`, naming the bundle and the offending key on failure. */
export async function readBundle(dir: string): Promise<ReleaseBundle> {
  let text: string;
  try {
    // A linked manifest could pass off metadata from outside the bundle as its own.
    await refuseSymlinks(dir, RELEASE_JSON);
    text = await readFile(safeJoin(dir, RELEASE_JSON), "utf8");
  } catch (error) {
    throw new Error(`Bundle ${dir} has no readable ${RELEASE_JSON}`, { cause: error });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`Bundle ${dir}: ${RELEASE_JSON} is not valid JSON`);
  }
  return validate(dir, raw);
}

function validate(dir: string, raw: unknown): ReleaseBundle {
  const parsed = ReleaseBundle.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const path = issue?.path.length ? issue.path.join(".") : "(root)";
  // A file key is caller-chosen text, so one shaped like a credential is not echoed.
  const key = looksLikeSecret(path) ? "key shaped like a secret" : path;
  throw new Error(`Bundle ${dir}: ${RELEASE_JSON} has an invalid "${key}": ${issue?.message}`);
}

/**
 * Turns every generated file a person has since edited into a text override, so the edit
 * survives regeneration. A newer edit of the same file replaces its earlier override.
 * Overrides target the file's canonical key; an unsafe or reserved key is refused.
 */
export async function detectEdits(dir: string, bundle: ReleaseBundle): Promise<ReleaseBundle> {
  const edits: TextOverride[] = [];
  const generated = new Map<string, string>();
  for (const [rel, hash] of Object.entries(bundle.fileHashes)) {
    const { path, key } = locate(dir, rel);
    await refuseSymlinks(dir, key);
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await readFile(path);
    } catch (error) {
      // Gone, a folder on its path replaced by a file, or the file replaced by a folder:
      // none of these leaves a text edit to keep.
      if (isMissing(error) || hasCode(error, "ENOTDIR") || hasCode(error, "EISDIR")) continue;
      throw error;
    }
    const value = decodeText(bytes);
    if ((await sha256Hex(bytes)) === hash) {
      // A file put back to what was generated drops an override that no longer matches it.
      if (value !== undefined) generated.set(key.toLowerCase(), value);
      continue;
    }
    // Binary files (images) are re-rendered from their sidecars, not kept as text.
    if (value === undefined) continue;
    edits.push({ kind: "text", target: key, value });
  }
  const kept = bundle.overrides.filter((o) => {
    if (o.kind !== "text") return true;
    const key = matchKey(dir, o.target);
    return !(key !== undefined && generated.has(key) && generated.get(key) !== o.value);
  });
  return { ...bundle, overrides: mergeTextOverrides(dir, kept, edits) };
}

/** The bundle already written in `dir`, with a person's edits turned into overrides. */
export async function existingBundle(dir: string): Promise<ReleaseBundle | undefined> {
  let bundle: ReleaseBundle;
  try {
    bundle = await readBundle(dir);
  } catch (error) {
    if (error instanceof Error && isMissing(error.cause)) return undefined;
    throw error;
  }
  return detectEdits(dir, bundle);
}

/**
 * Generated files with each one a person edited replaced by their text, matched to text
 * overrides the same way `detectEdits` records them. A text override equal to what was just
 * generated is dropped from `overrides`: a write that failed before its `release.json` leaves
 * generated text that reads as an edit, and keeping it would pin that text on later runs.
 */
export function applyTextOverrides(
  dir: string,
  generated: Readonly<Record<string, string>>,
  overrides: readonly Override[],
): { files: Record<string, string>; kept: string[]; overrides: Override[] } {
  const files = { ...generated };
  const kept: string[] = [];
  const remaining: Override[] = [];
  for (const override of overrides) {
    const name = override.kind === "text" ? fileFor(dir, files, override.target) : undefined;
    if (override.kind !== "text" || name === undefined) {
      remaining.push(override);
      continue;
    }
    if (override.value === generated[name]) continue;
    remaining.push(override);
    files[name] = override.value;
    if (!kept.includes(name)) kept.push(name);
  }
  return { files, kept, overrides: remaining };
}

function fileFor(
  dir: string,
  files: Readonly<Record<string, string>>,
  target: string,
): string | undefined {
  const key = matchKey(dir, target);
  if (key === undefined) return undefined;
  return Object.keys(files).find((file) => matchKey(dir, file) === key);
}

/**
 * The key `locate` records a target under, case-folded as the writer folds file names, or
 * undefined for a target that names no bundle file.
 */
function matchKey(dir: string, target: string): string | undefined {
  try {
    return locate(dir, target).key.toLowerCase();
  } catch {
    return undefined;
  }
}

function decodeText(bytes: Uint8Array): string | undefined {
  // Editors can save text as UTF-16 with a byte order mark; keep that as text too.
  const utf16 =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : undefined;
  try {
    // ignoreBOM keeps a leading byte order mark, so an edit kept as an override keeps it too.
    return new TextDecoder(utf16 ?? "utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function decodeAny(bytes: Uint8Array): string {
  return decodeText(bytes) ?? new TextDecoder("latin1").decode(bytes);
}

/**
 * Each edit replaces every text override for the same file, however its target was spelled
 * (`./social/x.md`, `Social/X.md`, duplicates). A target that names no bundle file is left alone.
 */
function mergeTextOverrides(
  dir: string,
  existing: readonly Override[],
  edits: readonly TextOverride[],
): Override[] {
  let merged = [...existing];
  for (const edit of edits) {
    const target = edit.target.toLowerCase();
    const same = (o: Override) => o.kind === "text" && matchKey(dir, o.target) === target;
    const at = merged.findIndex(same);
    merged = merged.filter((o) => !same(o));
    merged.splice(at === -1 ? merged.length : at, 0, edit);
  }
  return merged;
}

export interface NewestBundleOptions {
  /** Only consider bundles for this app. */
  app?: string;
  /**
   * Fail on a folder whose `release.json` exists but cannot be read, instead of skipping it.
   * Folders with no `release.json` are still skipped.
   */
  strict?: boolean;
}

/** The bundle with the latest `generatedAt` under `bundleDir`, skipping folders that are not bundles. */
export async function newestBundle(
  bundleDir: string,
  options: NewestBundleOptions = {},
): Promise<{ dir: string; bundle: ReleaseBundle } | undefined> {
  let entries: Dirent[];
  try {
    entries = await readdir(bundleDir, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  let newest: { dir: string; bundle: ReleaseBundle; at: number } | undefined;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(bundleDir, entry.name);
    const bundle = await readBundle(dir).catch((error: unknown) => {
      if (options.strict && !(error instanceof Error && isMissing(error.cause))) throw error;
      return undefined;
    });
    if (!bundle || (options.app !== undefined && bundle.app !== options.app)) continue;
    const at = Date.parse(bundle.generatedAt);
    if (!newest || at > newest.at) newest = { dir, bundle, at };
  }
  return newest && { dir: newest.dir, bundle: newest.bundle };
}

function isMissing(error: unknown): boolean {
  return hasCode(error, "ENOENT");
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}
