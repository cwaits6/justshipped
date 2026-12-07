// SPDX-License-Identifier: Apache-2.0
import { isAbsolute, posix, relative, resolve, sep, win32 } from "node:path";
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

/**
 * One form for comparing bundle-relative paths: forward slashes, `.` and `..` segments resolved,
 * no leading `./` or `/`, lower case, so `./post.md`, `sub/../post.md` and `POST.md` all read as
 * `post.md`. A path that leaves the bundle, such as `../post.md`, has no compared form:
 * `undefined`.
 */
export function comparedPath(path: string): string | undefined {
  const normal = posix.normalize(path.replace(/\\/g, "/")).replace(/^(?:\.\/|\/)+/, "");
  if (normal === ".." || normal.startsWith("../")) return undefined;
  return (normal === "." ? "" : normal.replace(/\/+$/, "")).toLowerCase();
}

/** A single, separator-free folder name for any version string: `api/v2.0.0` → `api-v2.0.0`. */
export function bundleFolderName(version: string): string {
  const name = version.replace(/[^A-Za-z0-9._@+-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "");
  if (name === "") {
    throw new Error(`Version ${JSON.stringify(version)} has no characters usable in a folder name`);
  }
  return name;
}

/** A language tag a bundle folder may be named after, as the config schema checks it. */
const LANGUAGE_FOLDER = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

/**
 * The first configured language keeps the plain path; every other one puts the file under a
 * folder named for it: `fr/changelog.md`, `fr/social/x.md`, `fr/images/feature-card-x.png`.
 */
export function localizedPath(file: string, lang: string, languages: readonly string[]): string {
  if (!languages.includes(lang)) {
    throw new Error(`Language ${JSON.stringify(lang)} is not one of the configured languages`);
  }
  if (lang === languages[0]) return file;
  if (!LANGUAGE_FOLDER.test(lang)) {
    throw new Error(`Language ${JSON.stringify(lang)} is not a language tag such as fr or pt-BR`);
  }
  return `${lang}/${file}`;
}

/** A bundle path quoted for an error message, unless it is shaped like a credential. */
export function shownPath(rel: string): string {
  return looksLikeSecret(rel) ? "(a path shaped like a secret)" : JSON.stringify(rel);
}
