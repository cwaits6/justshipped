// SPDX-License-Identifier: Apache-2.0
// The notes for the people who asked for a change (`outputs.requesters`) live in
// `internal/requesters/<item>.json`, one file per item. They hold personal data (names, emails,
// handles), so on top of the `internal/` rules every public place follows, this folder is kept
// out even where `internal/` is let in: the folder and zip targets with `include_internal`, the
// studio's file routes and listing. Only this module reads and writes it.
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { RequesterNotes } from "@justshipped/sdk";
import { insideBundle, linkOnBundlePath } from "./links";
import { comparedPath, safeJoin } from "./paths";

/** The folder, bundle-relative: inside `internal/`, so every `internal/` rule holds too. */
export const REQUESTERS_DIR = "internal/requesters";

/** The most note files read from one bundle. */
export const MAX_REQUESTER_FILES = 500;
/** The most bytes one note file may have to be read. */
const MAX_FILE_BYTES = 1024 * 1024;
/** What a file this module writes is called: a slug, `.json`. */
const FILE_NAME = /^[a-z0-9][a-z0-9-]{0,79}\.json$/;

/**
 * Whether a bundle-relative path is the requesters folder or inside it. Compared without case
 * and in the form `comparedPath` gives, as `isInternalPath` does; a path that leaves the bundle
 * counts, so it is kept off everything.
 */
export function isRequesterPath(path: string): boolean {
  const key = comparedPath(path);
  return key === undefined || key === REQUESTERS_DIR || key.startsWith(`${REQUESTERS_DIR}/`);
}

/**
 * The file name for an item: its id made into a slug of `[a-z0-9-]`, at most 60 characters,
 * with `-2`, `-3`, ... when `taken` already has it. Never built from collected text otherwise.
 */
export function requesterFileName(itemId: string, taken: ReadonlySet<string>): string {
  const slug =
    itemId
      .toLowerCase()
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/, "") || "item";
  let name = `${slug}.json`;
  for (let n = 2; taken.has(name); n++) name = `${slug}-${n}.json`;
  return name;
}

/**
 * Every note file of the bundle, by file name, parsed. Nothing when the folder is missing; a
 * file that is not a note file, is too large, or does not parse is skipped. A symlink on the
 * way is refused, as everywhere in a bundle.
 */
export async function readRequesterNotes(dir: string): Promise<Map<string, RequesterNotes>> {
  const found = new Map<string, RequesterNotes>();
  let names: string[];
  try {
    if (await linkOnBundlePath(dir, REQUESTERS_DIR)) {
      throw new Error(`Refusing ${REQUESTERS_DIR}: it passes through a symlink`);
    }
    const entries = await readdir(safeJoin(dir, REQUESTERS_DIR), { withFileTypes: true });
    names = entries
      .filter((entry) => entry.isFile() && FILE_NAME.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .slice(0, MAX_REQUESTER_FILES);
  } catch (error) {
    if (isMissing(error)) return found;
    throw error;
  }
  for (const name of names) {
    const path = await insideBundle(dir, `${REQUESTERS_DIR}/${name}`);
    if ((await lstat(path)).size > MAX_FILE_BYTES) continue;
    let value: unknown;
    try {
      value = JSON.parse(await readFile(path, "utf8"));
    } catch {
      continue;
    }
    const parsed = RequesterNotes.safeParse(value);
    if (parsed.success) found.set(name, parsed.data);
  }
  return found;
}

/** The text a note file is written as. */
export function requesterNotesText(notes: RequesterNotes): string {
  return `${JSON.stringify(notes, null, 2)}\n`;
}

/**
 * Writes this run's note files and removes the note files it no longer makes. Each file is
 * written beside and renamed into place. A symlink on the way is refused.
 */
export async function saveRequesterNotes(
  dir: string,
  files: ReadonlyMap<string, RequesterNotes>,
): Promise<void> {
  for (const name of files.keys()) {
    if (!FILE_NAME.test(name)) throw new Error("Refusing a requester note file name");
  }
  const earlier = await readdir(safeJoin(dir, REQUESTERS_DIR)).catch((error: unknown) => {
    if (isMissing(error)) return [] as string[];
    throw error;
  });
  if (files.size > 0) {
    if (await linkOnBundlePath(dir, REQUESTERS_DIR, { missingOk: true })) {
      throw new Error(`Refusing ${REQUESTERS_DIR}: it passes through a symlink`);
    }
    await mkdir(safeJoin(dir, REQUESTERS_DIR), { recursive: true });
  }
  for (const [name, notes] of files) {
    const rel = `${REQUESTERS_DIR}/${name}`;
    if (await linkOnBundlePath(dir, rel, { missingOk: true })) {
      throw new Error(`Refusing ${rel}: it passes through a symlink`);
    }
    const path = safeJoin(dir, rel);
    const temp = `${path}.${crypto.randomUUID()}.tmp`;
    try {
      await writeFile(temp, requesterNotesText(notes), { mode: 0o600 });
      await rename(temp, path);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }
  for (const name of earlier) {
    if (!FILE_NAME.test(name) || files.has(name)) continue;
    await rm(await insideBundle(dir, `${REQUESTERS_DIR}/${name}`), { force: true });
  }
}

/**
 * Removes the bundle's requesters folder and every note in it: a run with the output off, or a
 * fresh one, leaves no notes behind. Nothing when the folder is missing. A symlink on the way,
 * the folder itself included, is refused, so nothing outside the bundle is touched; `rm` does
 * not follow a link inside the folder.
 */
export async function removeRequesterNotes(dir: string): Promise<void> {
  if (await linkOnBundlePath(dir, REQUESTERS_DIR, { missingOk: true })) {
    throw new Error(`Refusing ${REQUESTERS_DIR}: it passes through a symlink`);
  }
  await rm(safeJoin(dir, REQUESTERS_DIR), { recursive: true, force: true });
}

function isMissing(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}
