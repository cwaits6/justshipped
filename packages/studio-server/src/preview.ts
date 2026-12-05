// SPDX-License-Identifier: Apache-2.0
// Draws an image from its sidecar without saving anything: one of the designs the sidecar
// offers, or the chosen one with words a person is still typing. The studio shows the result
// while they pick and edit; nothing reaches the bundle until they save.
import { Buffer } from "node:buffer";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
  backdropPathFor,
  isBackdropPath,
  safeJoin,
  sidecarTemplateAllowed,
  withBackdrop,
} from "@justshipped/core";
import type { RenderJob, RenderRegion } from "@justshipped/sdk";
import { z } from "zod";
import { bundleFile, holdsSecret, type LocatedBundle, MAX_TEXT_BYTES } from "./bundles";
import { HttpError } from "./errors";
import type { Studio } from "./studio";

/** A field name a template reads: never used as a path or a key outside the job. */
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
/** The longest words one field may carry in a preview. */
const MAX_FIELD_CHARS = 20_000;
/** Previews drawn at once; more wait their turn, so typing never floods the renderer. */
const MAX_DRAWING = 2;

export const ImagePreviewRequest = z.object({
  /** The image, bundle-relative: `images/<name>.png`. */
  image: z
    .string()
    .min(1)
    .max(512)
    .regex(/\.png$/i, "must be a .png image"),
  /** One of the designs the sidecar offers; without it, the one drawn now. */
  variation: z.number().int().min(0).max(31).optional(),
  /** Words to draw in place of the sidecar's, for this preview only. */
  fields: z
    // A name the sidecar itself uses is accepted too (a custom template may name fields its own
    // way); it is checked against the sidecar below.
    .record(z.string().min(1).max(512), z.string().max(MAX_FIELD_CHARS))
    .refine((fields) => Object.keys(fields).length <= 32, "too many fields")
    .optional(),
  /**
   * The picture behind the words: `true` draws the image's own picture (from
   * `images/backdrops/`), `false` draws none; without it, as the sidecar says.
   */
  backdrop: z.boolean().optional(),
});
export type ImagePreviewRequest = z.infer<typeof ImagePreviewRequest>;

export interface ImagePreview {
  /** The PNG as a data URL, so the page shows it with no further request. */
  src: string;
  width: number;
  height: number;
  /** Where each field's text was drawn, in pixels, when the renderer tells. */
  regions: RenderRegion[];
}

export const Sidecar = z.looseObject({
  template: z.string().min(1),
  fields: z.record(z.string(), z.string()),
  width: z.number().int().min(1).max(8192),
  height: z.number().int().min(1).max(8192),
  backdrop: z.string().optional(),
  variations: z
    .array(
      z.looseObject({
        template: z.string().min(1),
        fields: z.record(z.string(), z.string()),
      }),
    )
    .optional(),
});

/** Drawn previews, newest last; a few dozen cover a strip of designs and the typing on top. */
const CACHE_SIZE = 48;
const cache = new Map<string, ImagePreview>();

/** A preview drawn before under `key`, kept as the newest; the template editor shares the cache. */
export function recall(key: string): ImagePreview | undefined {
  const known = cache.get(key);
  if (known !== undefined) remember(key, known);
  return known;
}

export function remember(key: string, preview: ImagePreview): void {
  cache.delete(key);
  cache.set(key, preview);
  while (cache.size > CACHE_SIZE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/**
 * Draws the image a request describes. The sidecar is read through the same checks as every
 * bundle file; a template file the config does not list is refused, as when rendering.
 */
export async function previewImage(
  studio: Studio,
  { dir }: Pick<LocatedBundle, "dir">,
  request: ImagePreviewRequest,
): Promise<ImagePreview> {
  const renderer = studio.renderers[0];
  if (renderer === undefined) throw new HttpError(409, "No renderer is available to draw images.");
  const sidecarPath = `${request.image.slice(0, -".png".length)}.json`;
  const sidecar = await bundleFile(dir, sidecarPath);
  if (!sidecar.exists) throw new HttpError(404, "This image has no details to draw it from.");
  let parsed: z.infer<typeof Sidecar>;
  try {
    const text = await readFile(sidecar.path, "utf8");
    if (text.length > MAX_TEXT_BYTES) throw new Error("too large");
    parsed = Sidecar.parse(JSON.parse(text));
  } catch {
    throw new HttpError(400, "The details of this image cannot be read.");
  }
  let template = parsed.template;
  let fields = parsed.fields;
  if (request.variation !== undefined) {
    const variation = parsed.variations?.[request.variation];
    if (variation === undefined) throw new HttpError(404, "This image has no such design.");
    template = variation.template;
    fields = variation.fields;
  }
  if (!sidecarTemplateAllowed(studio.config, template)) {
    throw new HttpError(
      400,
      "This design names a template that is not listed in outputs.social.image_templates.",
    );
  }
  const sidecarKeys = new Set([
    ...Object.keys(parsed.fields),
    ...(parsed.variations ?? []).flatMap((variation) => Object.keys(variation.fields)),
  ]);
  for (const name of Object.keys(request.fields ?? {})) {
    if (!FIELD_NAME.test(name) && !sidecarKeys.has(name)) {
      throw new HttpError(400, "That is not a field this image has.");
    }
  }
  const backdrop =
    request.backdrop === undefined
      ? parsed.backdrop
      : request.backdrop
        ? backdropPathFor(request.image)
        : undefined;
  // The picture's size and time stand in for its bytes in the cache key.
  const picture =
    backdrop === undefined || !isBackdropPath(backdrop)
      ? null
      : await stat(safeJoin(dir, backdrop)).then(
          (info) => [backdrop, info.size, info.mtimeMs],
          () => null,
        );
  const plain: RenderJob = {
    template,
    fields: { ...fields, ...request.fields },
    width: parsed.width,
    height: parsed.height,
  };
  // The words are drawn into an image the browser sees: the same check the file route runs on
  // a bundle file refuses one holding text shaped like a credential. A check of the PNG's bytes
  // would not find text drawn as pixels.
  if (holdsSecret(JSON.stringify(plain.fields))) {
    throw new HttpError(
      409,
      "This image's words hold text shaped like a secret, so it is not drawn. Remove it from the words.",
    );
  }
  const withBrand = renderer.settings.safeParse({ brand: studio.config.brand });
  const settings = withBrand.success ? withBrand.data : renderer.settings.parse({});
  // The brand is part of the key, and so are the template file, the brand's files and the
  // picture behind the words as they are now: a changed color, template, logo or picture draws
  // anew.
  const key = JSON.stringify([
    studio.cwd,
    renderer.id,
    settings,
    plain,
    picture,
    await brandFileStamps(
      studio,
      /[\\/]/.test(template) || /\.(?:[jt]sx|json)$/i.test(template) ? [template] : [],
    ),
  ]);
  const known = cache.get(key);
  if (known !== undefined) {
    remember(key, known);
    return known;
  }
  const job = await withBackdrop(plain, backdrop, { dir, sidecar: sidecarPath });
  const rendered = await drawing(() => renderer.render(studio.ctx(), job, settings));
  const bytes = rendered.files[0]?.bytes;
  if (bytes === undefined) throw new HttpError(409, "The renderer returned no image.");
  const preview: ImagePreview = {
    src: `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`,
    width: job.width,
    height: job.height,
    regions: (rendered.regions ?? []).filter(
      (region) =>
        FIELD_NAME.test(region.field) &&
        [region.x, region.y, region.width, region.height].every(Number.isFinite),
    ),
  };
  remember(key, preview);
  return preview;
}

/**
 * The size and change time of the files a preview reads: the brand's logo and fonts, and the
 * repo-relative `files` given (a template file, a template's background pictures).
 */
export async function brandFileStamps(studio: Studio, files: readonly string[]): Promise<string[]> {
  const { brand } = studio.config;
  const paths = [
    ...files,
    ...(brand.logo === undefined ? [] : [brand.logo]),
    ...[brand.fonts?.heading?.file, brand.fonts?.body?.file].filter(
      (file): file is string => file !== undefined,
    ),
    ...(brand.fonts?.fallback ?? []).map((font) => font.file),
  ];
  return Promise.all(
    paths.map(async (path) => {
      try {
        const info = await stat(resolve(studio.cwd, path));
        return `${path}:${info.size}:${info.mtimeMs}`;
      } catch {
        return `${path}:missing`;
      }
    }),
  );
}

let active = 0;
const waiting: (() => void)[] = [];

/** Runs `work` when fewer than `MAX_DRAWING` previews are being drawn. */
export async function drawing<T>(work: () => Promise<T>): Promise<T> {
  if (active >= MAX_DRAWING) await new Promise<void>((release) => waiting.push(release));
  active++;
  try {
    return await work();
  } finally {
    active--;
    waiting.shift()?.();
  }
}
