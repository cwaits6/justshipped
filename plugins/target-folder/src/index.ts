// SPDX-License-Identifier: Apache-2.0
import { copyFile, mkdir, readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { readBundle } from "@justshipped/core";
import { type BundleHandle, type Ctx, defineTargetPlugin } from "@justshipped/sdk";
import { z } from "zod";

const FolderSettings = z.object({
  /** Destination folder. Relative paths start at the working directory; absolute paths are allowed. */
  path: z.string().min(1),
  /**
   * Also copy the files under `internal/` (the support memo), which no other target is given.
   * Leave it off for a folder or zip that anyone outside the team can open.
   */
  include_internal: z.boolean().default(false),
});

/** The names the bundle writer gives its `release.json` temp files. */
const TEMP_FILE = /^\.release\.json\..*\.tmp$/;

/**
 * Copies the bundle's files into a folder. Files already there are overwritten; files there
 * that the bundle does not have are left alone.
 */
export const folderTarget = defineTargetPlugin({
  id: "folder",
  kind: "target",
  version: "0.0.0",
  capabilities: { drafts: false, approval: false, media: "none", channels: [] },
  settings: FolderSettings,
  async plan(ctx, handle, settings) {
    await readBundle(handle.dir);
    const destination = await confinedDestination(ctx, handle, settings.path);
    const root = await realpath(handle.dir);
    const files = await listFiles(root);
    await confinedTargets(await bundleRoots(handle), destination, files, settings.path);
    return {
      summary: `Copy the bundle to ${destination}`,
      actions: [`copy ${files.length} file(s)`],
    };
  },
  async publish(ctx, handle, settings) {
    await readBundle(handle.dir);
    const destination = await confinedDestination(ctx, handle, settings.path);
    const root = await realpath(handle.dir);
    // Listed in full first, so a symlink anywhere in the bundle copies nothing.
    const files = await listFiles(root);
    const targets = await confinedTargets(
      await bundleRoots(handle),
      destination,
      files,
      settings.path,
    );
    for (const [index, file] of files.entries()) {
      const to = targets[index] as string;
      await mkdir(dirname(to), { recursive: true });
      await copyFile(join(root, file), to);
    }
    ctx.logger.info(`folder: copied ${files.length} file(s) to ${destination}`);
    return { links: [], ids: { path: destination } };
  },
});

/**
 * The folders a copy may not land in, symlinks resolved: the bundle handed over and, when that
 * is a copy, the bundle's own folder.
 */
async function bundleRoots(handle: BundleHandle): Promise<string[]> {
  const roots = [await realpath(handle.dir)];
  if (handle.source !== undefined) roots.push(await realpath(handle.source));
  return roots;
}

/**
 * The destination with symlinks resolved, refused when it is the bundle or inside it: the
 * copy would land in what is being copied.
 */
async function confinedDestination(ctx: Ctx, handle: BundleHandle, path: string): Promise<string> {
  const destination = await realDestination(resolve(ctx.cwd, path));
  for (const bundle of await bundleRoots(handle)) {
    if (isInside(bundle, destination)) {
      throw new Error(`Refusing to copy the bundle to ${path}: it is inside the bundle`);
    }
  }
  return destination;
}

/**
 * Where each file lands, refused before any copy when one lands in the bundle (a destination
 * above the bundle can map a nested file onto a bundle file) or when the path to it passes
 * through a symlink already in the destination.
 */
async function confinedTargets(
  bundles: readonly string[],
  destination: string,
  files: string[],
  path: string,
): Promise<string[]> {
  const targets = files.map((file) => join(destination, file));
  for (const [index, to] of targets.entries()) {
    const real = await realDestination(to);
    if (bundles.some((bundle) => isInside(bundle, real))) {
      throw new Error(
        `Refusing to copy the bundle to ${path}: ${files[index]} would land inside the bundle`,
      );
    }
    // The destination is already resolved, so any difference is a symlink under it: the
    // copy would replace a file somewhere else.
    if (real !== to) {
      throw new Error(
        `Refusing to copy the bundle to ${path}: ${files[index]} would be written through a symlink`,
      );
    }
  }
  return targets;
}

function isInside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** Realpath of the deepest folder that exists, plus the part that does not exist yet. */
async function realDestination(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(await realDestination(parent), basename(path));
  }
}

async function listFiles(root: string, prefix = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
    const rel = join(prefix, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Refusing the bundle: ${rel} is a symlink`);
    if (entry.isDirectory()) files.push(...(await listFiles(root, rel)));
    else if (entry.isFile() && !(prefix === "" && TEMP_FILE.test(entry.name))) files.push(rel);
  }
  return files;
}
