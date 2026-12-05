// SPDX-License-Identifier: Apache-2.0
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { linkOnBundlePath } from "@justshipped/core";
import type { RepoFile } from "./hosts/types";

/** A separator-free form of any version string, safe inside a path or a branch name. */
export function safeVersion(version: string): string {
  const name = version.replace(/[^A-Za-z0-9._@+-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "");
  if (name === "") {
    throw new Error(`Version ${JSON.stringify(version)} has no characters usable in a path`);
  }
  return name;
}

/**
 * A relative path with forward slashes, or an error. Paths come from settings and from a
 * `release.json` a person can edit, so nothing may climb out of the repository or the bundle.
 */
export function repoPath(value: string): string {
  const shown = JSON.stringify(value);
  if (value.trim() === "") throw new Error("Refusing an empty path");
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error("Refusing a path that contains a control character");
  }
  if (/^[\\/]/.test(value) || /^[A-Za-z]:/.test(value)) {
    throw new Error(`Refusing an absolute path: ${shown}`);
  }
  // Percent-encoded dots and slashes are refused too, in case a host decodes a path it is given.
  if (/%(2e|2f|5c)/i.test(value)) {
    throw new Error(`Refusing a path with a percent-encoded dot or slash: ${shown}`);
  }
  const segments = value.split(/[\\/]/).filter((segment) => segment !== "" && segment !== ".");
  if (segments.includes("..")) throw new Error(`Refusing a path with a ".." segment: ${shown}`);
  if (segments.some((segment) => segment.toLowerCase() === ".git")) {
    throw new Error(`Refusing a path inside .git: ${shown}`);
  }
  if (segments.length === 0) throw new Error(`Refusing a path that names no file: ${shown}`);
  return segments.join("/");
}

/** A head or base branch name that is a valid git ref and safe in a URL. */
export function branchName(value: string): string {
  const ok =
    /^[A-Za-z0-9._@+/-]+$/.test(value) &&
    !/^[-/.]|[/.]$|\.\.|\/\/|\/\.|@\{|\.lock(\/|$)/.test(value) &&
    value !== "@";
  if (!ok) throw new Error(`Not a usable branch name: ${JSON.stringify(value)}`);
  return value;
}

export interface FileSettings {
  copy?: Record<string, string> | undefined;
  bundle_dir: string;
}

/**
 * The files to commit: the entries of `copy` (bundle file → repository path), or without it
 * every file of the bundle under `bundle_dir`. `{version}` is replaced in repository paths.
 */
export async function bundleFiles(
  dir: string,
  version: string,
  settings: FileSettings,
): Promise<RepoFile[]> {
  const versioned = (path: string) => path.replaceAll("{version}", safeVersion(version));
  const pairs: { from: string; to: string }[] = [];
  if (settings.copy !== undefined) {
    for (const [from, to] of Object.entries(settings.copy)) {
      pairs.push({ from: repoPath(from), to: repoPath(versioned(to)) });
    }
  } else {
    const root = repoPath(versioned(settings.bundle_dir));
    for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
      if (!entry.isFile()) continue;
      const from = repoPath(relative(dir, join(entry.parentPath, entry.name)));
      pairs.push({ from, to: `${root}/${from}` });
    }
  }
  if (pairs.length === 0) throw new Error("The bundle has no files to commit");
  pairs.sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0));
  const files: RepoFile[] = [];
  for (const [index, { from, to }] of pairs.entries()) {
    if (pairs[index - 1]?.to === to) {
      throw new Error(`Two bundle files map to the same path: ${JSON.stringify(to)}`);
    }
    files.push({ path: to, bytes: await readBundleFile(dir, from) });
  }
  return files;
}

/**
 * Reads a bundle-relative file, refusing one that is a symlink or under one, since a link
 * could take the read outside the bundle.
 */
export async function readBundleFile(dir: string, rel: string): Promise<Uint8Array> {
  const path = repoPath(rel);
  let linked: boolean;
  try {
    linked = await linkOnBundlePath(dir, path);
  } catch {
    throw new Error(`The bundle has no file ${JSON.stringify(rel)}`);
  }
  if (linked) {
    throw new Error(
      `Refusing a bundle file that is a symlink, or under one, which could lead outside the bundle: ${JSON.stringify(rel)}`,
    );
  }
  return new Uint8Array(await readFile(join(dir, ...path.split("/"))));
}
