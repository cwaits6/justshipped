// SPDX-License-Identifier: Apache-2.0
// The picture behind an image's words. The studio says whether an image has one and whether an
// image model is set up, and on request asks the model for a new one: one call, saved as the
// image's backdrop file, named in its sidecar (kept as a person's edit), and the image drawn
// again. The picture is only ever read from and written to `images/backdrops/` of the release
// bundle or roundup folder the image is in.
import { readFile } from "node:fs/promises";
import {
  backdropPalette,
  backdropPathFor,
  checkBackdropPrompt,
  isPng,
  MAX_BACKDROP_BYTES,
  providerPrompt,
  readBackdrop,
  selectImagePlugin,
  writeBundle,
} from "@justshipped/core";
import { z } from "zod";
import { bundleFile, type LocatedBundle, MAX_TEXT_BYTES, saveEdits } from "./bundles";
import { HttpError } from "./errors";
import { renderImages } from "./render";
import type { Studio } from "./studio";

export const BackdropRequest = z.object({
  /** The image, bundle-relative: `images/<name>.png`. */
  image: z.string().min(1).max(512),
});

export interface BackdropStatus {
  /** The image has a picture in the bundle that can go behind its words. */
  picture: boolean;
  /** Its sidecar draws that picture now. */
  on: boolean;
  /** An image model is set up, so a new picture can be made. */
  model: boolean;
  /** Where the image's picture is kept: what its sidecar names to draw it. */
  path: string;
}

const Sidecar = z.looseObject({
  template: z.string().min(1),
  fields: z.record(z.string(), z.string()),
  width: z.number().int().min(1).max(8192),
  height: z.number().int().min(1).max(8192),
  backdrop: z.string().optional(),
  backdropPrompt: z.string().optional(),
});

function pathsOf(image: string): { backdrop: string; sidecar: string } {
  const backdrop = backdropPathFor(image);
  if (backdrop === undefined) {
    throw new HttpError(400, "Only the kit's own images can have a picture behind the words.");
  }
  return { backdrop, sidecar: `${image.slice(0, -".png".length)}.json` };
}

async function readSidecar(dir: string, path: string): Promise<z.infer<typeof Sidecar>> {
  const file = await bundleFile(dir, path);
  if (!file.exists) throw new HttpError(404, "This image has no details to draw it from.");
  try {
    const text = await readFile(file.path, "utf8");
    if (text.length > MAX_TEXT_BYTES) throw new Error("too large");
    return Sidecar.parse(JSON.parse(text));
  } catch {
    throw new HttpError(400, "The details of this image cannot be read.");
  }
}

/** Whether an image model is set up and its settings are valid. */
function imageModel(studio: Studio) {
  const selected = selectImagePlugin(studio.config, studio.images);
  return selected !== undefined && "plugin" in selected ? selected : undefined;
}

export async function backdropStatus(
  studio: Studio,
  { dir }: Pick<LocatedBundle, "dir">,
  image: string,
): Promise<BackdropStatus> {
  const paths = pathsOf(image);
  const picture = (await readBackdrop(dir, paths.backdrop).catch(() => undefined)) !== undefined;
  const sidecar = await readSidecar(dir, paths.sidecar).catch(() => undefined);
  return {
    picture,
    on: picture && sidecar?.backdrop === paths.backdrop,
    model: imageModel(studio) !== undefined,
    path: paths.backdrop,
  };
}

/**
 * Asks the image model for one new picture for `image`, from the prompt its sidecar recorded
 * (checked again, since a sidecar is a file anyone editing the bundle can change) or, without
 * one, a calm picture in the brand's colors. Saves it, turns it on in the sidecar and draws the
 * image again.
 */
export async function makeBackdrop(
  studio: Studio,
  located: LocatedBundle,
  image: string,
): Promise<BackdropStatus> {
  return makePicture(
    studio,
    {
      dir: located.dir,
      app: located.bundle.app,
      version: located.bundle.version,
      async save(picture, sidecar) {
        let bundle = await writeBundle(located.dir, located.bundle, {
          [picture.path]: picture.bytes,
        });
        bundle = await saveEdits(located.dir, bundle, { [sidecar.path]: sidecar.text });
        await renderImages(studio, { ...located, bundle }, [image]);
      },
    },
    image,
  );
}

/** Where a new picture goes: a release bundle or a roundup folder, each with its own manifest. */
export interface PictureHost {
  dir: string;
  /** The app's name and the version (a roundup's period): a description naming them is refused. */
  app: string;
  version: string;
  /**
   * Writes the picture with its hash in the manifest, saves the sidecar's text as a person's
   * edit, and draws the image again.
   */
  save(
    picture: { path: string; bytes: Uint8Array<ArrayBuffer> },
    sidecar: { path: string; text: string },
  ): Promise<void>;
}

/**
 * Asks the image model for one new picture for `image` in `host`'s folder: the release's and
 * the roundup's "Make a new picture" alike. One call, nothing else sent.
 */
export async function makePicture(
  studio: Studio,
  host: PictureHost,
  image: string,
): Promise<BackdropStatus> {
  const selected = imageModel(studio);
  if (selected === undefined) {
    throw new HttpError(
      409,
      "No image model is set up. Add outputs.images.backdrop to the config to make pictures.",
    );
  }
  const { dir } = host;
  const paths = pathsOf(image);
  const sidecar = await readSidecar(dir, paths.sidecar);
  const prompt =
    sidecar.backdropPrompt === undefined
      ? undefined
      : checkBackdropPrompt(sidecar.backdropPrompt, { app: host.app, version: host.version });
  let png: Uint8Array;
  try {
    const picture = await selected.plugin.generate(
      studio.ctx(),
      {
        prompt: providerPrompt(prompt, backdropPalette(studio.config)),
        width: sidecar.width,
        height: sidecar.height,
      },
      selected.settings as never,
    );
    png = picture.png;
  } catch (error) {
    // The plugin rebuilds a provider's error as plain text with no key in it.
    throw new HttpError(
      409,
      `The image model did not make a picture: ${error instanceof Error ? error.message : "it failed"}`,
    );
  }
  if (!isPng(png)) throw new HttpError(409, "The image model did not answer with a PNG.");
  if (png.length > MAX_BACKDROP_BYTES) {
    throw new HttpError(
      409,
      "The image model's picture is larger than 25 MiB, so it was not saved.",
    );
  }
  const next = { ...sidecar, backdrop: paths.backdrop };
  await host.save(
    { path: paths.backdrop, bytes: new Uint8Array(png) },
    { path: paths.sidecar, text: `${JSON.stringify(next, null, 2)}\n` },
  );
  return { picture: true, on: true, model: true, path: paths.backdrop };
}
