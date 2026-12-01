// SPDX-License-Identifier: Apache-2.0
import type { Dirent } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { type Override, ReleaseBundle } from "@justshipped/sdk";
import { sha256Hex } from "./hash";
import { safeJoin } from "./paths";
import { assertNoSecrets } from "./secrets";

const RELEASE_JSON = "release.json";

type TextOverride = Extract<Override, { kind: "text" }>;

/**
 * Writes every file, records its hash, then writes `release.json` last through a temp file
 * and a rename, so a crash never leaves a partial `release.json` describing missing files.
 * Paths, secrets, and the bundle are all checked before anything is written.
 * Returns the bundle exactly as written.
 */
export async function writeBundle(
  dir: string,
  bundle: ReleaseBundle,
  files: Readonly<Record<string, string | Uint8Array<ArrayBuffer>>>,
): Promise<ReleaseBundle> {
  const encoder = new TextEncoder();
  const fileHashes = { ...bundle.fileHashes };
  const planned: { path: string; bytes: Uint8Array<ArrayBuffer> }[] = [];
  for (const [rel, content] of Object.entries(files)) {
    if (rel === RELEASE_JSON) throw new Error(`${RELEASE_JSON} is written from the bundle itself`);
    const path = safeJoin(dir, rel);
    if (typeof content === "string") assertNoSecrets(content, rel);
    const bytes = typeof content === "string" ? encoder.encode(content) : content;
    fileHashes[rel] = await sha256Hex(bytes);
    planned.push({ path, bytes });
  }
  const written = validate(dir, { ...bundle, fileHashes });
  const json = `${JSON.stringify(written, null, 2)}\n`;
  assertNoSecrets(json, RELEASE_JSON);

  await mkdir(dir, { recursive: true });
  for (const { path, bytes } of planned) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
  const temp = safeJoin(dir, `.${RELEASE_JSON}.${crypto.randomUUID()}.tmp`);
  try {
    await writeFile(temp, json);
    await rename(temp, safeJoin(dir, RELEASE_JSON));
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return written;
}

/** Reads and validates `release.json`, naming the bundle and the offending key on failure. */
export async function readBundle(dir: string): Promise<ReleaseBundle> {
  let text: string;
  try {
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
  const key = issue?.path.length ? issue.path.join(".") : "(root)";
  throw new Error(`Bundle ${dir}: ${RELEASE_JSON} has an invalid "${key}": ${issue?.message}`);
}

/**
 * Turns every generated file a person has since edited into a text override, so the edit
 * survives regeneration. A newer edit of the same file replaces its earlier override.
 */
export async function detectEdits(dir: string, bundle: ReleaseBundle): Promise<ReleaseBundle> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const edits: TextOverride[] = [];
  for (const [rel, hash] of Object.entries(bundle.fileHashes)) {
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await readFile(safeJoin(dir, rel));
    } catch (error) {
      if (isMissing(error)) continue;
      throw error;
    }
    if ((await sha256Hex(bytes)) === hash) continue;
    let value: string;
    try {
      value = decoder.decode(bytes);
    } catch {
      // Binary files (images) are re-rendered from their sidecars, not kept as text.
      continue;
    }
    edits.push({ kind: "text", target: rel, value });
  }
  return { ...bundle, overrides: mergeTextOverrides(bundle.overrides, edits) };
}

function mergeTextOverrides(
  existing: readonly Override[],
  edits: readonly TextOverride[],
): Override[] {
  const merged = [...existing];
  for (const edit of edits) {
    const at = merged.findIndex((o) => o.kind === "text" && o.target === edit.target);
    if (at === -1) merged.push(edit);
    else merged[at] = edit;
  }
  return merged;
}

/** The bundle with the latest `generatedAt` under `bundleDir`, skipping folders that are not bundles. */
export async function newestBundle(
  bundleDir: string,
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
    const bundle = await readBundle(dir).catch(() => undefined);
    if (!bundle) continue;
    const at = Date.parse(bundle.generatedAt);
    if (!newest || at > newest.at) newest = { dir, bundle, at };
  }
  return newest && { dir: newest.dir, bundle: newest.bundle };
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
