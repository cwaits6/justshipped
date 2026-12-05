// SPDX-License-Identifier: Apache-2.0
// `justshipped render` on a roundup folder: its images drawn again from their sidecars, with no
// model call, and their hashes recorded in `roundup.json`. A roundup has no video clips, no
// translations and no `release.json`, so only the drawing is shared with a release's render.
import type { Config, Ctx } from "@justshipped/sdk";
import { drawFolder, type VisualsRenderer } from "../generate/visuals";
import { ROUNDUP_JSON, readRoundup, writeRoundup } from "./manifest";

export interface RenderRoundupOptions {
  /** The roundup folder: `<bundle_dir>/roundups/<name>/`. */
  dir: string;
  renderer: VisualsRenderer;
  config: Config;
  ctx: Ctx;
  warn?: ((message: string) => void) | undefined;
}

/**
 * Renders every image of a roundup again from its sidecar, as `renderBundle` does for a
 * release: an image `roundup.json` lists, a PNG in the folder, or any `.json` file that holds
 * a render job. A sidecar a person edited is drawn as it is and stays an edit: only the PNGs
 * are written, so the sidecar's recorded hash still tells the next `justshipped roundup` it was
 * edited. A picture behind the words is read through `withBackdrop`, from `images/backdrops/`
 * in the roundup folder only. Returns the roundup-relative paths written.
 */
export async function renderRoundup(options: RenderRoundupOptions): Promise<string[]> {
  const { dir } = options;
  const roundup = await readRoundup(dir);
  const { files } = await drawFolder({
    dir,
    listed: roundup.outputs.images,
    manifest: ROUNDUP_JSON,
    renderer: options.renderer,
    config: options.config,
    ctx: options.ctx,
    warn: options.warn,
  });
  if (Object.keys(files).length > 0) await writeRoundup(dir, roundup, files);
  return Object.keys(files);
}
