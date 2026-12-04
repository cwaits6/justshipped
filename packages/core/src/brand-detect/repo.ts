// SPDX-License-Identifier: Apache-2.0
import { constants, type Dirent, type Stats } from "node:fs";
import { type FileHandle, lstat, open, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep, win32 } from "node:path";

/** A regular file found in the repository, by its path relative to the root, with `/` separators. */
export interface RepoFile {
  path: string;
  size: number;
}

/**
 * What brand detection reads the repository through. The default one confines every read to
 * the repository; tests and other hosts can pass their own.
 */
export interface RepoReader {
  /** The repository's files, shallowest first, within the walk's limits. */
  list(): Promise<RepoFile[]>;
  /** A file's bytes, or `undefined` when it is missing, not a plain file, or larger than `maxBytes`. */
  read(path: string, maxBytes: number): Promise<Uint8Array | undefined>;
}

export interface WalkLimits {
  /** Folders below the root that are opened, at most. */
  maxDepth: number;
  /** Files listed, at most. */
  maxFiles: number;
  /** Folders opened, at most. */
  maxDirs: number;
}

export const DEFAULT_WALK_LIMITS: WalkLimits = { maxDepth: 8, maxFiles: 20_000, maxDirs: 3_000 };

/** Folders that hold dependencies, build output, caches or vendored code, never the app's own brand. */
const SKIPPED_DIRS = new Set([
  "node_modules",
  "bower_components",
  "jspm_packages",
  "vendor",
  "vendors",
  "third_party",
  "third-party",
  "external",
  "dist",
  "build",
  "out",
  "output",
  "target",
  "coverage",
  "tmp",
  "temp",
  "pods",
  "carthage",
  "deriveddata",
  "intermediates",
  "generated",
  "__pycache__",
  "venv",
  "site-packages",
]);

function skipDir(name: string): boolean {
  // Hidden folders (.git, .next, .cache, .gradle, ...) are skipped, except .github.
  if (name.startsWith(".") && name !== ".github") return true;
  return SKIPPED_DIRS.has(name.toLowerCase());
}

/** A name that is safe to show and to join: no control characters or separators. */
function plainName(name: string): boolean {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
  return name.length <= 255 && !/[\u0000-\u001f\u007f\\]/.test(name);
}

function inside(root: string, real: string): boolean {
  const rel = relative(root, real);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Reads the repository at `cwd`. Symbolic links are never followed, so nothing outside the
 * repository is listed or read, and every file is checked again when it is read.
 */
export function repoReader(cwd: string, limits: WalkLimits = DEFAULT_WALK_LIMITS): RepoReader {
  let rootPromise: Promise<string> | undefined;
  const root = () => {
    rootPromise ??= realpath(cwd);
    return rootPromise;
  };

  return {
    async list() {
      const base = await root();
      const files: RepoFile[] = [];
      let queue: { abs: string; rel: string; depth: number }[] = [{ abs: base, rel: "", depth: 0 }];
      let dirs = 0;
      while (queue.length > 0 && files.length < limits.maxFiles) {
        const next: typeof queue = [];
        for (const dir of queue) {
          if (dirs >= limits.maxDirs || files.length >= limits.maxFiles) break;
          dirs++;
          let entries: Dirent[];
          try {
            entries = await readdir(dir.abs, { withFileTypes: true });
          } catch {
            continue;
          }
          entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
          for (const entry of entries) {
            if (!plainName(entry.name)) continue;
            const rel = dir.rel === "" ? entry.name : `${dir.rel}/${entry.name}`;
            const abs = join(dir.abs, entry.name);
            // A link is neither listed nor followed, wherever it points.
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
              if (dir.depth < limits.maxDepth && !skipDir(entry.name)) {
                next.push({ abs, rel, depth: dir.depth + 1 });
              }
            } else if (entry.isFile()) {
              let size = 0;
              try {
                size = (await lstat(abs)).size;
              } catch {
                continue;
              }
              files.push({ path: rel, size });
              if (files.length >= limits.maxFiles) break;
            }
          }
        }
        queue = next;
      }
      return files;
    },

    async read(path, maxBytes) {
      if (
        path === "" ||
        path.includes("\0") ||
        isAbsolute(path) ||
        win32.isAbsolute(path) ||
        path.split(/[\\/]/).some((part) => part === ".." || part === "." || part === "")
      ) {
        return undefined;
      }
      const base = await root();
      // Every part of the path must be a real folder or file, never a link.
      const parts = path.split("/");
      let current = base;
      for (const [index, part] of parts.entries()) {
        current = join(current, part);
        let info: Stats;
        try {
          info = await lstat(current);
        } catch {
          return undefined;
        }
        if (info.isSymbolicLink()) return undefined;
        const last = index === parts.length - 1;
        if (last ? !info.isFile() : !info.isDirectory()) return undefined;
        if (last && info.size > maxBytes) return undefined;
      }
      let real: string;
      try {
        real = await realpath(current);
      } catch {
        return undefined;
      }
      if (!inside(base, real)) return undefined;
      let handle: FileHandle;
      try {
        // O_NOFOLLOW where the platform has it: a link swapped in after the checks is refused.
        handle = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      } catch {
        return undefined;
      }
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > maxBytes) return undefined;
        const buffer = new Uint8Array(Math.min(info.size, maxBytes) + 1);
        let filled = 0;
        while (filled < buffer.length) {
          const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
          if (bytesRead === 0) break;
          filled += bytesRead;
        }
        if (filled > maxBytes) return undefined;
        return buffer.subarray(0, filled);
      } finally {
        await handle.close();
      }
    },
  };
}
