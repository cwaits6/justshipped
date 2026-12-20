// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { chosenItemId, sidecarTemplateAllowed, withBackdrop, writeBundle } from "@justshipped/core";
import type { Config, Ctx, RendererPlugin } from "@justshipped/sdk";
import { z } from "zod";
import { bundleFile, holdsSecret, type LocatedBundle, walk } from "./bundles";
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
  located: LocatedBundle,
  only?: readonly string[],
): Promise<string[]> {
  return renderImagesWith(drawingOf(studio), located, only);
}

/**
 * The images a release bundle holds a sidecar for and no picture: a bundle pulled from a
 * preview's branch has the sidecars, because `ship` draws the pictures later. Paths of the
 * missing PNGs, sorted. A JSON file that is not an image's sidecar is not one.
 */
export async function undrawnImages(dir: string): Promise<string[]> {
  const keys = new Set<string>();
  await walk(dir, "", async (key) => {
    keys.add(key);
  });
  const lower = new Set([...keys].map((key) => key.toLowerCase()));
  const missing: string[] = [];
  for (const key of keys) {
    // Exactly `.json`: the drawing step looks the sidecar up by that name, so `card.JSON` is not one.
    if (!key.endsWith(".json")) continue;
    const png = `${key.slice(0, -".json".length)}.png`;
    if (lower.has(png.toLowerCase())) continue;
    const sidecar = await bundleFile(dir, key).catch(() => undefined);
    if (!sidecar?.exists) continue;
    let parsed = false;
    try {
      parsed = Sidecar.safeParse(JSON.parse(await readFile(sidecar.path, "utf8"))).success;
    } catch {
      // Not readable or not JSON: not an image's sidecar.
    }
    // A name shaped like a credential never reaches the browser, as in `textFiles`.
    if (parsed && !holdsSecret(png)) missing.push(png);
  }
  return missing.sort();
}

/** What images are drawn with: the renderer, the config its brand and templates come from. */
export interface ImageDrawing {
  renderer: RendererPlugin | undefined;
  config: Config;
  ctx: () => Ctx;
}

function drawingOf(studio: Studio): ImageDrawing {
  return { renderer: studio.renderers[0], config: studio.config, ctx: () => studio.ctx() };
}

/**
 * What `renderImages` does, without a studio: the CLI's `image` command draws through it, so
 * an image redrawn there is drawn and recorded as the studio's **Update** does.
 */
export async function renderImagesWith(
  drawing: ImageDrawing,
  { dir, bundle }: LocatedBundle,
  only?: readonly string[],
): Promise<string[]> {
  // An image with a sidecar and no picture yet is drawn too: that is how a pulled bundle's
  // pictures are made. Only paths of sidecars found in the bundle's own folder are drawn.
  const drawn = await drawImagesWith(drawing, dir, bundle, only, await undrawnImages(dir));
  if (drawn === undefined) return [];
  const { files, images } = drawn;
  const updated = { ...bundle, outputs: { ...bundle.outputs, images } };
  if (Object.keys(files).length > 0) await writeBundle(dir, updated, files);
  return Object.keys(files);
}

/**
 * Draws the images of a release bundle or a roundup again from their sidecars, and writes
 * nothing: the caller writes the files with its own manifest. Undefined with no renderer.
 */
export async function drawImages<E extends { path: string; itemId?: string | undefined }>(
  studio: Studio,
  dir: string,
  bundle: { outputs: { images: readonly E[] }; items: readonly { id: string }[] },
  only?: readonly string[],
): Promise<{ files: Record<string, Uint8Array<ArrayBuffer>>; images: E[] } | undefined> {
  return drawImagesWith(drawingOf(studio), dir, bundle, only);
}

async function drawImagesWith<E extends { path: string; itemId?: string | undefined }>(
  drawing: ImageDrawing,
  dir: string,
  bundle: { outputs: { images: readonly E[] }; items: readonly { id: string }[] },
  only?: readonly string[],
  undrawn: readonly string[] = [],
): Promise<{ files: Record<string, Uint8Array<ArrayBuffer>>; images: E[] } | undefined> {
  const { renderer, config } = drawing;
  if (renderer === undefined) return undefined;
  const wanted = only === undefined ? undefined : new Set(only.map((path) => path.toLowerCase()));
  const images: string[] = [];
  await walk(dir, "", async (key) => {
    if (!key.toLowerCase().endsWith(".png")) return;
    if (wanted === undefined || wanted.has(key.toLowerCase())) images.push(key);
  });
  for (const key of undrawn) {
    if (wanted === undefined || wanted.has(key.toLowerCase())) images.push(key);
  }
  // The first-party renderer takes the app's brand; a renderer with other settings gets none.
  const withBrand = renderer.settings.safeParse({ brand: config.brand });
  const settings = withBrand.success ? withBrand.data : renderer.settings.parse({});

  const files: Record<string, Uint8Array<ArrayBuffer>> = {};
  const listed = bundle.outputs.images.map((entry) => ({ ...entry }));
  const items = new Set(bundle.items.map((item) => item.id));
  for (const image of images.sort()) {
    const sidecar = await bundleFile(dir, `${image.slice(0, -".png".length)}.json`).catch(
      () => undefined,
    );
    if (!sidecar?.exists) continue;
    let job: z.infer<typeof Sidecar>;
    let text: string;
    try {
      text = await readFile(sidecar.path, "utf8");
      job = Sidecar.parse(JSON.parse(text));
    } catch {
      throw new HttpError(400, `The sidecar of ${JSON.stringify(image)} cannot be read.`);
    }
    // A template file is code the renderer runs: only one the config lists is drawn.
    if (!sidecarTemplateAllowed(config, job.template)) {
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
    const rendered = await renderer.render(drawing.ctx(), drawn, settings);
    const bytes = rendered.files[0]?.bytes;
    if (bytes === undefined) continue;
    files[image] = new Uint8Array(bytes);
    // The design in use may feature another item than the one the image was made for.
    const entry = listed.find((candidate) => candidate.path.toLowerCase() === image.toLowerCase());
    if (entry !== undefined) {
      const itemId = chosenItemId(text, entry.itemId, items);
      if (itemId !== undefined) entry.itemId = itemId;
    }
  }
  return { files, images: listed };
}
