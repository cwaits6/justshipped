// SPDX-License-Identifier: Apache-2.0
// Short clips: a few still frames drawn by the template renderer (title, items, outro) and the
// release's screenshots, put together by a video plugin. Each clip has a sidecar that lists
// its frames and how long each is shown, so `render` and `ship` make it again with no model.
import { lstat, readFile } from "node:fs/promises";
import type {
  Config,
  Ctx,
  Item,
  ReleaseBundle,
  RenderJob,
  VideoMotion,
  VideoPlugin,
} from "@justshipped/sdk";
import { z } from "zod";
import { brand as coreBrand } from "../brand";
import { linkOnBundlePath, safeJoin } from "../bundle";
import type { VisualsRenderer } from "./visuals";

export type ClipShape = "vertical" | "square";
export type ClipEntry = NonNullable<ReleaseBundle["outputs"]["video"]>[number];

export const VIDEO_DIR = "video";
const FRAMES_DIR = `${VIDEO_DIR}/frames`;
/** Every clip is named for the release: `video/release-<shape>.mp4`. */
const CLIP_STEM = "release";
export const CLIP_SIZES: Readonly<Record<ClipShape, { width: number; height: number }>> = {
  vertical: { width: 1080, height: 1920 },
  square: { width: 1080, height: 1080 },
};
const FPS = 30;
const FADE_MS = 500;
/** The shortest a clip runs. */
export const MIN_CLIP_MS = 15_000;
const TITLE_MS = 3000;
const ITEM_MS = 4500;
const SCREENSHOT_MS = 4000;
const OUTRO_MS = 3000;
/** The most items one clip shows. */
const MAX_ITEMS = 5;
const MAX_FRAME_BYTES = 25 * 1024 * 1024;
/** The most bytes a kept clip may be read back as, as the plugin caps what ffmpeg writes. */
const MAX_CLIP_BYTES = 200 * 1024 * 1024;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * The only images a clip sidecar may name: its own frames and the release's screenshots. A
 * sidecar is a bundle file anyone editing the bundle or its branch can change, so a frame path
 * is matched against these shapes and nothing else is read.
 */
const FRAME_PATH = /^(?:video\/frames\/(?:vertical|square)-\d{2}|images\/screenshot-\d{1,2})\.png$/;
/** Where a clip's sidecar may be. */
const CLIP_SIDECAR = /^video\/[a-z0-9][a-z0-9-]*\.json$/;

export const clipPath = (shape: ClipShape): string => `${VIDEO_DIR}/${CLIP_STEM}-${shape}.mp4`;
export const clipSidecarPath = (shape: ClipShape): string =>
  `${VIDEO_DIR}/${CLIP_STEM}-${shape}.json`;
const framePath = (shape: ClipShape, index: number): string =>
  `${FRAMES_DIR}/${shape}-${String(index + 1).padStart(2, "0")}.png`;

/** What a clip's sidecar holds: enough to make it again with no model. */
const ClipSidecar = z.object({
  clip: z.literal(1),
  shape: z.enum(["vertical", "square"]),
  width: z.number().int(),
  height: z.number().int(),
  fps: z.number().int(),
  transition: z.enum(["crossfade", "cut"]).default("crossfade"),
  background: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  frames: z
    .array(
      z.object({
        image: z.string(),
        durationMs: z.number().int(),
        motion: z.enum(["none", "zoom"]),
      }),
    )
    .min(1),
});
export type ClipSidecar = z.infer<typeof ClipSidecar>;

/** One frame drawn by the template renderer, with its sidecar beside it. */
export interface PlannedFrame {
  path: string;
  sidecarPath: string;
  job: RenderJob;
}

export interface PlannedClips {
  frames: PlannedFrame[];
  /** Sidecar path to its JSON text: each frame's and each clip's. */
  sidecars: Record<string, string>;
  clips: ClipEntry[];
}

export interface PlanClipsInput {
  config: Config;
  /** The items shown in the notes, in their order. */
  items: readonly Item[];
  app: string;
  version: string;
  /** The screenshots this run took, each with the item it shows. */
  screenshots: readonly { path: string; itemId?: string | undefined }[];
  renderer: VisualsRenderer | undefined;
  cwd: string;
  warn: (message: string) => void;
}

/** As `rendererSettings` in visuals: the first-party renderer takes the brand. */
function rendererSettings(plugin: VisualsRenderer["plugin"], config: Config): unknown {
  const withBrand = plugin.settings.safeParse({ brand: config.brand });
  return withBrand.success ? withBrand.data : plugin.settings.parse({});
}

/** The brand's ink as `#rrggbb`: the color behind a screenshot that does not fill the clip. */
function backgroundOf(config: Config): string | undefined {
  const ink = config.brand.colors?.ink ?? coreBrand.colors.ink;
  const digits = ink.replace("#", "");
  const full = digits.length === 3 ? [...digits].map((d) => d + d).join("") : digits;
  return /^[0-9a-fA-F]{6}$/.test(full) ? `#${full.toLowerCase()}` : undefined;
}

/** A clip's length with crossfades: every frame, less the overlap of each fade. */
function lengthOf(durations: readonly number[]): number {
  const total = durations.reduce((sum, ms) => sum + ms, 0);
  return total - (durations.length > 1 ? FADE_MS * (durations.length - 1) : 0);
}

interface Slot {
  kind: "title" | "item" | "screenshot" | "outro";
  durationMs: number;
  motion: VideoMotion;
  item?: Item;
  index?: number;
  screenshot?: string;
}

/**
 * The frames of a clip in order: the title, then each item (of highest importance first, as
 * many as fit in `max_seconds`) followed by its screenshot when there is one, then the outro.
 * A clip shorter than 15 seconds has its frames held longer.
 */
function slotsFor(input: PlanClipsInput): Slot[] {
  const maxMs = input.config.outputs.video.max_seconds * 1000;
  const shots = new Map<string, string>();
  for (const shot of input.screenshots) {
    if (shot.itemId !== undefined && FRAME_PATH.test(shot.path) && !shots.has(shot.itemId)) {
      shots.set(shot.itemId, shot.path);
    }
  }
  const ranked = input.items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => b.item.importance - a.item.importance || a.index - b.index)
    .map(({ item }) => item)
    .slice(0, MAX_ITEMS);
  const slots: Slot[] = [{ kind: "title", durationMs: TITLE_MS, motion: "zoom" }];
  const outro: Slot = { kind: "outro", durationMs: OUTRO_MS, motion: "none" };
  for (const item of ranked) {
    const shot = shots.get(item.id);
    const more: Slot[] = [
      { kind: "item", durationMs: ITEM_MS, motion: "none", item },
      ...(shot === undefined
        ? []
        : [
            {
              kind: "screenshot" as const,
              durationMs: SCREENSHOT_MS,
              motion: "zoom" as const,
              screenshot: shot,
            },
          ]),
    ];
    const next = [...slots, ...more, outro].map((slot) => slot.durationMs);
    // The first item always goes in; the rest only while the clip stays within its length.
    if (slots.length > 1 && lengthOf(next) > maxMs) break;
    slots.push(...more);
  }
  slots.push(outro);
  const items = slots.filter((slot) => slot.kind === "item");
  for (const [index, slot] of items.entries()) slot.index = index;
  const length = lengthOf(slots.map((slot) => slot.durationMs));
  if (length < MIN_CLIP_MS) {
    // Held longer, evenly, to exactly the minimum: what rounding leaves goes to the title.
    const fades = FADE_MS * (slots.length - 1);
    const factor = (MIN_CLIP_MS + fades) / (length + fades);
    for (const slot of slots) slot.durationMs = Math.floor(slot.durationMs * factor);
    const short = MIN_CLIP_MS - lengthOf(slots.map((slot) => slot.durationMs));
    if (slots[0] !== undefined) slots[0].durationMs += short;
  }
  return slots;
}

/** A summary longer than this shows only its first sentence on a clip frame. */
const FRAME_SUMMARY_MAX = 200;
/**
 * A first sentence shorter than this runs on to the next sentence's end. A stop followed by a
 * lowercase word ("e.g. a busy one") is not a sentence's end.
 */
const MIN_SENTENCE = 40;

/**
 * The summary a clip frame shows: a long one is cut to its first sentence, ending on the
 * sentence's own stop and never mid-word or with an ellipsis. With no sentence end to cut at,
 * the whole summary is kept and the frame sizes it to fit.
 */
export function frameSummary(summary: string): string {
  const text = summary.trim();
  if (text.length <= FRAME_SUMMARY_MAX) return text;
  for (const end of text.matchAll(
    /[.!?]["'\u201d\u2019)]?(?=\s+[^\p{Ll}]|\s*$)|[\u3002\uff01\uff1f]/gu,
  )) {
    const stop = (end.index ?? 0) + end[0].length;
    if (stop >= MIN_SENTENCE) return stop >= text.length ? text : text.slice(0, stop);
  }
  return text;
}

/** The text the frame templates draw. Item text only ever goes into a job's fields. */
function jobFor(
  slot: Slot,
  input: PlanClipsInput,
  size: { width: number; height: number },
  count: number,
): RenderJob | undefined {
  const { app, version } = input;
  switch (slot.kind) {
    case "title": {
      const top = input.items.reduce<Item | undefined>(
        (best, item) => (best === undefined || item.importance > best.importance ? item : best),
        undefined,
      );
      return {
        template: "clip-title",
        fields: { app, version, title: top?.title ?? "" },
        ...size,
      };
    }
    case "item":
      return {
        template: "clip-item",
        fields: {
          title: slot.item?.title ?? "",
          summary: frameSummary(slot.item?.summary ?? ""),
          position: count > 1 ? `${(slot.index ?? 0) + 1} of ${count}` : "",
          app,
        },
        ...size,
      };
    case "outro": {
      let site = "";
      try {
        site = input.config.app.site === undefined ? "" : new URL(input.config.app.site).host;
      } catch {
        site = "";
      }
      return { template: "clip-outro", fields: { app, version, site }, ...size };
    }
    default:
      return undefined;
  }
}

/**
 * Plans each clip `outputs.video` asks for: its frames as render jobs at the clip's size
 * (`video/frames/<shape>-<nn>.png`, with sidecars), and its sidecar (`video/release-<shape>.json`)
 * listing the frames, the screenshots between them, and how long each is shown. Nothing is
 * drawn here. Paths are fixed names and numbers; no collected or model text forms one.
 */
export async function planClips(input: PlanClipsInput): Promise<PlannedClips> {
  const { config, renderer } = input;
  const planned: PlannedClips = { frames: [], sidecars: {}, clips: [] };
  if (!config.outputs.video.enabled || input.items.length === 0) return planned;
  if (renderer === undefined) {
    input.warn("No renderer is available, so no clips were made.");
    return planned;
  }
  const settings = rendererSettings(renderer.plugin, config);
  const slots = slotsFor(input);
  const count = slots.filter((slot) => slot.kind === "item").length;
  const background = backgroundOf(config);
  for (const shape of [...new Set(config.outputs.video.shapes)]) {
    const size = CLIP_SIZES[shape];
    const frames: ClipSidecar["frames"] = [];
    let drawn = 0;
    for (const slot of slots) {
      if (slot.kind === "screenshot" && slot.screenshot !== undefined) {
        frames.push({ image: slot.screenshot, durationMs: slot.durationMs, motion: slot.motion });
        continue;
      }
      const job = jobFor(slot, input, size, count);
      if (job === undefined) continue;
      const path = framePath(shape, drawn++);
      const sidecarPath = `${path.slice(0, -".png".length)}.json`;
      let sidecar: object = job;
      if (renderer.sidecar !== undefined) {
        try {
          sidecar = await renderer.sidecar(job, settings as never, input.cwd);
        } catch (error) {
          input.warn(`A frame of the ${shape} clip was not made: ${messageOf(error)}`);
          continue;
        }
      }
      planned.frames.push({ path, sidecarPath, job });
      planned.sidecars[sidecarPath] = `${JSON.stringify(sidecar, null, 2)}\n`;
      frames.push({ image: path, durationMs: slot.durationMs, motion: slot.motion });
    }
    const clip: ClipSidecar = {
      clip: 1,
      shape,
      ...size,
      fps: FPS,
      transition: "crossfade",
      ...(background === undefined ? {} : { background }),
      frames,
    };
    const sidecar = clipSidecarPath(shape);
    planned.sidecars[sidecar] = `${JSON.stringify(clip, null, 2)}\n`;
    planned.clips.push({ path: clipPath(shape), sidecar, shape });
  }
  return planned;
}

/** The video plugin `outputs.video.plugin` names with its checked settings, or why there is none. */
export function selectVideoPlugin(
  config: Config,
  plugins: readonly VideoPlugin[],
): { plugin: VideoPlugin; settings: unknown } | { problem: string } {
  const entry = config.outputs.video;
  const plugin = plugins.find((candidate) => candidate.id === entry.plugin);
  if (plugin === undefined) {
    return {
      problem: `outputs.video.plugin names the video plugin ${JSON.stringify(entry.plugin)}, which is not available, so no clips were made.`,
    };
  }
  const parsed = plugin.settings.safeParse(entry.settings);
  if (!parsed.success) {
    const where = parsed.error.issues
      .map((issue) => `outputs.video.settings.${issue.path.join(".") || "(settings)"}`)
      .join(", ");
    return { problem: `${where} is not valid, so no clips were made.` };
  }
  return { plugin, settings: parsed.data };
}

/** Draws each planned frame from its sidecar text; a frame that fails is left out with a warning. */
export async function drawFrames(input: {
  frames: readonly PlannedFrame[];
  /** The sidecar texts as they will be written: a person's edit of one is what gets drawn. */
  sidecars: Readonly<Record<string, string>>;
  renderer: VisualsRenderer;
  config: Config;
  ctx: Ctx;
  warn: (message: string) => void;
}): Promise<Record<string, Uint8Array<ArrayBuffer>>> {
  const settings = rendererSettings(input.renderer.plugin, input.config);
  const files: Record<string, Uint8Array<ArrayBuffer>> = {};
  for (const frame of input.frames) {
    try {
      const job = frameJobOf(input.sidecars[frame.sidecarPath]) ?? frame.job;
      const rendered = await input.renderer.plugin.render(input.ctx, job, settings as never);
      const bytes = rendered.files[0]?.bytes;
      if (bytes === undefined) throw new Error("the renderer returned no image");
      files[frame.path] = new Uint8Array(bytes);
    } catch (error) {
      input.warn(`The frame ${frame.path} was not made: ${messageOf(error)}`);
    }
  }
  return files;
}

/** The job in a frame's sidecar: only the clip templates, at a clip's size. */
function frameJobOf(text: string | undefined): RenderJob | undefined {
  if (text === undefined) return undefined;
  const parsed = z
    .looseObject({
      template: z.enum(["clip-title", "clip-item", "clip-outro"]),
      fields: z.record(z.string(), z.string()),
      width: z.number(),
      height: z.number(),
    })
    .safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error("its sidecar is not a clip frame");
  const { template, fields, width, height } = parsed.data;
  return { template, fields, width, height };
}

/** A clip sidecar's text read as one, or `undefined` when it is not one. */
export function parseClipSidecar(text: string): ClipSidecar | undefined {
  try {
    const parsed = ClipSidecar.safeParse(JSON.parse(text));
    if (!parsed.success) return undefined;
    const size = CLIP_SIZES[parsed.data.shape];
    // A sidecar is a bundle file anyone can edit: its size and rate are the shape's own.
    if (parsed.data.width !== size.width || parsed.data.height !== size.height) return undefined;
    if (parsed.data.fps !== FPS) return undefined;
    return parsed.data;
  } catch {
    return undefined;
  }
}

export interface MakeClipsInput {
  config: Config;
  /** The clips to make: each one's MP4 path and sidecar path. */
  clips: readonly ClipEntry[];
  /** The sidecar texts this run has, by bundle path; any other is read from the bundle. */
  sidecars?: Readonly<Record<string, string>> | undefined;
  /** Frames this run drew and has not written yet, by bundle path. */
  pending?: Readonly<Record<string, Uint8Array>> | undefined;
  plugins: readonly VideoPlugin[];
  /** The bundle folder: frames and screenshots not pending are read from it. */
  dir: string;
  ctx: Ctx;
  warn: (message: string) => void;
}

/**
 * Makes each clip from its sidecar with the video plugin. Nothing here fails a run: a plugin
 * that is unavailable or misconfigured, or a first clip that fails (ffmpeg missing, say), is
 * one warning and no clip; a frame that is missing is left out of its clip with a warning.
 * Frames are read only from the paths `FRAME_PATH` allows, inside the bundle, through no link.
 */
export async function makeClips(
  input: MakeClipsInput,
): Promise<Record<string, Uint8Array<ArrayBuffer>>> {
  const made: Record<string, Uint8Array<ArrayBuffer>> = {};
  if (!input.config.outputs.video.enabled || input.clips.length === 0) return made;
  const selected = selectVideoPlugin(input.config, input.plugins);
  if ("problem" in selected) {
    input.warn(selected.problem);
    return made;
  }
  for (const clip of input.clips) {
    if (!CLIP_SIDECAR.test(clip.sidecar) || clip.path !== clipPath(clip.shape)) {
      input.warn(`The clip ${clip.path} is not where clips go, so it was not made.`);
      continue;
    }
    const given = input.sidecars?.[clip.sidecar];
    const read = given === undefined ? await readBundleFile(input.dir, clip.sidecar) : undefined;
    const text = given ?? (read === undefined ? undefined : new TextDecoder().decode(read));
    const sidecar = text === undefined ? undefined : parseClipSidecar(text);
    if (sidecar === undefined || sidecar.shape !== clip.shape) {
      input.warn(
        `The sidecar ${clip.sidecar} cannot be read as a clip, so ${clip.path} was not made.`,
      );
      continue;
    }
    const frames: { png: Uint8Array; durationMs: number; motion: VideoMotion }[] = [];
    for (const frame of sidecar.frames) {
      const png = FRAME_PATH.test(frame.image)
        ? (input.pending?.[frame.image] ?? (await readBundleFile(input.dir, frame.image)))
        : undefined;
      if (png === undefined || !isPng(png)) {
        input.warn(
          `The frame ${frame.image} is not in the bundle, so ${clip.path} goes without it.`,
        );
        continue;
      }
      frames.push({ png, durationMs: frame.durationMs, motion: frame.motion });
    }
    if (frames.length === 0) {
      input.warn(`The clip ${clip.path} has no frames, so it was not made.`);
      continue;
    }
    try {
      const result = await selected.plugin.compose(
        input.ctx,
        {
          frames,
          width: sidecar.width,
          height: sidecar.height,
          fps: sidecar.fps,
          transition: sidecar.transition,
          ...(sidecar.background === undefined ? {} : { background: sidecar.background }),
        },
        selected.settings as never,
      );
      made[clip.path] = new Uint8Array(result.mp4);
    } catch (error) {
      // The first failure is almost always the tool itself (not installed): say it once.
      input.warn(`No clip was made: ${messageOf(error)}`);
      break;
    }
  }
  return made;
}

function isPng(bytes: Uint8Array): boolean {
  return PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

/** A bundle file's bytes, or `undefined` when it is missing, too large or reached through a link. */
async function readBundleFile(
  dir: string,
  rel: string,
  maxBytes = MAX_FRAME_BYTES,
): Promise<Uint8Array | undefined> {
  try {
    if (await linkOnBundlePath(dir, rel)) return undefined;
    const at = safeJoin(dir, rel);
    const stat = await lstat(at);
    if (!stat.isFile() || stat.size > maxBytes) return undefined;
    return new Uint8Array(await readFile(at));
  } catch {
    return undefined;
  }
}

/**
 * The MP4s of `clips` that the bundle being replaced generated (they are in its `fileHashes`),
 * that are still in the folder, and whose inputs this run leaves as they were, by path: written
 * again as they are by a run that does not make clips, so they are not deleted as stale. The
 * inputs are the clip's sidecar, the sidecar of each frame it names and each screenshot it
 * names, compared byte for byte between what this run writes (`current`) and the folder. A
 * clip whose inputs changed is left out, so it is deleted as stale and made again later.
 */
export async function keptClips(
  dir: string,
  clips: readonly ClipEntry[],
  hashes: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string | Uint8Array>>,
): Promise<Record<string, Uint8Array<ArrayBuffer>>> {
  const kept: Record<string, Uint8Array<ArrayBuffer>> = {};
  for (const clip of clips) {
    if (clip.path !== clipPath(clip.shape) || !Object.hasOwn(hashes, clip.path)) continue;
    const text = current[clip.sidecar];
    if (typeof text !== "string" || !(await sameAsOnDisk(dir, clip.sidecar, text))) continue;
    const sidecar = parseClipSidecar(text);
    if (sidecar === undefined) continue;
    let unchanged = true;
    for (const frame of sidecar.frames) {
      const input = frame.image.startsWith(`${FRAMES_DIR}/`)
        ? `${frame.image.slice(0, -".png".length)}.json`
        : frame.image;
      const now = current[input];
      if (now === undefined || !(await sameAsOnDisk(dir, input, now))) {
        unchanged = false;
        break;
      }
    }
    if (!unchanged) continue;
    const bytes = await readBundleFile(dir, clip.path, MAX_CLIP_BYTES);
    if (bytes !== undefined) kept[clip.path] = new Uint8Array(bytes);
  }
  return kept;
}

/** Whether the bundle file at `rel` holds exactly `content`. */
async function sameAsOnDisk(
  dir: string,
  rel: string,
  content: string | Uint8Array,
): Promise<boolean> {
  const disk = await readBundleFile(dir, rel);
  if (disk === undefined) return false;
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  return disk.length === bytes.length && disk.every((byte, index) => byte === bytes[index]);
}

/** The clips a bundle lists, each checked against where clips go. */
export function listedClips(bundle: ReleaseBundle): ClipEntry[] {
  return (bundle.outputs.video ?? []).filter(
    (clip) => CLIP_SIDECAR.test(clip.sidecar) && clip.path === clipPath(clip.shape),
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
