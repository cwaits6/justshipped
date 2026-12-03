// SPDX-License-Identifier: Apache-2.0
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { bundleFolderName, readBundle, zipBundle } from "@justshipped/core";
import { type Ctx, defineTargetPlugin, type ReleaseBundle } from "@justshipped/sdk";
import { z } from "zod";

const ZipSettings = z.object({
  /** Folder the zip is written to. Relative paths start at the working directory. */
  path: z.string().min(1),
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
    const folder = await confinedFolder(ctx, handle.dir, settings.path);
    return {
      summary: `Write ${zipName(bundle)} to ${folder}`,
      actions: [`write ${join(folder, zipName(bundle))}`],
    };
  },
  async publish(ctx, handle, settings) {
    const bundle = await readBundle(handle.dir);
    const folder = await confinedFolder(ctx, handle.dir, settings.path);
    const zip = await zipBundle(handle.dir);
    const file = join(folder, zipName(bundle));
    await mkdir(folder, { recursive: true });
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

/** Refused inside the bundle: the zip would be part of the next zip. */
async function confinedFolder(ctx: Ctx, bundleDir: string, path: string): Promise<string> {
  const folder = await realDestination(resolve(ctx.cwd, path));
  const bundle = await realpath(bundleDir);
  const rel = relative(bundle, folder);
  if (rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))) {
    throw new Error(`Refusing to write the zip to ${path}: it is inside the bundle`);
  }
  return folder;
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
