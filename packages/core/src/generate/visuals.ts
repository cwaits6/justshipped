// SPDX-License-Identifier: Apache-2.0
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config, Ctx, Item, ReleaseBundle, RendererPlugin, RenderJob } from "@justshipped/sdk";
import { z } from "zod";
import { readBundle, safeJoin, writeBundle } from "../bundle";
import { EMAIL_IMAGE_SIZE, type ImageSize, imageSizeFor, POST_IMAGE_SIZE } from "../outputs/sizes";

const DEFAULT_TEMPLATE = "feature-card";
const DEFAULT_SIZE = { width: 1080, height: 1080 };
const IMAGES_DIR = "images";
const RELEASE_JSON = "release.json";

/** The renderer a run draws images with, as the CLI hands it to the pipeline. */
export interface VisualsRenderer {
  plugin: RendererPlugin;
  /** The sidecar for a job. Without it the sidecar holds the job alone. */
  sidecar?: ((job: RenderJob, settings: never, cwd: string) => Promise<object>) | undefined;
  /**
   * The size a template is meant to be drawn at, and whether it lays itself out for any size
   * (`responsive`). Without an answer the image is square and drawn at that one size.
   */
  size?:
    | ((
        template: string,
        cwd: string,
      ) => TemplateSize | undefined | Promise<TemplateSize | undefined>)
    | undefined;
}

/** What a renderer says about a template's size. */
export interface TemplateSize {
  width: number;
  height: number;
  /** The template reads `width` and `height` and fits itself to them: drawn at each platform's size. */
  responsive?: boolean | undefined;
}

/** What an image belongs to: a social post, the blog post, or the newsletter. */
export type ImageOwner = { kind: "social"; channel: string } | { kind: "post" } | { kind: "email" };

export interface PlannedImage {
  /** Bundle-relative path of the PNG. */
  path: string;
  /** Bundle-relative path of its sidecar. */
  sidecarPath: string;
  owner: ImageOwner;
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
  /** Whether this run wrote the blog post. */
  post?: boolean | undefined;
  /** Whether this run wrote the newsletter. */
  email?: boolean | undefined;
  /**
   * The outputs of the bundle this run replaces. An image it already had keeps its file name,
   * so a person's edit of its sidecar (a text override on that path) still applies.
   */
  previous?: ReleaseBundle["outputs"] | undefined;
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

/** The name stem of an image, after the template stem: the channel, or the piece it heads. */
function ownerKey(owner: ImageOwner): string {
  return owner.kind === "social" ? owner.channel : owner.kind === "post" ? "blog" : "newsletter";
}

/** An image's path without `.png`: `images/<template stem>-<owner>`. */
function baseName(stem: string, owner: ImageOwner): string {
  return `${IMAGES_DIR}/${stem}-${ownerKey(owner)}`;
}

/** What may follow the template stem in a reused image name. */
const OWNER_NAME = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Each channel's image name in the bundle being replaced, without `.png`. Only a plain
 * `images/<stem>-<letters, digits, dashes>.png` of the same template is kept: `release.json`
 * is a file anyone editing the bundle can change, so its paths are checked before reuse.
 */
function earlierNames(
  previous: ReleaseBundle["outputs"] | undefined,
  stem: string,
): Map<string, string> {
  const names = new Map<string, string>();
  const prefix = `${IMAGES_DIR}/${stem}-`;
  for (const post of previous?.social ?? []) {
    const [image] = post.images;
    if (image === undefined || !image.startsWith(prefix) || !image.endsWith(".png")) continue;
    if (OWNER_NAME.test(image.slice(prefix.length, -4))) {
      names.set(post.channel, image.slice(0, -4));
    }
  }
  return names;
}

/**
 * One image per piece that carries one, each at its platform's size (`outputs/sizes`): every
 * social post, the blog post and the newsletter. A channel the size table does not know gets
 * the template's own size, else a square. The template is the first
 * `outputs.social.image_templates` entry, else the feature card; each image shows the
 * release's top item. Item text is model- or commit-derived, so it only ever goes into the
 * job's fields, never into a path: a file name is the template's stem and the channel name,
 * which the write stage has already checked. Nothing is rendered here.
 */
export async function planVisuals(input: PlanVisualsInput): Promise<PlannedVisuals> {
  const { config, renderer } = input;
  const none: PlannedVisuals = { images: [], sidecars: {} };
  if (!config.outputs.images.enabled) return none;
  // The highest importance, the first listed on a tie.
  const top = input.items.reduce<Item | undefined>(
    (best, item) => (best === undefined || item.importance > best.importance ? item : best),
    undefined,
  );
  const owners: ImageOwner[] = [
    ...input.channels.map((channel): ImageOwner => ({ kind: "social", channel })),
    ...(input.post ? [{ kind: "post" } as const] : []),
    ...(input.email ? [{ kind: "email" } as const] : []),
  ];
  if (owners.length === 0 || top === undefined) return none;
  if (renderer === undefined) {
    input.warn("No renderer is available, so no images were made.");
    return none;
  }
  const template = config.outputs.social.image_templates[0] ?? DEFAULT_TEMPLATE;
  const stem = stemOf(template);
  let own: TemplateSize | undefined;
  try {
    own = await renderer.size?.(template, input.cwd);
  } catch {
    // A template that cannot be read fails when it is drawn, with its own message.
    own = undefined;
  }
  // Only the two numbers: what answers may carry more than a size.
  const fallback: ImageSize = own ? { width: own.width, height: own.height } : DEFAULT_SIZE;
  // A template that does not say it fits any size is drawn at its own size everywhere, as before.
  const sizeOf = (owner: ImageOwner): ImageSize =>
    own?.responsive !== true
      ? fallback
      : owner.kind === "post"
        ? POST_IMAGE_SIZE
        : owner.kind === "email"
          ? EMAIL_IMAGE_SIZE
          : (imageSizeFor(owner.channel) ?? fallback);
  const settings = rendererSettings(renderer.plugin, config);
  const planned: PlannedVisuals = { images: [], sidecars: {} };
  const earlier = earlierNames(input.previous, stem);
  // The blog post's and the newsletter's names are fixed and taken first. A custom channel may
  // share one of them: it is numbered. An image the replaced bundle had keeps its name, unless
  // a fixed name is already there.
  const taken = new Set<string>(
    owners.flatMap((owner) => (owner.kind === "social" ? [] : [baseName(stem, owner)])),
  );
  const names = new Map<ImageOwner, string>();
  for (const owner of owners) {
    if (owner.kind !== "social") {
      names.set(owner, baseName(stem, owner));
      continue;
    }
    const kept = earlier.get(owner.channel);
    if (kept !== undefined && !taken.has(kept)) {
      names.set(owner, kept);
      taken.add(kept);
    }
  }
  for (const owner of owners) {
    if (names.has(owner)) continue;
    const base = baseName(stem, owner);
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
    taken.add(name);
    names.set(owner, name);
  }
  for (const owner of owners) {
    const { width, height } = sizeOf(owner);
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
        input.warn(`The image for ${ownerKey(owner)} was not made: ${messageOf(error)}`);
        continue;
      }
    }
    const name = names.get(owner) as string;
    planned.images.push({
      path: `${name}.png`,
      sidecarPath: `${name}.json`,
      owner,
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

/**
 * The `outputs.images` entries, each channel's image paths, and the blog post's and the
 * newsletter's, for the images that were made.
 */
export function visualOutputs(images: readonly PlannedImage[]): {
  images: ReleaseBundle["outputs"]["images"];
  byChannel: Map<string, string[]>;
  post: string[];
  email: string[];
} {
  const byChannel = new Map<string, string[]>();
  const post: string[] = [];
  const email: string[] = [];
  for (const image of images) {
    const { owner } = image;
    if (owner.kind === "post") post.push(image.path);
    else if (owner.kind === "email") email.push(image.path);
    else byChannel.set(owner.channel, [...(byChannel.get(owner.channel) ?? []), image.path]);
  }
  return {
    images: images.map((image) => ({ path: image.path, kind: "template", itemId: image.itemId })),
    byChannel,
    post,
    email,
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
