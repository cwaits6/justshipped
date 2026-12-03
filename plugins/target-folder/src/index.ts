// SPDX-License-Identifier: Apache-2.0
import { copyFile, mkdir, readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { readBundle } from "@justshipped/core";
import { type Ctx, defineTargetPlugin } from "@justshipped/sdk";
import { z } from "zod";

const FolderSettings = z.object({
  /** Destination folder. Relative paths start at the working directory; absolute paths are allowed. */
  path: z.string().min(1),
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
    const destination = await confinedDestination(ctx, handle.dir, settings.path);
    const files = await listFiles(await realpath(handle.dir));
    return {
      summary: `Copy the bundle to ${destination}`,
      actions: [`copy ${files.length} file(s)`],
    };
  },
  async publish(ctx, handle, settings) {
    await readBundle(handle.dir);
    const destination = await confinedDestination(ctx, handle.dir, settings.path);
    const root = await realpath(handle.dir);
    // Listed in full first, so a symlink anywhere in the bundle copies nothing.
    const files = await listFiles(root);
    for (const file of files) {
      const to = join(destination, file);
      await mkdir(dirname(to), { recursive: true });
      await copyFile(join(root, file), to);
    }
    ctx.logger.info(`folder: copied ${files.length} file(s) to ${destination}`);
    return { links: [], ids: { path: destination } };
  },
});

/**
 * The destination with symlinks resolved, refused when it is the bundle or inside it: the
 * copy would land in what is being copied.
 */
async function confinedDestination(ctx: Ctx, bundleDir: string, path: string): Promise<string> {
  const destination = await realDestination(resolve(ctx.cwd, path));
  const bundle = await realpath(bundleDir);
  const rel = relative(bundle, destination);
  if (rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) {
    throw new Error(`Refusing to copy the bundle to ${path}: it is inside the bundle`);
  }
  return destination;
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
