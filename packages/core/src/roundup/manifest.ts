// SPDX-License-Identifier: Apache-2.0
// `roundup.json` IO. A roundup folder is written the way a release bundle is: every file is
// checked (path, symlinks, credentials) before any is written, each is hashed, and the
// manifest goes last through a temp file and a rename. Edits are found the same way too.
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { RoundupBundle } from "@justshipped/sdk";
import {
  decodeText,
  detectEdits,
  locate,
  refuseFolderConflicts,
  refuseLinkedFolder,
  refuseSymlinks,
} from "../bundle/bundle";
import { sha256Hex } from "../bundle/hash";
import { safeJoin, shownPath } from "../bundle/paths";
import { assertNoSecrets, looksLikeSecret } from "../bundle/secrets";
import { trimEndChars } from "../outputs/trim";

export const ROUNDUP_JSON = "roundup.json";
/** The folder under `bundle_dir` that holds one folder per roundup. */
export const ROUNDUPS_DIR = "roundups";
const TEMP_PREFIX = `.${ROUNDUP_JSON}.`;

/** The key of a roundup file, refusing the manifest's own name and its temp files. */
function roundupKey(dir: string, rel: string): { path: string; key: string } {
  const located = locate(dir, rel);
  const head = trimEndChars((located.key.split("/")[0] ?? "").toLowerCase(), ". ");
  if (head === ROUNDUP_JSON || head.startsWith(TEMP_PREFIX)) {
    throw new Error(`${shownPath(rel)} is reserved for the roundup's own ${ROUNDUP_JSON}`);
  }
  return located;
}

/** Whether `dir` holds a roundup: a `roundup.json` that is a plain file, reached through no link. */
export async function isRoundupFolder(dir: string): Promise<boolean> {
  try {
    await refuseSymlinks(dir, ROUNDUP_JSON);
    return (await lstat(safeJoin(dir, ROUNDUP_JSON))).isFile();
  } catch {
    return false;
  }
}

/** Reads and validates `roundup.json`, naming the folder and the offending key on failure. */
export async function readRoundup(dir: string): Promise<RoundupBundle> {
  let text: string;
  try {
    await refuseSymlinks(dir, ROUNDUP_JSON);
    text = await readFile(safeJoin(dir, ROUNDUP_JSON), "utf8");
  } catch (error) {
    throw new Error(`Roundup ${dir} has no readable ${ROUNDUP_JSON}`, { cause: error });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`Roundup ${dir}: ${ROUNDUP_JSON} is not valid JSON`);
  }
  return validate(dir, raw);
}

function validate(dir: string, raw: unknown): RoundupBundle {
  const parsed = RoundupBundle.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const path = issue?.path.length ? issue.path.join(".") : "(root)";
  const key = looksLikeSecret(path) ? "key shaped like a secret" : path;
  throw new Error(`Roundup ${dir}: ${ROUNDUP_JSON} has an invalid "${key}": ${issue?.message}`);
}

/** The roundup already written in `dir`, with a person's edits turned into text overrides. */
export async function existingRoundup(dir: string): Promise<RoundupBundle | undefined> {
  let roundup: RoundupBundle;
  try {
    roundup = await readRoundup(dir);
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined;
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined;
    throw error;
  }
  return detectEdits(dir, roundup);
}

/**
 * Writes every file and records its hash, then `roundup.json` last through a temp file and a
 * rename. As `writeBundle`: everything is checked before anything is written, and the folder
 * has one writer at a time. Returns the manifest as written.
 */
export async function writeRoundup(
  dir: string,
  roundup: RoundupBundle,
  files: Readonly<Record<string, string | Uint8Array<ArrayBuffer>>>,
): Promise<RoundupBundle> {
  const encoder = new TextEncoder();
  const hashes: Record<string, string> = {};
  const seen = new Set<string>();
  const planned: { path: string; bytes: Uint8Array<ArrayBuffer> }[] = [];
  const inputs = Object.entries(files).map(([rel, content]) => ({
    rel,
    content,
    bytes: typeof content === "string" ? encoder.encode(content) : new Uint8Array(content),
  }));
  for (const { rel, content, bytes } of inputs) {
    const { path, key } = roundupKey(dir, rel);
    await refuseSymlinks(dir, key);
    await refuseFolderConflicts(dir, key);
    const folded = key.toLowerCase();
    if (seen.has(folded)) throw new Error(`${shownPath(rel)} names a file given twice`);
    seen.add(folded);
    if (typeof content === "string") {
      assertNoSecrets(content, key);
    } else {
      // As `writeBundle` reads binary files: as text (UTF-16 included) and as Latin-1.
      const latin1 = new TextDecoder("latin1").decode(bytes);
      assertNoSecrets((decodeText(bytes) ?? latin1).replaceAll("\0", ""), key);
      assertNoSecrets(latin1.replaceAll("\0", ""), key);
    }
    hashes[key] = await sha256Hex(bytes);
    planned.push({ path, bytes });
  }
  for (const folded of seen) {
    const parts = folded.split("/");
    for (let i = 1; i < parts.length; i++) {
      if (seen.has(parts.slice(0, i).join("/"))) {
        throw new Error(`${shownPath(parts.slice(0, i).join("/"))} is both a file and a folder`);
      }
    }
  }
  const kept: Record<string, string> = {};
  for (const [rel, hash] of Object.entries(roundup.fileHashes)) {
    let key: string;
    try {
      key = roundupKey(dir, rel).key;
    } catch {
      continue;
    }
    const folded = key.toLowerCase();
    const overlaps = [...seen].some(
      (written) => written.startsWith(`${folded}/`) || folded.startsWith(`${written}/`),
    );
    if (!seen.has(folded) && !overlaps) kept[key] = hash;
  }
  const written = validate(dir, { ...roundup, fileHashes: { ...kept, ...hashes } });
  const json = `${JSON.stringify(written, null, 2)}\n`;
  assertNoSecrets(json, ROUNDUP_JSON);

  await refuseLinkedFolder(dir);
  await mkdir(dir, { recursive: true });
  for (const { path, bytes } of planned) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
  const temp = join(dir, `${TEMP_PREFIX}${crypto.randomUUID()}.tmp`);
  try {
    await writeFile(temp, json);
    await rename(temp, safeJoin(dir, ROUNDUP_JSON));
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  return written;
}
