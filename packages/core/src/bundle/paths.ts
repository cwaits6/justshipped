// SPDX-License-Identifier: Apache-2.0
import { extname, isAbsolute, relative, resolve, sep, win32 } from "node:path";
import { looksLikeSecret } from "./secrets";

/**
 * Joins a bundle-relative path onto `root`, refusing anything that could land outside it.
 * Paths can come from a hand-edited `release.json`, so they are treated as untrusted.
 */
export function safeJoin(root: string, rel: string): string {
  if (rel === "") throw new Error("Refusing an empty bundle path");
  if (rel.includes("\0")) throw new Error("Refusing a bundle path that contains a NUL byte");
  if (isAbsolute(rel) || win32.isAbsolute(rel)) {
    throw new Error(`Refusing an absolute bundle path: ${shownPath(rel)}`);
  }
  if (rel.split(/[\\/]/).includes("..")) {
    throw new Error(`Refusing a bundle path with a ".." segment: ${shownPath(rel)}`);
  }
  const base = resolve(root);
  const joined = resolve(base, rel);
  const fromBase = relative(base, joined);
  if (
    fromBase === "" ||
    fromBase === ".." ||
    fromBase.startsWith(`..${sep}`) ||
    isAbsolute(fromBase)
  ) {
    throw new Error(`Refusing a bundle path outside the bundle: ${shownPath(rel)}`);
  }
  return joined;
}

/** A single, separator-free folder name for any version string: `api/v2.0.0` → `api-v2.0.0`. */
export function bundleFolderName(version: string): string {
  const name = version.replace(/[^A-Za-z0-9._@+-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "");
  if (name === "") {
    throw new Error(`Version ${JSON.stringify(version)} has no characters usable in a folder name`);
  }
  return name;
}

/** The first configured language keeps the plain name; others get `.<lang>` before the extension. */
export function localizedPath(file: string, lang: string, languages: readonly string[]): string {
  if (!languages.includes(lang)) {
    throw new Error(`Language ${JSON.stringify(lang)} is not one of the configured languages`);
  }
  if (lang === languages[0]) return file;
  const ext = extname(file);
  return `${file.slice(0, file.length - ext.length)}.${lang}${ext}`;
}

/** A bundle path quoted for an error message, unless it is shaped like a credential. */
export function shownPath(rel: string): string {
  return looksLikeSecret(rel) ? "(a path shaped like a secret)" : JSON.stringify(rel);
}
