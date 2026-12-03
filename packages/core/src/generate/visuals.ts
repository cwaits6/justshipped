// SPDX-License-Identifier: Apache-2.0
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config, Ctx, Item, ReleaseBundle, RendererPlugin, RenderJob } from "@justshipped/sdk";
import { z } from "zod";
import { readBundle, safeJoin, writeBundle } from "../bundle";

const DEFAULT_TEMPLATE = "feature-card";
const DEFAULT_SIZE = { width: 1080, height: 1080 };
const IMAGES_DIR = "images";
const RELEASE_JSON = "release.json";

/** The renderer a run draws images with, as the CLI hands it to the pipeline. */
export interface VisualsRenderer {
  plugin: RendererPlugin;
  /** The sidecar for a job. Without it the sidecar holds the job alone. */
  sidecar?: ((job: RenderJob, settings: never, cwd: string) => Promise<object>) | undefined;
  /** The size a template is meant to be drawn at. Without an answer the image is square. */
  size?: ((template: string) => { width: number; height: number } | undefined) | undefined;
}

export interface PlannedImage {
  /** Bundle-relative path of the PNG. */
  path: string;
  /** Bundle-relative path of its sidecar. */
  sidecarPath: string;
  channel: string;
  itemId: string;
  job: RenderJob;
}

export interface PlanVisualsInput {
  config: Config;
  items: readonly Item[];
  app: string;
  version: string;
  /** The social channels this run wrote a post for. */
  channels: readonly string[];
  renderer: VisualsRenderer | undefined;
  cwd: string;
  warn: (message: string) => void;
}

export interface PlannedVisuals {
  images: PlannedImage[];
  /** Sidecar path to its JSON text. */
  sidecars: Record<string, string>;
}

/**
 * The first-party renderer takes the app's brand as its settings; a renderer with other
 * settings gets its own defaults.
 */
export function rendererSettings(plugin: RendererPlugin, config: Config): unknown {
  const withBrand = plugin.settings.safeParse({ brand: config.brand });
  return withBrand.success ? withBrand.data : plugin.settings.parse({});
}

/** A template id or path as a file name stem: a custom path cannot shape where the image goes. */
function stemOf(template: string): string {
  const base = (template.split(/[\\/]/).pop() ?? "").replace(/\.[jt]sx$/i, "");
  const stem = base
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (stem === "") return "image";
  // `images/screenshot-<n>.png` is where captures go: a template of that name must not share it.
  return stem === "screenshot" ? "screenshot-template" : stem;
}

/**
 * One image per social channel: the first `outputs.social.image_templates` entry (else the
 * feature card) for the release's top item. Item text is model- or commit-derived, so it only
 * ever goes into the job's fields, never into a path. Nothing is rendered here.
 */
export async function planVisuals(input: PlanVisualsInput): Promise<PlannedVisuals> {
  const { config, renderer } = input;
  const none: PlannedVisuals = { images: [], sidecars: {} };
  // The highest importance, the first listed on a tie.
  const top = input.items.reduce<Item | undefined>(
    (best, item) => (best === undefined || item.importance > best.importance ? item : best),
    undefined,
  );
  if (input.channels.length === 0 || top === undefined) return none;
  if (renderer === undefined) {
    input.warn("No renderer is available, so no images were made for the social posts.");
    return none;
  }
  const template = config.outputs.social.image_templates[0] ?? DEFAULT_TEMPLATE;
  const stem = stemOf(template);
  // Only the two numbers: what answers may carry more than a size.
  const { width, height } = renderer.size?.(template) ?? DEFAULT_SIZE;
  const settings = rendererSettings(renderer.plugin, config);
  const planned: PlannedVisuals = { images: [], sidecars: {} };
  for (const [index, channel] of input.channels.entries()) {
    const job: RenderJob = {
      template,
      fields: { title: top.title, summary: top.summary, version: input.version, app: input.app },
      width,
      height,
    };
    let sidecar: object = job;
    if (renderer.sidecar !== undefined) {
      try {
        sidecar = await renderer.sidecar(job, settings as never, input.cwd);
      } catch (error) {
        input.warn(`The image for ${channel} was not made: ${messageOf(error)}`);
        continue;
      }
    }
    const name = `${IMAGES_DIR}/${stem}-${index + 1}`;
    planned.images.push({
      path: `${name}.png`,
      sidecarPath: `${name}.json`,
      channel,
      itemId: top.id,
      job,
    });
    planned.sidecars[`${name}.json`] = `${JSON.stringify(sidecar, null, 2)}\n`;
  }
  return planned;
}

/** What a sidecar must hold to render its image again. */
const Sidecar = z.looseObject({
  template: z.string().min(1),
  fields: z.record(z.string(), z.string()),
  width: z.number(),
  height: z.number(),
});

function jobOf(text: string): RenderJob {
  const { template, fields, width, height } = Sidecar.parse(JSON.parse(text));
  return { template, fields, width, height };
}

/**
 * Whether a sidecar may name `template`. A template file is code the renderer runs, and a
 * sidecar is a bundle file anyone editing the bundle (or its branch) can change, so a path is
 * drawn only when the config lists it in `outputs.social.image_templates`. A plain id names one
 * of the renderer's own templates.
 */
export function sidecarTemplateAllowed(config: Config, template: string): boolean {
  const isPath = /[\\/]/.test(template) || /\.[jt]sx$/i.test(template);
  return !isPath || config.outputs.social.image_templates.includes(template);
}

/** Refuses a job whose template is a file the config does not list. */
export function checkSidecarTemplate(config: Config, job: RenderJob, sidecar: string): void {
  if (!sidecarTemplateAllowed(config, job.template)) {
    throw new Error(
      `The sidecar ${sidecar} names the template ${JSON.stringify(job.template)}, which is neither a shipped template nor listed in outputs.social.image_templates.`,
    );
  }
}

async function renderOne(
  plugin: RendererPlugin,
  ctx: Ctx,
  job: RenderJob,
  settings: unknown,
): Promise<Uint8Array<ArrayBuffer>> {
  const rendered = await plugin.render(ctx, job, settings as never);
  const bytes = rendered.files[0]?.bytes;
  if (bytes === undefined) throw new Error("the renderer returned no image");
  return new Uint8Array(bytes);
}

export interface RenderPlannedInput {
  planned: PlannedVisuals;
  /** The sidecar texts as they will be written: a person's edit of one is what gets drawn. */
  sidecars: Readonly<Record<string, string>>;
  renderer: VisualsRenderer;
  config: Config;
  ctx: Ctx;
  warn: (message: string) => void;
}

/**
 * Draws each planned image from its sidecar. An image that fails is left out with a warning,
 * and is returned in `failed` so its sidecar is left out too.
 */
export async function renderPlanned(
  input: RenderPlannedInput,
): Promise<{ files: Record<string, Uint8Array<ArrayBuffer>>; failed: PlannedImage[] }> {
  const { plugin } = input.renderer;
  const settings = rendererSettings(plugin, input.config);
  const files: Record<string, Uint8Array<ArrayBuffer>> = {};
  const failed: PlannedImage[] = [];
  for (const image of input.planned.images) {
    try {
      const text = input.sidecars[image.sidecarPath];
      const job = text === undefined ? image.job : jobOf(text);
      checkSidecarTemplate(input.config, job, image.sidecarPath);
      files[image.path] = await renderOne(plugin, input.ctx, job, settings);
    } catch (error) {
      input.warn(`The image ${image.path} was not made: ${messageOf(error)}`);
      failed.push(image);
    }
  }
  return { files, failed };
}

/** The `outputs.images` entries and each channel's image paths for the images that were made. */
export function visualOutputs(images: readonly PlannedImage[]): {
  images: ReleaseBundle["outputs"]["images"];
  byChannel: Map<string, string[]>;
} {
  const byChannel = new Map<string, string[]>();
  for (const image of images) {
    byChannel.set(image.channel, [...(byChannel.get(image.channel) ?? []), image.path]);
  }
  return {
    images: images.map((image) => ({ path: image.path, kind: "template", itemId: image.itemId })),
    byChannel,
  };
}

export interface RenderBundleOptions {
  /** The bundle folder. */
  dir: string;
  renderer: VisualsRenderer;
  config: Config;
  ctx: Ctx;
  warn?: ((message: string) => void) | undefined;
}

/**
 * Renders every image of a bundle again from its sidecar, with no model call. The PNG itself
 * may be missing, as it is in a bundle taken from the bundle branch: an image is one
 * `release.json` lists, a PNG in the folder, or any `.json` file that holds a render job.
 * The sidecar of an image the bundle lists or holds must be readable, and a template image
 * the bundle lists must have its PNG or its sidecar. A screenshot has no sidecar (it would
 * hold the capture itself), so a listed screenshot whose PNG is gone is taken off the list with
 * a warning. Returns the bundle-relative paths written.
 */
export async function renderBundle(options: RenderBundleOptions): Promise<string[]> {
  const { dir, renderer } = options;
  const bundle = await readBundle(dir);
  // Keyed without case, as `writeBundle` compares paths: one image is never drawn under two names.
  const candidates = new Map<string, string>();
  const templates = new Set<string>();
  const screenshots = new Set<string>();
  for (const image of bundle.outputs.images) {
    if (!/\.png$/i.test(image.path)) continue;
    const folded = image.path.toLowerCase();
    if (!candidates.has(folded)) candidates.set(folded, image.path);
    if (image.kind === "template") templates.add(folded);
    else screenshots.add(folded);
  }
  const onDisk = new Set<string>();
  const loose: string[] = [];
  await walk(dir, "", (key) => {
    if (/\.png$/i.test(key)) {
      const folded = key.toLowerCase();
      onDisk.add(folded);
      if (!candidates.has(folded)) candidates.set(folded, key);
    } else if (key.endsWith(".json") && key !== RELEASE_JSON) loose.push(key);
  });
  const settings = rendererSettings(renderer.plugin, options.config);
  const files: Record<string, Uint8Array<ArrayBuffer>> = {};
  const lost = new Set<string>();
  const draw = (image: string, job: RenderJob) =>
    renderOne(renderer.plugin, options.ctx, job, settings).catch((error: unknown) => {
      throw new Error(`Rendering ${image} failed: ${messageOf(error)}`, { cause: error });
    });
  for (const image of [...candidates.values()].sort()) {
    const sidecar = `${image.slice(0, -".png".length)}.json`;
    const text = await readPlainFile(dir, sidecar);
    if (text === undefined) {
      const folded = image.toLowerCase();
      if (templates.has(folded) && !onDisk.has(folded)) {
        throw new Error(
          `The bundle in ${dir} lists the image ${image}, but neither it nor its sidecar ${sidecar} is there.`,
        );
      }
      if (screenshots.has(folded) && !onDisk.has(folded)) {
        lost.add(folded);
        options.warn?.(`The screenshot ${image} is not in the bundle, so it was left out.`);
      }
      continue;
    }
    let job: RenderJob;
    try {
      job = jobOf(text);
    } catch {
      throw new Error(`The sidecar ${sidecar} in ${dir} cannot be read as a render job.`);
    }
    checkSidecarTemplate(options.config, job, sidecar);
    files[image] = await draw(image, job);
  }
  // A sidecar with no image yet, and none listed: any other JSON file is left alone.
  for (const sidecar of loose.sort()) {
    const image = `${sidecar.slice(0, -".json".length)}.png`;
    if (candidates.has(image.toLowerCase())) continue;
    let job: RenderJob;
    try {
      job = jobOf((await readPlainFile(dir, sidecar)) ?? "");
    } catch {
      continue;
    }
    checkSidecarTemplate(options.config, job, sidecar);
    files[image] = await draw(image, job);
  }
  const kept =
    lost.size === 0
      ? bundle
      : {
          ...bundle,
          outputs: {
            ...bundle.outputs,
            images: bundle.outputs.images.filter((image) => !lost.has(image.path.toLowerCase())),
          },
        };
  if (Object.keys(files).length > 0 || lost.size > 0) await writeBundle(dir, kept, files);
  return Object.keys(files);
}

/** Every regular file under the bundle folder, as `/`-separated keys. Symlinks are not followed. */
async function walk(dir: string, prefix: string, visit: (key: string) => void): Promise<void> {
  const entries = await readdir(prefix === "" ? dir : join(dir, prefix), { withFileTypes: true });
  for (const entry of entries) {
    const key = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) await walk(dir, key, visit);
    else if (entry.isFile()) visit(key);
  }
}

/** The text of a bundle file, or `undefined` when it is missing or reached through a link. */
async function readPlainFile(dir: string, rel: string): Promise<string | undefined> {
  let at = dir;
  try {
    safeJoin(dir, rel);
    for (const segment of rel.split("/")) {
      at = join(at, segment);
      if ((await lstat(at)).isSymbolicLink()) return undefined;
    }
    return await readFile(at, "utf8");
  } catch {
    return undefined;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
