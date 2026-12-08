// SPDX-License-Identifier: Apache-2.0
// The docs pages `outputs.docs.paths` names, read from the repository. Every path a docs
// update uses (the page it edits, the bundle file it writes, the repository file the pull
// request commits) is built from this listing, never from model or collected text.
import type { Dirent } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { isAbsolute, join, resolve, win32 } from "node:path";
import picomatch from "picomatch";
import { looksLikeSecret } from "../bundle/secrets";

/** One Markdown or MDX page of the app's docs. */
export interface DocsPage {
  /** Repository-relative, with `/` separators. */
  path: string;
  text: string;
  mdx: boolean;
}

export interface DocsLimits {
  /** Pages listed, at most. */
  maxPages: number;
  /** A larger page is skipped. */
  maxBytes: number;
  /** Folders below each docs path that are opened, at most. */
  maxDepth: number;
}

export const DOCS_LIMITS: DocsLimits = { maxPages: 500, maxBytes: 200_000, maxDepth: 8 };

const PAGE = /\.(md|mdx)$/i;

/**
 * A docs path from the config as plain repository-relative segments, or `undefined` for one
 * that is absolute, climbs with `..`, names `.git`, or has a segment that is not a plain name
 * (control characters or `{version}`).
 */
export function docsRoot(value: string): string[] | undefined {
  if (value.includes("\0") || isAbsolute(value) || win32.isAbsolute(value)) return undefined;
  const segments = value.split(/[\\/]/).filter((segment) => segment !== "" && segment !== ".");
  if (segments.includes("..")) return undefined;
  if (segments.some((segment) => segment.toLowerCase() === ".git")) return undefined;
  if (!segments.every(plainName)) return undefined;
  return segments;
}

/** Whether `path`, repository-relative, lies under one of `paths` (each run through `docsRoot`). */
export function underDocsPaths(path: string, paths: readonly string[]): boolean {
  const page = docsRoot(path);
  if (page === undefined || page.length === 0 || page.join("/") !== path) return false;
  return paths.some((value) => {
    const root = docsRoot(value);
    if (root === undefined || root.length === 0 || root.length > page.length) return false;
    return root.every((segment, index) => segment === page[index]);
  });
}

/** A name safe to show and to join: no control characters or separators. */
function plainName(name: string): boolean {
  // `{version}` would be replaced in the path the pull-request target commits to.
  if (name.length > 255 || name.includes("{version}")) return false;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
  return !/[\u0000-\u001f\u007f\\/]/.test(name);
}

/** True when any entry from `cwd` down to `segments` is a symbolic link (or is missing). */
async function linkOnPath(cwd: string, segments: readonly string[]): Promise<boolean> {
  let at = resolve(cwd);
  for (const segment of segments) {
    at = join(at, segment);
    const stat = await lstat(at).catch(() => undefined);
    if (stat === undefined || stat.isSymbolicLink()) return true;
  }
  return false;
}

export interface ListedPages {
  pages: DocsPage[];
  warnings: string[];
}

/**
 * The Markdown and MDX pages under each of `paths`, relative to the repository at `cwd`. A path
 * that is absolute, climbs out with `..`, or leads through a symbolic link is refused with a
 * warning; inside, links are neither listed nor followed and hidden folders and `node_modules`
 * are skipped. A page matching `exclude` (the model's `exclude_paths`), too large, not UTF-8 or
 * holding text shaped like a credential is left out, the last with a warning, so its text never
 * reaches a prompt or the bundle.
 */
export async function listDocsPages(
  cwd: string,
  paths: readonly string[],
  options: { exclude?: readonly string[]; limits?: DocsLimits } = {},
): Promise<ListedPages> {
  const limits = options.limits ?? DOCS_LIMITS;
  const excluded = picomatch([...(options.exclude ?? [])], { dot: true });
  const pages: DocsPage[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

  const take = async (segments: readonly string[]): Promise<void> => {
    const path = segments.join("/");
    const folded = path.toLowerCase();
    if (seen.has(folded) || !PAGE.test(path)) return;
    seen.add(folded);
    if (options.exclude !== undefined && options.exclude.length > 0 && excluded(path)) return;
    const file = join(resolve(cwd), ...segments);
    const stat = await lstat(file).catch(() => undefined);
    if (stat === undefined || !stat.isFile() || stat.size > limits.maxBytes) return;
    let text: string;
    try {
      text = decoder.decode(await readFile(file));
    } catch {
      return;
    }
    if (looksLikeSecret(text)) {
      warnings.push(
        `Docs page ${path} holds text shaped like a credential, so it was not sent to the model or edited.`,
      );
      return;
    }
    pages.push({ path, text, mdx: /\.mdx$/i.test(path) });
  };

  for (const value of paths) {
    if (pages.length >= limits.maxPages) break;
    const root = docsRoot(value);
    if (root === undefined || root.length === 0) {
      warnings.push(
        `outputs.docs.paths ${JSON.stringify(value)} is not a plain relative path inside the repository, so it was skipped.`,
      );
      continue;
    }
    if (await linkOnPath(cwd, root)) {
      warnings.push(
        `outputs.docs.paths ${JSON.stringify(value)} is missing or leads through a symbolic link, so it was skipped.`,
      );
      continue;
    }
    const stat = await lstat(join(resolve(cwd), ...root));
    if (stat.isFile()) {
      await take(root);
      continue;
    }
    if (!stat.isDirectory()) continue;
    let queue: { segments: string[]; depth: number }[] = [{ segments: root, depth: 0 }];
    while (queue.length > 0 && pages.length < limits.maxPages) {
      const next: typeof queue = [];
      for (const folder of queue) {
        let entries: Dirent[];
        try {
          entries = await readdir(join(resolve(cwd), ...folder.segments), { withFileTypes: true });
        } catch {
          continue;
        }
        entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const entry of entries) {
          if (pages.length >= limits.maxPages) break;
          if (!plainName(entry.name) || entry.name === "." || entry.name === "..") continue;
          // A link is neither listed nor followed, wherever it points.
          if (entry.isSymbolicLink()) continue;
          const segments = [...folder.segments, entry.name];
          if (entry.isDirectory()) {
            const skip = entry.name.startsWith(".") || entry.name === "node_modules";
            if (!skip && folder.depth < limits.maxDepth) {
              next.push({ segments, depth: folder.depth + 1 });
            }
          } else if (entry.isFile()) {
            await take(segments);
          }
        }
      }
      queue = next;
    }
  }
  return { pages, warnings };
}
