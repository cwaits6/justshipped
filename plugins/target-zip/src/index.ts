// SPDX-License-Identifier: Apache-2.0
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { bundleFolderName, readBundle, zipBundle } from "@justshipped/core";
import {
  type BundleHandle,
  type Ctx,
  defineTargetPlugin,
  type ReleaseBundle,
} from "@justshipped/sdk";
import { z } from "zod";

const ZipSettings = z.object({
  /** Folder the zip is written to. Relative paths start at the working directory. */
  path: z.string().min(1),
  /**
   * Also put the files under `internal/` (the support memo) in the zip; no other target is given them.
   * Leave it off for a folder or zip that anyone outside the team can open.
   */
  include_internal: z.boolean().default(false),
});

/** Writes the whole bundle as `<app>-<version>-bundle.zip`, replacing a file of that name. */
export const zipTarget = defineTargetPlugin({
  id: "zip",
  kind: "target",
  version: "0.0.0",
  capabilities: { drafts: false, approval: false, media: "none", channels: [] },
  settings: ZipSettings,
  async plan(ctx, handle, settings) {
    const bundle = await readBundle(handle.dir);
    const file = await confinedFile(ctx, handle, settings.path, zipName(bundle));
    return {
      summary: `Write ${zipName(bundle)} to ${dirname(file)}`,
      actions: [`write ${file}`],
    };
  },
  async publish(ctx, handle, settings) {
    const bundle = await readBundle(handle.dir);
    const file = await confinedFile(ctx, handle, settings.path, zipName(bundle));
    const zip = await zipBundle(handle.dir);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, zip);
    ctx.logger.info(`zip: wrote ${file} (${zip.byteLength} bytes)`);
    return { links: [], ids: { path: file } };
  },
});

/**
 * `<app>-<version>-bundle.zip`. The app and version come from `release.json`, so they are
 * reduced to plain file-name characters before they reach a path.
 */
function zipName(bundle: ReleaseBundle): string {
  const part = (text: string) => bundleFolderName(text).replace(/[^A-Za-z0-9._-]/g, "-");
  return `${part(bundle.app)}-${part(bundle.version)}-bundle.zip`;
}

/**
 * The zip's path. Refused when the folder is inside the bundle (the zip would be part of the
 * next zip) or when a symlink is already at that name (the write would replace the file it
 * points at, in the bundle or anywhere else).
 */
async function confinedFile(
  ctx: Ctx,
  handle: BundleHandle,
  path: string,
  name: string,
): Promise<string> {
  const folder = await realDestination(resolve(ctx.cwd, path));
  // The bundle handed over and, when that is a copy, the bundle's own folder.
  const bundles = [handle.dir, ...(handle.source === undefined ? [] : [handle.source])];
  const file = join(folder, name);
  const real = await realDestination(file);
  for (const bundle of await Promise.all(bundles.map((dir) => realpath(dir)))) {
    if (isInside(bundle, folder) || isInside(bundle, real)) {
      throw new Error(`Refusing to write the zip to ${path}: it is inside the bundle`);
    }
  }
  if (real !== file) {
    throw new Error(`Refusing to write the zip to ${path}: ${name} there is a symlink`);
  }
  return file;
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
