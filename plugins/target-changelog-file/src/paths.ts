// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, lstat, mkdir, open, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { BundleHandle, Ctx } from "@justshipped/sdk";

/**
 * The repository a path from the config must stay in: the nearest folder at or above the
 * working directory that holds `.git`, or the working directory when none does. Symlinks resolved.
 */
export async function repositoryRoot(cwd: string): Promise<string> {
  const start = await realpath(cwd);
  for (let folder = start; ; folder = dirname(folder)) {
    if (await exists(join(folder, ".git"))) return folder;
    if (dirname(folder) === folder) return start;
  }
}

/**
 * Where a file named by the config is written, symlinks resolved. Refused when it resolves
 * outside the repository (also through a symlink), when a symlink on the way leads nowhere,
 * when the file's own name is a symlink, or when it is in the bundle.
 */
export async function confinedFile(
  ctx: Ctx,
  handle: BundleHandle,
  path: string,
  setting: string,
): Promise<string> {
  const refuse = (why: string) => new Error(`Refusing ${setting} ${JSON.stringify(path)}: ${why}`);
  const root = await repositoryRoot(ctx.cwd);
  const lexical = resolve(ctx.cwd, path);
  let real: string;
  try {
    real = await realDestination(lexical);
  } catch (error) {
    if (error instanceof DanglingLink) throw refuse(`${error.path} is a symlink to nothing`);
    throw error;
  }
  if (!isInside(root, real)) {
    throw refuse(`it resolves outside the repository (${root}), symlinks followed`);
  }
  for (const bundle of await bundleRoots(handle)) {
    if (isInside(bundle, real)) throw refuse("it is inside the bundle");
  }
  if (await isLink(lexical)) throw refuse("it is a symlink");
  if (real === root) throw refuse("it names the repository itself");
  return real;
}

/** The folders a write may not land in: the bundle handed over and, for a copy, the bundle's own. */
async function bundleRoots(handle: BundleHandle): Promise<string[]> {
  const roots = [await realpath(handle.dir)];
  if (handle.source !== undefined) roots.push(await realpath(handle.source));
  return roots;
}

export function isInside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** A symlink on the way to a destination whose target does not exist. */
class DanglingLink extends Error {
  constructor(readonly path: string) {
    super(`${path} is a symlink`);
  }
}

/** Realpath of the deepest part that exists, plus the part that does not exist yet. */
async function realDestination(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (await isLink(path)) throw new DanglingLink(path);
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(await realDestination(parent), basename(path));
  }
}

async function isLink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** The file's text, or undefined when there is none. A symlink at its name is refused. */
export async function readNoFollow(file: string): Promise<string | undefined> {
  let handle: FileHandle;
  try {
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return undefined;
    if (code === "ELOOP") throw new Error(`Refusing to read ${file}: it is a symlink`);
    throw error;
  }
  try {
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

/**
 * Writes `data` to `file`, making its folders. The text goes to a new file beside it that is then
 * renamed over it, so a failed write leaves the old file whole, and a file hard-linked elsewhere
 * (into a bundle, say) is replaced rather than written through. A symlink at its name is refused.
 * With `previous`, the write is refused when the file no longer holds that text (`undefined`: no
 * file), so a publish that read it first does not drop another's change made since.
 */
export async function writeNoFollow(
  file: string,
  data: string | Uint8Array,
  previous?: { text: string | undefined },
): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temp = join(dirname(file), `.${basename(file)}.${randomUUID()}.tmp`);
  const handle = await open(
    temp,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
    0o666,
  );
  try {
    try {
      await handle.writeFile(data);
      const mode = await fileMode(file);
      if (mode !== undefined) await handle.chmod(mode);
    } finally {
      await handle.close();
    }
    if (await isLink(file)) throw new Error(`Refusing to write ${file}: it is a symlink`);
    if (previous !== undefined && (await readNoFollow(file)) !== previous.text) {
      throw new Error(`${file} changed while it was being written; run again`);
    }
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** The permission bits of the regular file at `file`, or undefined when there is none. */
async function fileMode(file: string): Promise<number | undefined> {
  try {
    const info = await lstat(file);
    return info.isFile() ? info.mode & 0o7777 : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
