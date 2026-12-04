// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { sidecarTemplateAllowed, withBackdrop, writeBundle } from "@justshipped/core";
import { z } from "zod";
import { bundleFile, type LocatedBundle, walk } from "./bundles";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

/** The sidecar beside an image: `social/x.png` is described by `social/x.json`. */
const Sidecar = z.looseObject({
  template: z.string().min(1),
  fields: z.record(z.string(), z.string()),
  width: z.number(),
  height: z.number(),
  backdrop: z.string().optional(),
});

/**
 * Renders every image that has a sidecar again, with no model call, or only those `only`
 * names. Returns the paths written. The sidecar's top-level job is what is drawn: the designs
 * it offers beside it are not.
 */
export async function renderImages(
  studio: Studio,
  { dir, bundle }: LocatedBundle,
  only?: readonly string[],
): Promise<string[]> {
  const renderer = studio.renderers[0];
  if (renderer === undefined) return [];
  const wanted = only === undefined ? undefined : new Set(only.map((path) => path.toLowerCase()));
  const images: string[] = [];
  await walk(dir, "", async (key) => {
    if (!key.toLowerCase().endsWith(".png")) return;
    if (wanted === undefined || wanted.has(key.toLowerCase())) images.push(key);
  });
  // The first-party renderer takes the app's brand; a renderer with other settings gets none.
  const withBrand = renderer.settings.safeParse({ brand: studio.config.brand });
  const settings = withBrand.success ? withBrand.data : renderer.settings.parse({});

  const files: Record<string, Uint8Array<ArrayBuffer>> = {};
  for (const image of images.sort()) {
    const sidecar = await bundleFile(dir, `${image.slice(0, -".png".length)}.json`).catch(
      () => undefined,
    );
    if (!sidecar?.exists) continue;
    let job: z.infer<typeof Sidecar>;
    try {
      job = Sidecar.parse(JSON.parse(await readFile(sidecar.path, "utf8")));
    } catch {
      throw new HttpError(400, `The sidecar of ${JSON.stringify(image)} cannot be read.`);
    }
    // A template file is code the renderer runs: only one the config lists is drawn.
    if (!sidecarTemplateAllowed(studio.config, job.template)) {
      throw new HttpError(
        400,
        `The sidecar of ${JSON.stringify(image)} names a template that is not listed in outputs.social.image_templates.`,
      );
    }
    // The picture behind the words comes only from the bundle's images/backdrops folder.
    const drawn = await withBackdrop(
      { template: job.template, fields: job.fields, width: job.width, height: job.height },
      job.backdrop,
      { dir, sidecar: `${image.slice(0, -".png".length)}.json` },
    );
    const rendered = await renderer.render(studio.ctx(), drawn, settings);
    const bytes = rendered.files[0]?.bytes;
    if (bytes === undefined) continue;
    files[image] = new Uint8Array(bytes);
  }
  if (Object.keys(files).length > 0) await writeBundle(dir, bundle, files);
  return Object.keys(files);
}
