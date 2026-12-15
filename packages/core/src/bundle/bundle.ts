// SPDX-License-Identifier: Apache-2.0
import type { Dirent } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  ITEM_SUMMARY_MAX,
  ITEM_TITLE_MAX,
  type Override,
  Override as OverrideSchema,
  ReleaseBundle,
} from "@justshipped/sdk";
import { trimEndChars } from "../outputs/trim";
import { sha256Hex } from "./hash";
import { linkOnBundlePath } from "./links";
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
  const head = trimEndChars((key.split("/")[0] ?? "").toLowerCase(), ". ");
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
  // Nothing past a missing entry or a file can be a link; the write checks report those.
  if (await linkOnBundlePath(dir, key, { missingOk: true })) {
    throw new Error(`Refusing ${shownPath(key)}: it passes through a symlink`);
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
export async function refuseLinkedFolder(dir: string): Promise<boolean> {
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

export interface ReadBundleOptions {
  /**
   * Given, an item rename (`kind: "item"` override) the schema refuses, such as a title
   * written by hand over its length cap, is removed before the strict parse, and this is told
   * which item lost its rename. Left out, the read is strict: such a rename fails it.
   */
  warn?: ((message: string) => void) | undefined;
}

/** Reads and validates `release.json`, naming the bundle and the offending key on failure. */
export async function readBundle(
  dir: string,
  options: ReadBundleOptions = {},
): Promise<ReleaseBundle> {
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
  const { warn } = options;
  return validate(dir, warn === undefined ? raw : withoutInvalidRenames(raw, warn));
}

const ITEM_ID_SHOWN_MAX = 80;

/**
 * `raw` without the item renames the override schema refuses on their own. A person may edit
 * `release.json` by hand, and one over-long title must not stop the whole read. Every other
 * override, and every other key, is left to the strict parse.
 */
function withoutInvalidRenames(raw: unknown, warn: (message: string) => void): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  const { overrides } = raw as { overrides?: unknown };
  if (!Array.isArray(overrides)) return raw;
  const kept = overrides.filter((entry: unknown) => {
    if (
      typeof entry !== "object" ||
      entry === null ||
      (entry as { kind?: unknown }).kind !== "item"
    ) {
      return true;
    }
    const parsed = OverrideSchema.safeParse(entry);
    if (parsed.success) return true;
    // The rename's own text is never printed: only the item it was on, and which rule it broke.
    warn(
      `The rename of ${shownItem((entry as { itemId?: unknown }).itemId)} in ${RELEASE_JSON} ${renameProblem(parsed.error.issues)}, so it was dropped.`,
    );
    return false;
  });
  return kept.length === overrides.length ? raw : { ...raw, overrides: kept };
}

/** Why an item rename was refused, from the fields the schema named: never the values. */
function renameProblem(issues: readonly { path: readonly PropertyKey[] }[]): string {
  const fields = new Set(issues.map((issue) => issue.path[0]));
  if (fields.has("title") || fields.has("summary")) {
    return `does not fit (a title is one line of at most ${ITEM_TITLE_MAX} characters, a summary at most ${ITEM_SUMMARY_MAX})`;
  }
  if (fields.has("itemId") || fields.has("changeIds")) {
    return "is not tied to an item (it needs the item's id and at least one of its changes)";
  }
  if (issues.some((issue) => issue.path.length === 0)) {
    return "has neither a title nor a summary";
  }
  return "is not a valid rename";
}

function shownItem(itemId: unknown): string {
  if (
    typeof itemId !== "string" ||
    itemId.length === 0 ||
    itemId.length > ITEM_ID_SHOWN_MAX ||
    /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u.test(itemId) ||
    looksLikeSecret(itemId)
  ) {
    return "an item";
  }
  return `item ${JSON.stringify(itemId)}`;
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

export interface DetectEditsOptions {
  /**
   * The text each file held, by bundle key, while it still matched its generated hash, read
   * just before it was changed: kept on a new override as the `generated` text it replaced.
   */
  before?: Readonly<Record<string, string>> | undefined;
  /** Files whose new text the model wrote, for a rewrite a person asked for in the studio. */
  byModel?: readonly string[] | undefined;
}

/**
 * Turns every generated file a person has since edited into a text override, so the edit
 * survives regeneration. A newer edit of the same file replaces its earlier override, and
 * keeps the `generated` text the earlier one recorded (unless the model wrote that one).
 * Overrides target the file's canonical key; an unsafe or reserved key is refused.
 */
export async function detectEdits<B extends Pick<ReleaseBundle, "fileHashes" | "overrides">>(
  dir: string,
  bundle: B,
  options: DetectEditsOptions = {},
): Promise<B> {
  const before = new Map<string, string>();
  for (const [rel, text] of Object.entries(options.before ?? {})) {
    const key = matchKey(dir, rel);
    if (key !== undefined) before.set(key, text);
  }
  const byModel = new Set((options.byModel ?? []).flatMap((rel) => matchKey(dir, rel) ?? []));
  const prior = (key: string): TextOverride | undefined =>
    bundle.overrides.find(
      (o): o is TextOverride => o.kind === "text" && matchKey(dir, o.target) === key,
    );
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
    const folded = key.toLowerCase();
    edits.push(
      textEdit(key, value, prior(folded), {
        before: before.get(folded),
        byModel: byModel.has(folded),
      }),
    );
  }
  const kept = bundle.overrides.filter((o) => {
    if (o.kind !== "text") return true;
    const key = matchKey(dir, o.target);
    return !(key !== undefined && generated.has(key) && generated.get(key) !== o.value);
  });
  return { ...bundle, overrides: mergeTextOverrides(dir, kept, edits) };
}

/**
 * The override for a file whose text is now `value`. An unchanged edit keeps its override as
 * it is; a new one records the text it replaced when that is known: read just before the
 * change, else the model's rewrite the person then edited, else what the earlier edit by a
 * person recorded. The model's rewrite itself records none.
 */
function textEdit(
  key: string,
  value: string,
  prior: TextOverride | undefined,
  { before, byModel }: { before: string | undefined; byModel: boolean },
): TextOverride {
  if (byModel) return { kind: "text", target: key, value, by: "model" };
  if (prior !== undefined && prior.value === value) return { ...prior, target: key };
  // Over the model's rewrite, the text the person changed is that rewrite: it is the "before",
  // so the model's wording is never taken for the person's own.
  const generated = before ?? (prior?.by === "model" ? prior.value : prior?.generated);
  return {
    kind: "text",
    target: key,
    value,
    ...(generated === undefined || generated === value ? {} : { generated }),
  };
}

/**
 * Text overrides with the `generated` text filled in where it is missing: what this run
 * generated for the same file, which the person's edit replaces. Only for Markdown and plain
 * text files (not sidecars or feeds), only for a person's edit, and only when the two differ.
 * A `generated` text already recorded is kept: it is closest to what the person saw.
 */
export function withGeneratedText(
  dir: string,
  overrides: readonly Override[],
  generated: Readonly<Record<string, string>>,
): Override[] {
  const byKey = new Map<string, string>();
  for (const [name, text] of Object.entries(generated)) {
    const key = matchKey(dir, name);
    if (key !== undefined && isProsePath(key)) byKey.set(key, text);
  }
  return overrides.map((override) => {
    if (override.kind !== "text" || override.generated !== undefined || override.by === "model") {
      return override;
    }
    const key = matchKey(dir, override.target);
    const text = key === undefined ? undefined : byKey.get(key);
    if (text === undefined || text === override.value) return override;
    return { ...override, generated: text };
  });
}

/** A bundle file people read as words: Markdown or plain text, outside the images folder. */
export function isProsePath(key: string): boolean {
  const lower = key.toLowerCase();
  return /\.(?:md|txt)$/.test(lower) && !lower.startsWith("images/");
}

export interface StaleFilesOptions {
  /** Keep a file whose bytes no longer match its recorded hash: a person's edit. */
  keepEdited: boolean;
}

/**
 * Files an earlier run generated (keys of its `fileHashes`, returned as spelled there) that
 * this run does not produce, and that are safe to delete: a regular file inside the bundle, reached through no symlink.
 * A key that is unsafe, reserved, a link, a folder, or already gone is never returned.
 * Names are matched case-folded, as `writeBundle` folds them.
 */
export async function staleFiles(
  dir: string,
  previous: Readonly<Record<string, string>>,
  produced: readonly string[],
  options: StaleFilesOptions,
): Promise<string[]> {
  if (!(await refuseLinkedFolder(dir))) return [];
  const made = new Set<string>();
  for (const rel of produced) {
    const key = matchKey(dir, rel);
    if (key !== undefined) made.add(key);
  }
  const stale: string[] = [];
  for (const [rel, hash] of Object.entries(previous)) {
    let path: string;
    let key: string;
    try {
      ({ path, key } = locate(dir, rel));
    } catch {
      continue;
    }
    if (made.has(key.toLowerCase())) continue;
    if (!(await isPlainFile(dir, key))) continue;
    if (options.keepEdited && (await sha256Hex(await readFile(path))) !== hash) continue;
    stale.push(rel);
  }
  return stale;
}

/**
 * Deletes files `staleFiles` returned, then any folder of theirs left empty. Each path is
 * checked again just before its delete, so a link put in its place meanwhile is left alone.
 */
export async function removeStaleFiles(dir: string, keys: readonly string[]): Promise<void> {
  for (const rel of keys) {
    const { path, key } = locate(dir, rel);
    if (!(await isPlainFile(dir, key))) continue;
    await rm(path, { force: true });
    // Empty folders the file leaves behind go too; `rmdir` refuses one with anything in it.
    const segments = key.split("/").slice(0, -1);
    for (let i = segments.length; i > 0; i--) {
      try {
        await rmdir(safeJoin(dir, segments.slice(0, i).join("/")));
      } catch {
        break;
      }
    }
  }
}

/** Whether `key` is a regular file in the bundle, with no symlink from the bundle folder to it. */
async function isPlainFile(dir: string, key: string): Promise<boolean> {
  let path = resolve(dir);
  const segments = key.split("/");
  for (const [i, segment] of segments.entries()) {
    path = join(path, segment);
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(path);
    } catch (error) {
      if (isMissing(error) || hasCode(error, "ENOTDIR")) return false;
      throw error;
    }
    if (stats.isSymbolicLink()) return false;
    const last = i === segments.length - 1;
    if (last ? !stats.isFile() : !stats.isDirectory()) return false;
  }
  return true;
}

/**
 * The bundle already written in `dir`, with a person's edits turned into overrides. With a
 * `warn`, an item rename the schema refuses is dropped and named (see {@link ReadBundleOptions}).
 */
export async function existingBundle(
  dir: string,
  options: ReadBundleOptions = {},
): Promise<ReleaseBundle | undefined> {
  let bundle: ReleaseBundle;
  try {
    bundle = await readBundle(dir, options);
  } catch (error) {
    if (error instanceof Error && isMissing(error.cause)) return undefined;
    throw error;
  }
  return detectEdits(dir, bundle);
}

/**
 * Generated files with each one a person edited replaced by their text, matched to text
 * overrides the same way `detectEdits` records them.
 */
export function applyTextOverrides(
  dir: string,
  generated: Readonly<Record<string, string>>,
  overrides: readonly Override[],
): { files: Record<string, string>; kept: string[] } {
  const files = { ...generated };
  const kept: string[] = [];
  for (const override of overrides) {
    if (override.kind !== "text") continue;
    const target = matchKey(dir, override.target);
    if (target === undefined) continue;
    const name = Object.keys(files).find((file) => matchKey(dir, file) === target);
    if (name === undefined) continue;
    files[name] = override.value;
    if (!kept.includes(name)) kept.push(name);
  }
  return { files, kept };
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

/** For other manifests in a bundle folder (a roundup's `roundup.json`), written the same way. */
export { decodeText, locate, refuseFolderConflicts, refuseSymlinks };
