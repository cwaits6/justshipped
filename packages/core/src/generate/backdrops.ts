// SPDX-License-Identifier: Apache-2.0
// Pictures behind the words: an optional image model paints one backdrop per image, from a
// short prompt the art director wrote. Off unless `outputs.images.backdrop` names a plugin.
// The prompt is model output that read collected text, so it is checked before it is sent and
// wrapped in fixed instructions; it never forms a path. A picture lives in the bundle at
// `images/backdrops/<image name>.png`, and only a file there is ever drawn behind an image.
import { Buffer } from "node:buffer";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { Config, Ctx, ImagePlugin, Override } from "@justshipped/sdk";
import { brand as coreBrand } from "../brand";
import { safeJoin } from "../bundle";
import { applyTextOverrides } from "../bundle/bundle";
import { looksLikeSecret } from "../bundle/secrets";
import type { PlannedVisuals } from "./visuals";

export const BACKDROPS_DIR = "images/backdrops";
/** The most characters a backdrop prompt from the art director may have. */
export const MAX_BACKDROP_PROMPT = 300;
/** The largest picture file drawn behind an image. */
export const MAX_BACKDROP_BYTES = 25 * 1024 * 1024;
/** The largest picture the bundle branch carries; a larger one stays off the branch. */
export const MAX_BRANCH_BACKDROP_BYTES = 8 * 1024 * 1024;
/** The most picture bytes one bundle carries on the bundle branch. */
export const MAX_BRANCH_BACKDROPS_BYTES = 32 * 1024 * 1024;

/** `images/backdrops/<slug>.png`, and nothing else. */
const BACKDROP_PATH = /^images\/backdrops\/[a-z0-9][a-z0-9-]{0,127}\.png$/;
/** An image the run makes: `images/<slug>.png`. */
const IMAGE_PATH = /^images\/([a-z0-9][a-z0-9-]{0,127})\.png$/;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Whether `rel` names a picture the renderer may draw behind an image. */
export function isBackdropPath(rel: string): boolean {
  return BACKDROP_PATH.test(rel);
}

/** The backdrop file of an image: `images/x.png` has `images/backdrops/x.png`. */
export function backdropPathFor(image: string): string | undefined {
  const match = IMAGE_PATH.exec(image);
  return match === null ? undefined : `${BACKDROPS_DIR}/${match[1]}.png`;
}

export function isPng(bytes: Uint8Array): boolean {
  return bytes.length > 24 && PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

/** A PNG as the data URL a template draws. */
export function pngDataUrl(bytes: Uint8Array): string {
  return `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
}

/**
 * The bytes of a backdrop in the bundle folder `dir`. The path must be
 * `images/backdrops/<name>.png`, no part of it a symlink, the file inside the folder, a PNG and
 * no larger than `MAX_BACKDROP_BYTES`; anything else is refused with an error.
 */
export async function readBackdrop(dir: string, rel: string): Promise<Uint8Array> {
  if (!isBackdropPath(rel)) {
    throw new Error(`A picture behind an image must be a PNG in ${BACKDROPS_DIR}/.`);
  }
  const path = safeJoin(dir, rel);
  let at = dir;
  for (const segment of rel.split("/")) {
    at = join(at, segment);
    if ((await lstat(at)).isSymbolicLink()) {
      throw new Error(`The picture ${rel} is reached through a link, so it is not drawn.`);
    }
  }
  const inside = relative(await realpath(dir), await realpath(path));
  if (inside === "" || inside.startsWith("..") || inside.includes(`..${sep}`)) {
    throw new Error(`The picture ${rel} is outside the bundle.`);
  }
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > MAX_BACKDROP_BYTES) {
    throw new Error(`The picture ${rel} is not a file of at most 25 MiB.`);
  }
  const bytes = new Uint8Array(await readFile(path));
  if (!isPng(bytes)) throw new Error(`The picture ${rel} is not a PNG.`);
  return bytes;
}

/** A backdrop as the data URL a render job carries, or `undefined` when it cannot be drawn. */
export async function loadBackdrop(
  dir: string,
  rel: string,
  pending: Readonly<Record<string, Uint8Array>> = {},
): Promise<string | undefined> {
  if (!isBackdropPath(rel)) return undefined;
  const made = pending[rel];
  if (made !== undefined) return isPng(made) ? pngDataUrl(made) : undefined;
  try {
    return pngDataUrl(await readBackdrop(dir, rel));
  } catch {
    return undefined;
  }
}

// Saying what a picture must not hold is fine ("no text or logos"); asking for it is not.
const NEGATED =
  /\b(?:no|without|free of|never|avoid(?:ing)?)\s+(?:any\s+)?(?:visible\s+)?(?:text|letters?|words?|typography|logos?|watermarks?|numbers?|captions?|labels?|signs?|signage)(?:\s*(?:,|or|and|nor)\s*(?:any\s+)?(?:text|letters?|words?|typography|logos?|watermarks?|numbers?|captions?|labels?|signs?|signage))*/gi;
/** Asks for writing on the picture: templates draw every word. */
const WRITING =
  /\b(?:text|texts|letters?|lettering|words?|typography|typeface|fonts?|captions?|headlines?|titles?|logos?|logotypes?|watermarks?|signatures?|signs?|signage|labels?|slogans?|numbers?|digits?|screenshots?|user interface|ui|qr)\b/i;
/** Content an image model must not be asked for. */
const UNSAFE =
  /\b(?:nude|nudity|naked|nsfw|sexual|sexy|erotic\w*|porn\w*|gore|gory|bloody|blood|corpses?|weapons?|guns?|rifles?|knife|knives|bombs?|violen\w*|kill\w*|drugs?|hate|nazi\w*|swastikas?|terror\w*|celebrit\w*|trademark\w*|copyright\w*|portrait|faces?|selfie)\b/i;
/** Addresses, handles, markup and code. */
const ADDRESS = /:\/\/|\bwww\.|@|\b[a-z0-9-]+\.(?:com|net|org|io|app|dev|ai|co|xyz)\b/i;
const MARKUP = /[<>{}[\]$`|\\"“”]/;
const VERSIONISH = /\d+\.\d+/;

/**
 * The art director's backdrop prompt, or `undefined` when it may not be sent: one line of at
 * most `MAX_BACKDROP_PROMPT` characters that asks for no writing, logo, address, markup,
 * version, the app's own name, nothing unsafe and nothing shaped like a credential.
 */
export function checkBackdropPrompt(
  text: string,
  context: { app?: string | undefined; version?: string | undefined } = {},
): string | undefined {
  // Control characters become spaces, then every run of space is one.
  const visible = [...text]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 0x20 || code === 0x7f ? " " : character;
    })
    .join("");
  const line = visible.replace(/\s+/g, " ").trim();
  if (line === "" || [...line].length > MAX_BACKDROP_PROMPT) return undefined;
  const asked = line.replace(NEGATED, " ");
  if (WRITING.test(asked) || UNSAFE.test(line)) return undefined;
  if (ADDRESS.test(line) || MARKUP.test(line) || VERSIONISH.test(line)) return undefined;
  if (looksLikeSecret(line)) return undefined;
  const lower = line.toLowerCase();
  for (const name of [context.app, context.version]) {
    const needle = name?.trim().toLowerCase();
    if (needle !== undefined && needle.length >= 2 && lower.includes(needle)) return undefined;
  }
  return line;
}

/** The brand colors a picture is painted in. */
export function backdropPalette(config: Config): string[] {
  const colors = config.brand.colors ?? {};
  const palette = [
    colors.ink ?? coreBrand.colors.ink,
    colors.accent ?? colors.primary ?? coreBrand.colors.mint,
    ...(colors.primary !== undefined && colors.primary !== colors.accent ? [colors.primary] : []),
    colors.paper ?? coreBrand.colors.paper,
  ];
  return [...new Set(palette.map((color) => color.toLowerCase()))];
}

/**
 * What the image model is sent: fixed instructions around the checked prompt. Without one, a
 * calm abstract picture in the brand's colors, which reads nothing collected.
 */
export function providerPrompt(checked: string | undefined, palette: readonly string[]): string {
  return [
    "A background picture for a software release graphic; words are added on top later.",
    checked === undefined
      ? "Soft abstract shapes and gentle gradients with depth and texture."
      : `Subject: ${checked}`,
    `Palette: mostly ${palette.join(", ")}.`,
    "Abstract or a calm scene, soft light, plenty of quiet space, no clutter.",
    "Absolutely no text, letters, numbers, logos, watermarks, signs, user interfaces or recognizable people.",
    "Safe for work.",
  ].join(" ");
}

/** The image model a run paints with, or why there is none. */
export function selectImagePlugin(
  config: Config,
  plugins: readonly ImagePlugin[],
): { plugin: ImagePlugin; settings: unknown; max: number } | { problem: string } | undefined {
  const entry = config.outputs.images.backdrop;
  if (entry === undefined) return undefined;
  const plugin = plugins.find((candidate) => candidate.id === entry.plugin);
  if (plugin === undefined) {
    return {
      problem: `outputs.images.backdrop names the image plugin ${JSON.stringify(entry.plugin)}, which is not available, so no pictures were made.`,
    };
  }
  const parsed = plugin.settings.safeParse(entry.settings);
  if (!parsed.success) {
    const where = parsed.error.issues
      .map((issue) => `outputs.images.backdrop.settings.${issue.path.join(".") || "(settings)"}`)
      .join(", ");
    return { problem: `${where} is not valid, so no pictures were made.` };
  }
  return { plugin, settings: parsed.data, max: entry.max_per_run };
}

/** One image that may get a picture behind its words. */
export interface BackdropCandidate {
  /** `images/<name>.png`. */
  image: string;
  width: number;
  height: number;
  /** The checked prompt from the art director; without one only a picture already made is used. */
  prompt?: string | undefined;
}

export interface MakeBackdropsInput {
  config: Config;
  candidates: readonly BackdropCandidate[];
  plugins: readonly ImagePlugin[];
  /** The bundle folder: a picture already there is used again, at no cost. */
  dir: string;
  ctx: Ctx;
  /** Nothing is painted: only pictures already made are used. */
  dryRun: boolean;
  warn: (message: string) => void;
}

export interface MadeBackdrops {
  /** Backdrop path to its PNG bytes: new and earlier pictures, to write with the bundle. */
  files: Record<string, Uint8Array<ArrayBuffer>>;
  /** Image path to its backdrop path. */
  byImage: Map<string, string>;
  /** Pictures painted by this run. */
  made: number;
}

/**
 * One picture per image, at most `max_per_run` new ones per run: a picture already in the
 * bundle is used again, anything over the cap is skipped with one warning, and the first
 * failed call stops the rest with one warning. Nothing happens when the backdrop is off.
 */
export async function makeBackdrops(input: MakeBackdropsInput): Promise<MadeBackdrops> {
  const result: MadeBackdrops = { files: {}, byImage: new Map(), made: 0 };
  const selected = selectImagePlugin(input.config, input.plugins);
  if (selected === undefined) return result;
  // With the plugin unusable (a typo, settings that do not parse) nothing new is painted, but
  // the pictures already paid for are kept, so the run does not delete them as stale.
  const usable = "problem" in selected ? undefined : selected;
  if ("problem" in selected) input.warn(selected.problem);
  const palette = backdropPalette(input.config);
  let skipped = 0;
  let stopped = false;
  for (const candidate of input.candidates) {
    const path = backdropPathFor(candidate.image);
    if (path === undefined) continue;
    const earlier = await readBackdrop(input.dir, path).catch(() => undefined);
    if (earlier !== undefined) {
      result.files[path] = new Uint8Array(earlier);
      result.byImage.set(candidate.image, path);
      continue;
    }
    if (usable === undefined || candidate.prompt === undefined || input.dryRun || stopped) continue;
    if (result.made >= usable.max) {
      skipped++;
      continue;
    }
    try {
      const picture = await usable.plugin.generate(
        input.ctx,
        {
          prompt: providerPrompt(candidate.prompt, palette),
          width: candidate.width,
          height: candidate.height,
        },
        usable.settings as never,
      );
      if (!isPng(picture.png) || picture.png.length > MAX_BACKDROP_BYTES) {
        throw new Error("the image model did not answer with a PNG");
      }
      result.made++;
      result.files[path] = new Uint8Array(picture.png);
      result.byImage.set(candidate.image, path);
    } catch (error) {
      stopped = true;
      input.warn(
        `A picture behind the words was not made, so no more were asked for in this run: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (skipped > 0) {
    input.warn(
      `${skipped} ${skipped === 1 ? "image was" : "images were"} drawn without a picture behind the words: outputs.images.backdrop.max_per_run allows ${usable?.max} new ${usable?.max === 1 ? "picture" : "pictures"} per run.`,
    );
  }
  return result;
}

export interface PaintPlannedInput {
  config: Config;
  /** The images this run plans; their sidecars gain `backdrop` (and `backdropPrompt`) in place. */
  visuals: PlannedVisuals;
  /** The text overrides of the bundle or roundup being replaced: a person's sidecar edits. */
  overrides: readonly Override[];
  plugins: readonly ImagePlugin[];
  /** The bundle or roundup folder: a picture already there is used again, at no cost. */
  dir: string;
  ctx: Ctx;
  dryRun: boolean;
  warn: (message: string) => void;
}

/**
 * The pictures behind the words for the images a run plans, a release's or a roundup's alike:
 * one per image by `makeBackdrops`, then each planned sidecar names its picture. A sidecar a
 * person edited is kept as it is: one that no longer names a picture asks for none, so no
 * picture is paid for that would never be drawn.
 */
export async function paintPlanned(input: PaintPlannedInput): Promise<MadeBackdrops> {
  const { visuals } = input;
  const edited = applyTextOverrides(input.dir, visuals.sidecars, input.overrides);
  const wantsPicture = (sidecarPath: string): boolean => {
    if (!edited.kept.includes(sidecarPath)) return true;
    try {
      const kept = JSON.parse(edited.files[sidecarPath] ?? "") as { backdrop?: unknown };
      return typeof kept.backdrop === "string" && kept.backdrop !== "";
    } catch {
      return false;
    }
  };
  const backdrops = await makeBackdrops({
    config: input.config,
    candidates: visuals.images
      .filter((image) => wantsPicture(image.sidecarPath))
      .map((image) => ({
        image: image.path,
        width: image.job.width,
        height: image.job.height,
        prompt: image.backdropPrompt,
      })),
    plugins: input.plugins,
    dir: input.dir,
    ctx: input.ctx,
    dryRun: input.dryRun,
    warn: input.warn,
  });
  for (const image of visuals.images) {
    const backdrop = backdrops.byImage.get(image.path);
    const text = visuals.sidecars[image.sidecarPath];
    if (backdrop === undefined || text === undefined) continue;
    const sidecar = JSON.parse(text) as Record<string, unknown>;
    visuals.sidecars[image.sidecarPath] = `${JSON.stringify(
      {
        ...sidecar,
        backdrop,
        ...(image.backdropPrompt === undefined ? {} : { backdropPrompt: image.backdropPrompt }),
      },
      null,
      2,
    )}\n`;
  }
  return backdrops;
}
