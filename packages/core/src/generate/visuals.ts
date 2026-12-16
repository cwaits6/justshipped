// SPDX-License-Identifier: Apache-2.0
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  Config,
  Ctx,
  Item,
  ReleaseBundle,
  RendererPlugin,
  RenderJob,
  VideoPlugin,
} from "@justshipped/sdk";
import { z } from "zod";
import { type ArtBrief, type ArtTemplate, type Direction, directArt } from "../ai/art";
import type { ModelSession } from "../ai/call";
import { brand as coreBrand } from "../brand";
import { linkOnBundlePath, readBundle, safeJoin, writeBundle } from "../bundle";
import { cardAltText } from "../outputs/alt-text";
import { EMAIL_IMAGE_SIZE, type ImageSize, imageSizeFor, POST_IMAGE_SIZE } from "../outputs/sizes";
import type { NameRules } from "../write/check";
import { isBackdropPath, loadBackdrop } from "./backdrops";
import { isScreenshotPath, loadScreenshot } from "./screenshots";
import { DEMO_PATH, listedClips, makeClips } from "./video";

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
  /** The layouts it draws, chosen with the `variant` field; the first is its default. */
  variants?: readonly string[] | undefined;
  /** The fields it reads. */
  fields?: readonly string[] | undefined;
}

/** A design an image can be drawn in, kept in its sidecar so the studio can offer it. */
export interface ImageVariation {
  template: string;
  fields: Record<string, string>;
  /** The item it features. */
  itemId: string;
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
  /** Every design offered for it, the drawn one first; empty when variations are off. */
  variations: ImageVariation[];
  /** What the art director would paint behind it, checked; only when backdrops are on. */
  backdropPrompt?: string | undefined;
}

export interface PlanVisualsInput {
  config: Config;
  items: readonly Item[];
  /** How a headline is checked against the items a person renamed (from the write stage). */
  nameRules?: NameRules | undefined;
  app: string;
  version: string;
  /** The social channels this run wrote a post for. */
  channels: readonly string[];
  /** Whether this run wrote the blog post. */
  post?: boolean | undefined;
  /** Whether this run wrote the newsletter. */
  email?: boolean | undefined;
  /**
   * The screenshots this run took (`images/screenshot-<n>.png`, each with its item). A template
   * that reads the `screenshot` field gets the path of its featured item's, and shows it.
   */
  screenshots?: readonly { path: string; itemId?: string | undefined }[] | undefined;
  /**
   * The outputs of the bundle this run replaces. An image it already had keeps its file name,
   * so a person's edit of its sidecar (a text override on that path) still applies.
   */
  previous?: ReleaseBundle["outputs"] | undefined;
  renderer: VisualsRenderer | undefined;
  /**
   * The model that art-directs the variations, while there is budget. Without it they come
   * from the templates' layouts by rule.
   */
  art?: { session: () => ModelSession | undefined; model: string } | undefined;
  /**
   * An image model will paint a picture behind the words: the art director also describes
   * one per design. Off unless `outputs.images.backdrop` is set.
   */
  backdrops?: boolean | undefined;
  /** The owner's checked voice profile, for the art director. */
  voiceProfile?: string | undefined;
  /** How earlier posts did (`outputs.learn_from_engagement`), for the art director. */
  pastPosts?: string | undefined;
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
  const base = (template.split(/[\\/]/).pop() ?? "").replace(/\.(?:[jt]sx|template\.json)$/i, "");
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
  const shotOf = (itemId: string) => screenshotFor(input.screenshots, itemId);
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
  const designs = await designsFor(input, {
    template,
    own,
    owners: owners.map((owner) => ({ owner, size: sizeOf(owner) })),
  });
  for (const [index, owner] of owners.entries()) {
    const { width, height } = sizeOf(owner);
    const variations = designs?.variations[index] ?? [];
    const backdropPrompt = designs?.prompts[index];
    const first = variations[0];
    const job: RenderJob = {
      template: first?.template ?? template,
      fields: first?.fields ?? {
        title: top.title,
        summary: top.summary,
        version: input.version,
        app: input.app,
        ...(own?.fields?.includes("screenshot") && shotOf(top.id) !== undefined
          ? { screenshot: shotOf(top.id) as string }
          : {}),
      },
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
    // The alternatives ride in the sidecar: the studio shows them with no model call, and
    // picking one rewrites the sidecar, a person's edit kept like any other.
    if (variations.length > 1) sidecar = { ...sidecar, variation: 0, variations };
    // Written by rules from the card's own words; "" says no alt text (`alt_text: false`).
    sidecar = { ...sidecar, alt: config.outputs.images.alt_text ? cardAltText(job.fields) : "" };
    const name = names.get(owner) as string;
    planned.images.push({
      path: `${name}.png`,
      sidecarPath: `${name}.json`,
      owner,
      itemId: first?.itemId ?? top.id,
      job,
      variations: variations.length > 1 ? variations : [],
      ...(backdropPrompt === undefined ? {} : { backdropPrompt }),
    });
    planned.sidecars[`${name}.json`] = `${JSON.stringify(sidecar, null, 2)}\n`;
  }
  return planned;
}

/** The first screenshot of an item, by bundle path. */
function screenshotFor(
  screenshots: PlanVisualsInput["screenshots"],
  itemId: string,
): string | undefined {
  return screenshots?.find((shot) => shot.itemId === itemId)?.path;
}

/** The shipped templates that lay themselves out for any size, offered beside the app's own. */
export const VARIATION_TEMPLATES: readonly string[] = ["feature-card", "release-summary"];

/** The platform an image is for, as the art director reads it. */
function platformOf(owner: ImageOwner): string {
  return owner.kind === "social"
    ? owner.channel
    : owner.kind === "post"
      ? "blog post share image"
      : "newsletter header";
}

/**
 * Each image's designs, in `owners` order, or `undefined` when variations are off
 * (`outputs.images.variations` of 1) or no template fits: then every image is drawn once from
 * the app's template, as before. The choices are the app's template, any other responsive
 * template the config lists, and the shipped responsive ones; a non-responsive app template
 * keeps variations off, since its size is its own.
 */
async function designsFor(
  input: PlanVisualsInput,
  plan: {
    template: string;
    own: TemplateSize | undefined;
    owners: { owner: ImageOwner; size: ImageSize }[];
  },
): Promise<{ variations: ImageVariation[][]; prompts: (string | undefined)[] } | undefined> {
  const { config, renderer } = input;
  const count = config.outputs.images.variations;
  const backdrops = input.backdrops === true && input.art !== undefined;
  // With backdrops on, the art director runs even for one design: it describes the picture.
  if ((count <= 1 && !backdrops) || renderer === undefined || plan.own?.responsive !== true) {
    return undefined;
  }
  const metas = new Map<string, TemplateSize>([[plan.template, plan.own]]);
  for (const id of [...config.outputs.social.image_templates.slice(1), ...VARIATION_TEMPLATES]) {
    if (metas.has(id)) continue;
    try {
      const meta = await renderer.size?.(id, input.cwd);
      if (meta?.responsive === true) metas.set(id, meta);
    } catch {
      // A template that cannot be read is simply not offered.
    }
  }
  const templates: ArtTemplate[] = [...metas].map(([id, meta]) => ({
    id,
    variants: (meta.variants ?? []).filter((variant) => SLUG.test(variant)),
  }));
  const items = input.items.map((item) => ({
    id: item.id,
    title: item.title,
    summary: item.summary,
    kind: item.kind,
    importance: item.importance,
    ...(item.overridden?.includes("title") ? { fixedTitle: true } : {}),
  }));
  const colors = config.brand.colors ?? {};
  const brief: ArtBrief = {
    app: input.app,
    version: input.version,
    brand: {
      colors: {
        ink: colors.ink ?? coreBrand.colors.ink,
        paper: colors.paper ?? coreBrand.colors.paper,
        accent: colors.accent ?? colors.primary ?? coreBrand.colors.mint,
        ...(colors.primary === undefined ? {} : { primary: colors.primary }),
      },
      fonts: {
        heading: config.brand.fonts?.heading?.name ?? coreBrand.fonts.mono.family,
        body: config.brand.fonts?.body?.name ?? coreBrand.fonts.body.family,
      },
      logo: config.brand.logo !== undefined,
    },
    voice: {
      tone: config.voice.tone,
      bannedWords: config.voice.banned_words,
      ...(input.voiceProfile === undefined ? {} : { profile: input.voiceProfile }),
      ...(input.pastPosts === undefined ? {} : { pastPosts: input.pastPosts }),
    },
    check: {
      bannedWords: config.voice.banned_words,
      glossary: config.voice.glossary,
      allowTokens: [input.app],
      ...input.nameRules,
    },
    items,
    images: plan.owners.map(({ owner, size }, index) => ({
      key: `image-${index + 1}`,
      platform: platformOf(owner),
      width: size.width,
      height: size.height,
    })),
    templates,
    count,
    ...(backdrops ? { backdrops: true } : {}),
  };
  const art = await directArt(brief, {
    // Asked only now, so a run with variations off never touches the budget or warns.
    session: input.art?.session(),
    model: input.art?.model ?? "",
  });
  for (const warning of art.warnings) input.warn(warning);
  const byId = new Map(items.map((item) => [item.id, item]));
  // One picture per image, not per design, to bound the cost: the drawn design's description,
  // else the first design that has one.
  const prompts = brief.images.map((image) => {
    const designs = art.directions.get(image.key) ?? [];
    return designs.find((direction) => direction.backdrop !== undefined)?.backdrop;
  });
  const variations = brief.images.map((image) => {
    const seen = new Set<string>();
    const variations: ImageVariation[] = [];
    for (const direction of art.directions.get(image.key) ?? []) {
      const meta = metas.get(direction.template);
      if (meta === undefined) continue;
      const variation = {
        template: direction.template,
        fields: fieldsOf(direction, meta, input, byId),
        itemId: direction.itemId,
      };
      // A template that ignores a choice draws two designs the same: offer it once.
      const key = JSON.stringify([variation.template, variation.fields]);
      if (seen.has(key)) continue;
      seen.add(key);
      variations.push(variation);
    }
    return variations;
  });
  // With one design asked for, the art director ran only to describe the picture: the image
  // keeps the design made by rule, exactly as without backdrops.
  return { variations: count <= 1 ? variations.map(() => []) : variations, prompts };
}

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

/**
 * A design's fields. Every template gets the headline as `title`, the supporting line as
 * `summary`, and the version and app; one that reads `item1` gets the top items, the featured
 * one first; one with layouts gets `variant` and `emphasis`, and any other that reads
 * `emphasis` gets that; one that reads `screenshot` gets the featured item's capture, by path.
 */
function fieldsOf(
  direction: Direction,
  meta: TemplateSize,
  input: PlanVisualsInput,
  items: ReadonlyMap<string, { title: string; importance: number }>,
): Record<string, string> {
  const fields: Record<string, string> = {
    title: direction.headline,
    summary: direction.subline,
    version: input.version,
    app: input.app,
  };
  const reads = new Set(meta.fields ?? []);
  if (reads.has("item1")) {
    const featured = items.get(direction.itemId);
    const others = input.items
      .filter((item) => item.id !== direction.itemId)
      .map((item, index) => ({ item, index }))
      .sort((a, b) => b.item.importance - a.item.importance || a.index - b.index)
      .map(({ item }) => item);
    const titles = [...(featured ? [featured] : []), ...others].map((item) => item.title);
    for (const [index, title] of titles.slice(0, 3).entries()) fields[`item${index + 1}`] = title;
  }
  if (direction.variant !== undefined) fields.variant = direction.variant;
  if (direction.variant !== undefined || reads.has("emphasis")) {
    fields.emphasis = direction.emphasis;
  }
  // A path in the bundle, never the picture: the core reads it when the image is drawn.
  const screenshot = reads.has("screenshot")
    ? screenshotFor(input.screenshots, direction.itemId)
    : undefined;
  if (screenshot !== undefined) fields.screenshot = screenshot;
  return fields;
}

/**
 * The item a sidecar's design in use features: `variations[variation].itemId` when the sidecar
 * offers designs and that item is one of `known`, else `fallback`. A kept or picked design can
 * feature another item than the first design did.
 */
export function chosenItemId(
  text: string | undefined,
  fallback: string | undefined,
  known: ReadonlySet<string>,
): string | undefined {
  if (text === undefined) return fallback;
  try {
    const { variation, variations } = JSON.parse(text) as {
      variation?: unknown;
      variations?: unknown;
    };
    if (typeof variation !== "number" || !Array.isArray(variations)) return fallback;
    const itemId = (variations[variation] as { itemId?: unknown } | undefined)?.itemId;
    return typeof itemId === "string" && known.has(itemId) ? itemId : fallback;
  } catch {
    return fallback;
  }
}

/**
 * A kept sidecar's text with each `screenshot` field it has pointed at this run's capture of
 * the item it shows: the design in use shows `itemId`, each offered design its own `itemId`.
 * Captures are named by position (`images/screenshot-<n>.png`), so when the routes change a
 * kept path can name another item's capture. A field whose item has no capture now is removed;
 * a sidecar without the field gets none. The text is returned as it was when nothing moves.
 */
export function retargetScreenshots(
  text: string,
  itemId: string | undefined,
  screenshots: PlanVisualsInput["screenshots"],
): string {
  let sidecar: unknown;
  try {
    sidecar = JSON.parse(text);
  } catch {
    return text;
  }
  if (typeof sidecar !== "object" || sidecar === null) return text;
  let moved = false;
  const follow = (holder: unknown, id: unknown) => {
    const fields = (holder as { fields?: unknown } | null)?.fields;
    if (typeof fields !== "object" || fields === null) return;
    const record = fields as Record<string, unknown>;
    if (typeof record.screenshot !== "string") return;
    const now = typeof id === "string" ? screenshotFor(screenshots, id) : undefined;
    if (now === record.screenshot) return;
    if (now === undefined) delete record.screenshot;
    else record.screenshot = now;
    moved = true;
  };
  follow(sidecar, itemId);
  const { variations } = sidecar as { variations?: unknown };
  if (Array.isArray(variations)) {
    for (const design of variations) follow(design, (design as { itemId?: unknown })?.itemId);
  }
  return moved ? `${JSON.stringify(sidecar, null, 2)}\n` : text;
}

/** What a sidecar must hold to render its image again. */
const Sidecar = z.looseObject({
  template: z.string().min(1),
  fields: z.record(z.string(), z.string()),
  width: z.number(),
  height: z.number(),
  /** `images/backdrops/<name>.png`: the picture drawn behind the words. */
  backdrop: z.string().optional(),
});

/** A sidecar's job, and the picture it names behind the words (unchecked: see `withBackdrop`). */
function jobOf(text: string): { job: RenderJob; backdrop: string | undefined } {
  const { template, fields, width, height, backdrop } = Sidecar.parse(JSON.parse(text));
  return { job: { template, fields, width, height }, backdrop };
}

/**
 * The job with its pictures: the one behind the words, read only from the bundle's
 * `images/backdrops` folder, and the screenshot its `screenshot` field names, read only from
 * `images/screenshot-<n>.png`; either from the bundle or from the files this run just made
 * (`pending`). A sidecar that names any other path, or a picture that is missing, draws without
 * it, with a warning.
 */
export async function withBackdrop(
  job: RenderJob,
  backdrop: string | undefined,
  options: {
    dir: string;
    pending?: Readonly<Record<string, Uint8Array>> | undefined;
    sidecar: string;
    warn?: ((message: string) => void) | undefined;
  },
): Promise<RenderJob> {
  job = await withScreenshot(job, options);
  if (backdrop === undefined || backdrop === "") return job;
  if (!isBackdropPath(backdrop)) {
    options.warn?.(
      `The sidecar ${options.sidecar} names a picture outside images/backdrops/, so it was drawn without one.`,
    );
    return job;
  }
  const url = await loadBackdrop(options.dir, backdrop, options.pending);
  if (url === undefined) {
    options.warn?.(
      `The picture ${backdrop} is not in the bundle, so ${options.sidecar} was drawn without it.`,
    );
    return job;
  }
  return { ...job, backdrop: url };
}

/**
 * The job with the screenshot its `screenshot` field names, as a data URL. A field that names
 * anything but `images/screenshot-<n>.png`, or a capture that is not there (a bundle taken from
 * the bundle branch, which does not carry them), draws the image without one, with a warning.
 */
async function withScreenshot(
  job: RenderJob,
  options: {
    dir: string;
    pending?: Readonly<Record<string, Uint8Array>> | undefined;
    sidecar: string;
    warn?: ((message: string) => void) | undefined;
  },
): Promise<RenderJob> {
  const rel = job.fields.screenshot;
  if (rel === undefined || rel === "") return job;
  if (!isScreenshotPath(rel)) {
    options.warn?.(
      `The sidecar ${options.sidecar} names a screenshot that is not an images/screenshot-<n>.png, so it was drawn without one.`,
    );
    return job;
  }
  const url = await loadScreenshot(options.dir, rel, options.pending);
  if (url === undefined) {
    options.warn?.(
      `The screenshot ${rel} is not in the bundle, so ${options.sidecar} was drawn without it.`,
    );
    return job;
  }
  return { ...job, screenshot: url };
}

/**
 * Whether a sidecar may name `template`. A template file is code the renderer runs, and a
 * sidecar is a bundle file anyone editing the bundle (or its branch) can change, so a path is
 * drawn only when the config lists it in `outputs.social.image_templates`. A plain id names one
 * of the renderer's own templates.
 */
export function sidecarTemplateAllowed(config: Config, template: string): boolean {
  const isPath = /[\\/]/.test(template) || /\.(?:[jt]sx|json)$/i.test(template);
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
  /** The bundle folder, where pictures behind the words are read from. */
  dir: string;
  /** Pictures (backdrops, screenshots) this run made and has not written yet, by bundle path. */
  backdrops?: Readonly<Record<string, Uint8Array>> | undefined;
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
      const read = text === undefined ? { job: image.job, backdrop: undefined } : jobOf(text);
      checkSidecarTemplate(input.config, read.job, image.sidecarPath);
      const job = await withBackdrop(read.job, read.backdrop, {
        dir: input.dir,
        pending: input.backdrops,
        sidecar: image.sidecarPath,
        warn: input.warn,
      });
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
  /**
   * The video plugins `outputs.video.plugin` may name. With video on, each clip the bundle
   * lists is made again from its sidecar, after its frames are drawn.
   */
  video?: readonly VideoPlugin[] | undefined;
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
  const { dir } = options;
  const bundle = await readBundle(dir);
  // Every language's images: the first language's, and each other one's under `<tag>/images/`.
  const listed = [
    ...bundle.outputs.images,
    ...Object.values(bundle.translations ?? {}).flatMap(
      (translation) => translation.outputs.images,
    ),
  ];
  const { files, lost } = await drawFolder({ ...options, listed, manifest: RELEASE_JSON });
  // A recorded demo has no sidecar (it is the recording), so the bundle branch does not carry
  // it: a listed one whose WebM is gone comes off the list, and the clips are made without it.
  const lostDemos = new Set<string>();
  for (const demo of bundle.outputs.demos ?? []) {
    if (!(await demoOnDisk(dir, demo.path))) {
      lostDemos.add(demo.path);
      options.warn?.(
        `The recorded demo ${demo.path} is not in the bundle, so the clips go without it.`,
      );
    }
  }
  // Clips last, from the frames just drawn: a clip's sidecar lists them and how long each shows.
  if (options.video !== undefined) {
    Object.assign(
      files,
      await makeClips({
        config: options.config,
        clips: listedClips(bundle),
        pending: files,
        lostDemos,
        plugins: options.video,
        dir,
        ctx: options.ctx,
        warn: options.warn ?? (() => {}),
      }),
    );
  }
  const demos = (bundle.outputs.demos ?? []).filter((demo) => !lostDemos.has(demo.path));
  const kept =
    lost.size === 0 && lostDemos.size === 0
      ? bundle
      : {
          ...bundle,
          outputs: {
            ...bundle.outputs,
            images: bundle.outputs.images.filter((image) => !lost.has(image.path.toLowerCase())),
            ...(demos.length > 0 ? { demos } : { demos: undefined }),
          },
        };
  if (Object.keys(files).length > 0 || lost.size > 0 || lostDemos.size > 0) {
    await writeBundle(dir, kept, files);
  }
  return Object.keys(files);
}

export interface DrawFolderOptions {
  /** The bundle or roundup folder. */
  dir: string;
  /** The images its manifest lists. */
  listed: readonly { path: string; kind: string }[];
  /** The manifest's own file name, never read as a sidecar. */
  manifest: string;
  renderer: VisualsRenderer;
  config: Config;
  ctx: Ctx;
  warn?: ((message: string) => void) | undefined;
}

/**
 * Draws every image of a bundle or roundup folder again from its sidecar, and writes nothing:
 * an image is one the manifest lists, a PNG in the folder, or any `.json` file that holds a
 * render job. A listed template image with neither its PNG nor its sidecar fails; a listed
 * screenshot whose PNG is gone is returned in `lost` (lower-cased) with a warning.
 */
export async function drawFolder(
  options: DrawFolderOptions,
): Promise<{ files: Record<string, Uint8Array<ArrayBuffer>>; lost: Set<string> }> {
  const { dir, renderer, listed } = options;
  // Keyed without case, as `writeBundle` compares paths: one image is never drawn under two names.
  const candidates = new Map<string, string>();
  const templates = new Set<string>();
  const screenshots = new Set<string>();
  for (const image of listed) {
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
    } else if (key.endsWith(".json") && key !== options.manifest) loose.push(key);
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
    // A screenshot's sidecar records what it shows, not a render job: a capture is never drawn.
    const text = isScreenshotPath(image) ? undefined : await readPlainFile(dir, sidecar);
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
    let read: ReturnType<typeof jobOf>;
    try {
      read = jobOf(text);
    } catch {
      throw new Error(`The sidecar ${sidecar} in ${dir} cannot be read as a render job.`);
    }
    checkSidecarTemplate(options.config, read.job, sidecar);
    files[image] = await draw(
      image,
      await withBackdrop(read.job, read.backdrop, { dir, sidecar, warn: options.warn }),
    );
  }
  // A sidecar with no image yet, and none listed: any other JSON file is left alone.
  for (const sidecar of loose.sort()) {
    const image = `${sidecar.slice(0, -".json".length)}.png`;
    if (candidates.has(image.toLowerCase()) || isScreenshotPath(image)) continue;
    let read: ReturnType<typeof jobOf>;
    try {
      read = jobOf((await readPlainFile(dir, sidecar)) ?? "");
    } catch {
      continue;
    }
    checkSidecarTemplate(options.config, read.job, sidecar);
    files[image] = await draw(
      image,
      await withBackdrop(read.job, read.backdrop, { dir, sidecar, warn: options.warn }),
    );
  }
  return { files, lost };
}

/** Whether a listed recorded demo is a WebM in the bundle, where demos go, through no link. */
async function demoOnDisk(dir: string, rel: string): Promise<boolean> {
  if (!DEMO_PATH.test(rel)) return false;
  try {
    if (await linkOnBundlePath(dir, rel)) return false;
    return (await lstat(safeJoin(dir, rel))).isFile();
  } catch {
    return false;
  }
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
