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
  VideoFrame,
  VideoMotion,
  VideoPlugin,
  VideoStill,
} from "@justshipped/sdk";
import { z } from "zod";
import { brand as coreBrand } from "../brand";
import { linkOnBundlePath, safeJoin } from "../bundle";
import { cardAltText, frameAltText } from "../outputs/alt-text";
import type { VisualsRenderer } from "./visuals";
import {
  isVoiceAudio,
  MAX_VOICE_BYTES,
  MAX_VOICE_MS,
  MIN_VOICE_MS,
  readVoiceFile,
  type VoiceOver,
  voiceFormatOf,
} from "./voice-over";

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
/** Every WebM (Matroska) file starts with the EBML header's id. */
const EBML_SIGNATURE = [0x1a, 0x45, 0xdf, 0xa3];
export const DEMOS_DIR = `${VIDEO_DIR}/demos`;
/** Where a recorded demo may be: `video/demos/<slug>.webm`, the slug made from an item id. */
export const DEMO_PATH = /^video\/demos\/[a-z0-9][a-z0-9-]{0,63}\.webm$/;
/** The most bytes a recorded demo may be read as. */
export const MAX_DEMO_BYTES = 50 * 1024 * 1024;
/** The longest a recorded demo is shown, as the video plugin allows. */
const MAX_RECORDING_MS = 20_000;
/**
 * A recording is shown for at least a second: the video plugin fades a frame shorter than twice
 * the crossfade for less, which the clip's planned length does not count.
 */
const MIN_RECORDING_MS = 2 * FADE_MS;

export function isWebm(bytes: Uint8Array): boolean {
  return EBML_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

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
        /** The frame's picture; for a recorded demo, the caption laid over it. */
        image: z.string(),
        durationMs: z.number().int(),
        motion: z.enum(["none", "zoom"]),
        /** A recorded demo (`video/demos/<slug>.webm`) shown in this frame's place. */
        video: z.string().optional(),
        /** Where the demo's last step touched, as 0 to 1 of the picture: the zoom goes toward it. */
        focus: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional(),
        /** A voice-over (`video/voice/<slug>.mp3|wav`) read from this frame's start. */
        voice: z.string().optional(),
        /** The most of the voice-over played: the item's part of the clip. */
        voiceMs: z.number().int().optional(),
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
  /** The demos this run recorded, each with the item it shows. */
  demos?: readonly DemoFrameInput[] | undefined;
  /** Each item's voice-over, laid under its part of the clip. */
  voiceOver?: readonly VoiceOver[] | undefined;
  renderer: VisualsRenderer | undefined;
  cwd: string;
  warn: (message: string) => void;
}

export interface DemoFrameInput {
  path: string;
  itemId: string;
  durationMs: number;
  focus?: { x: number; y: number } | undefined;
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
  kind: "title" | "item" | "screenshot" | "demo" | "outro";
  durationMs: number;
  motion: VideoMotion;
  item?: Item;
  index?: number;
  screenshot?: string;
  demo?: DemoFrameInput;
  /** On an item's slot: its voice-over and how much of the clip it may run over. */
  voice?: { path: string; maxMs: number };
}

/** What a voice-over is given past its own end, so it is not cut by the next item's fade. */
const VOICE_TAIL_MS = 250;
/** The longest one frame is held, as the video plugin allows. */
const MAX_FRAME_MS = 60_000;

/**
 * The frames of a clip in order: the title, then each item (of highest importance first, as
 * many as fit in `max_seconds`) followed by its screenshot and its recorded demo when it has
 * them, then the outro.
 * A clip shorter than 15 seconds has its frames held longer.
 */
function slotsFor(input: PlanClipsInput): Slot[] {
  const maxMs = input.config.outputs.video.max_seconds * 1000;
  const voices = new Map<string, VoiceOver>();
  for (const voice of input.voiceOver ?? []) {
    if (voiceFormatOf(voice.path) !== undefined && !voices.has(voice.itemId)) {
      voices.set(voice.itemId, voice);
    }
  }
  const lengthen = input.config.outputs.video.voice_over?.fit === "lengthen";
  const shots = new Map<string, string>();
  for (const shot of input.screenshots) {
    if (shot.itemId !== undefined && FRAME_PATH.test(shot.path) && !shots.has(shot.itemId)) {
      shots.set(shot.itemId, shot.path);
    }
  }
  const demos = new Map<string, DemoFrameInput>();
  for (const demo of input.demos ?? []) {
    if (DEMO_PATH.test(demo.path) && !demos.has(demo.itemId)) demos.set(demo.itemId, demo);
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
      ...demoSlot(demos.get(item.id), item),
    ];
    const voice = voices.get(item.id);
    if (lengthen && voice !== undefined && more[0] !== undefined) {
      // The item's frame is held until its part of the clip covers the voice-over.
      const others = more.slice(1).reduce((sum, slot) => sum + slot.durationMs, 0);
      const needed = voice.durationMs + VOICE_TAIL_MS + FADE_MS * more.length - others;
      more[0].durationMs = Math.min(MAX_FRAME_MS, Math.max(ITEM_MS, Math.ceil(needed)));
      // The first item always goes in, so it is held only as long as the clip allows.
      const over = lengthOf([...slots, ...more, outro].map((slot) => slot.durationMs)) - maxMs;
      if (slots.length === 1 && over > 0) {
        more[0].durationMs = Math.max(ITEM_MS, more[0].durationMs - over);
      }
    }
    const next = [...slots, ...more, outro].map((slot) => slot.durationMs);
    // The first item always goes in; the rest only while the clip stays within its length.
    if (slots.length > 1 && lengthOf(next) > maxMs) break;
    const demo = more.find((slot) => slot.kind === "demo");
    if (demo !== undefined && lengthOf(next) > maxMs) {
      // The first item's recording is cut to what is left of the clip, or left out.
      const room = demo.durationMs - (lengthOf(next) - maxMs);
      if (room >= MIN_RECORDING_MS) demo.durationMs = room;
      else more.splice(more.indexOf(demo), 1);
    }
    slots.push(...more);
  }
  slots.push(outro);
  const items = slots.filter((slot) => slot.kind === "item");
  for (const [index, slot] of items.entries()) slot.index = index;
  const held = holdToMinimum(slots, (slot) => slot.kind === "demo");
  for (const [itemId, segmentMs] of segmentsOf(held)) {
    const voice = voices.get(itemId);
    const slot = held.find(
      (candidate) => candidate.kind === "item" && candidate.item?.id === itemId,
    );
    if (voice === undefined || slot === undefined || segmentMs < MIN_VOICE_MS) continue;
    slot.voice = { path: voice.path, maxMs: Math.min(MAX_VOICE_MS, segmentMs) };
  }
  return held;
}

/**
 * Each item's part of a clip, in milliseconds: from its frame's start to the start of the
 * frame after its screenshot and demo, crossfades counted.
 */
function segmentsOf(slots: readonly Slot[]): Map<string, number> {
  const segments = new Map<string, number>();
  let start = 0;
  let current: { id: string; start: number } | undefined;
  for (const [index, slot] of slots.entries()) {
    if (index > 0) start += (slots[index - 1]?.durationMs ?? 0) - FADE_MS;
    if (slot.kind === "item" || slot.kind === "outro" || slot.kind === "title") {
      if (current !== undefined) segments.set(current.id, start - current.start);
      current =
        slot.kind === "item" && slot.item !== undefined ? { id: slot.item.id, start } : undefined;
    }
  }
  return segments;
}

/**
 * The items a clip would show, each with its part of the clip in milliseconds, before any
 * voice-over: how much text fits it. Empty when no clip is made.
 */
export function clipSegments(
  input: Omit<PlanClipsInput, "renderer" | "cwd" | "warn" | "voiceOver">,
): Map<string, number> {
  if (!input.config.outputs.video.enabled || input.items.length === 0) return new Map();
  return segmentsOf(slotsFor({ ...input, renderer: undefined, cwd: "", warn: () => {} }));
}

/**
 * Holds a clip shorter than 15 seconds longer, evenly, to exactly the minimum: what rounding
 * leaves goes to the first frame. A recording (`isRecording`) is held on its last picture, and
 * never past what the video plugin shows. A clip already long enough is left as it is. Changes
 * the frames' `durationMs` in place and returns them.
 *
 * Shared by planning a clip and by taking a frame out of a planned one, so both time a short
 * clip the same way.
 */
export function holdToMinimum<T extends { durationMs: number }>(
  frames: T[],
  isRecording: (frame: T) => boolean,
): T[] {
  const length = lengthOf(frames.map((frame) => frame.durationMs));
  if (frames.length === 0 || length >= MIN_CLIP_MS) return frames;
  const fades = FADE_MS * (frames.length - 1);
  const factor = (MIN_CLIP_MS + fades) / (length + fades);
  for (const frame of frames) {
    frame.durationMs = Math.floor(frame.durationMs * factor);
    if (isRecording(frame)) frame.durationMs = Math.min(frame.durationMs, MAX_RECORDING_MS);
  }
  const short = MIN_CLIP_MS - lengthOf(frames.map((frame) => frame.durationMs));
  if (frames[0] !== undefined) frames[0].durationMs += short;
  return frames;
}

/** A recorded demo's slot, shown for its length within what the video plugin allows. */
function demoSlot(demo: DemoFrameInput | undefined, item: Item): Slot[] {
  if (demo === undefined || !Number.isFinite(demo.durationMs)) return [];
  const durationMs = Math.round(
    Math.min(MAX_RECORDING_MS, Math.max(MIN_RECORDING_MS, demo.durationMs)),
  );
  return [{ kind: "demo", durationMs, motion: "zoom", item, demo }];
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
    case "demo":
      // The caption over the recording: the item's title, drawn as a picture.
      return { template: "clip-caption", fields: { title: slot.item?.title ?? "" }, ...size };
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
 * listing the frames, the screenshots and recorded demos between them, and how long each is
 * shown. Nothing is drawn here. Paths are fixed names and numbers; no collected or model text forms one.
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
      // A card frame says what it says; a demo's caption frame says what it shows and where.
      const alt = !config.outputs.images.alt_text
        ? ""
        : slot.kind === "demo"
          ? frameAltText({
              app: input.app,
              title: slot.item?.title ?? "",
              route: slot.item?.screenshot?.route,
            })
          : cardAltText(job.fields);
      sidecar = { ...sidecar, alt };
      planned.frames.push({ path, sidecarPath, job });
      planned.sidecars[sidecarPath] = `${JSON.stringify(sidecar, null, 2)}\n`;
      frames.push({
        image: path,
        durationMs: slot.durationMs,
        motion: slot.motion,
        ...(slot.demo === undefined
          ? {}
          : {
              video: slot.demo.path,
              ...(slot.demo.focus === undefined ? {} : { focus: slot.demo.focus }),
            }),
        ...(slot.voice === undefined ? {} : { voice: slot.voice.path, voiceMs: slot.voice.maxMs }),
      });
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
      template: z.enum(["clip-title", "clip-item", "clip-outro", "clip-caption"]),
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
  /** Frames and recordings this run made and has not written yet, by bundle path. */
  pending?: Readonly<Record<string, Uint8Array>> | undefined;
  /**
   * Recordings already reported missing: their frames are left out of the clips with no
   * further warning.
   */
  lostDemos?: ReadonlySet<string> | undefined;
  plugins: readonly VideoPlugin[];
  /** The bundle folder: frames and screenshots not pending are read from it. */
  dir: string;
  ctx: Ctx;
  warn: (message: string) => void;
}

/**
 * Makes each clip from its sidecar with the video plugin. Nothing here fails a run: a plugin
 * that is unavailable or misconfigured, or a first clip that fails (ffmpeg missing, say), is
 * one warning and no clip; a frame that is missing is left out of its clip with a warning, a
 * recorded demo or voice-over that is missing with one warning for all the clips. Frames are
 * read only from the paths `FRAME_PATH`, `DEMO_PATH` and `VOICE_PATH` allow, inside the bundle,
 * through no link; a voice-over must be audio of the container its name says.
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
  const missingDemos = new Set(input.lostDemos ?? []);
  const missingVoices = new Set<string>();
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
    const frames: VideoFrame[] = [];
    // The last voice-over laid and where its part of the planned clip ends. A frame left out
    // inside that part brings the next item forward, so the voice-over is cut by as much.
    let open: { frame: VideoStill; end: number } | undefined;
    let start = 0;
    const leaveOut = (durationMs: number) => {
      const voice = open?.frame.voice;
      if (open === undefined || voice === undefined || start >= open.end) return;
      const maxMs = voice.maxMs - (durationMs - FADE_MS);
      if (maxMs >= MIN_VOICE_MS) open.frame.voice = { ...voice, maxMs };
      else delete open.frame.voice;
    };
    for (const [index, frame] of sidecar.frames.entries()) {
      if (index > 0) start += (sidecar.frames[index - 1]?.durationMs ?? 0) - FADE_MS;
      if (frame.video !== undefined) {
        if (missingDemos.has(frame.video)) {
          leaveOut(frame.durationMs);
          continue;
        }
        const webm = DEMO_PATH.test(frame.video)
          ? (input.pending?.[frame.video] ??
            (await readBundleFile(input.dir, frame.video, MAX_DEMO_BYTES)))
          : undefined;
        if (webm === undefined || !isWebm(webm)) {
          missingDemos.add(frame.video);
          input.warn(
            `The recorded demo ${frame.video} is not in the bundle, so the clips go without it.`,
          );
          leaveOut(frame.durationMs);
          continue;
        }
        const caption = FRAME_PATH.test(frame.image)
          ? (input.pending?.[frame.image] ?? (await readBundleFile(input.dir, frame.image)))
          : undefined;
        frames.push({
          kind: "recording",
          webm,
          durationMs: Math.min(MAX_RECORDING_MS, Math.max(MIN_RECORDING_MS, frame.durationMs)),
          ...(frame.focus === undefined ? {} : { focus: frame.focus }),
          ...(caption !== undefined && isPng(caption) ? { caption } : {}),
        });
        continue;
      }
      const png = FRAME_PATH.test(frame.image)
        ? (input.pending?.[frame.image] ?? (await readBundleFile(input.dir, frame.image)))
        : undefined;
      if (png === undefined || !isPng(png)) {
        input.warn(
          `The frame ${frame.image} is not in the bundle, so ${clip.path} goes without it.`,
        );
        leaveOut(frame.durationMs);
        continue;
      }
      const voice =
        frame.voice === undefined || missingVoices.has(frame.voice)
          ? undefined
          : await voiceOf(input, frame.voice, frame.voiceMs ?? frame.durationMs);
      if (frame.voice !== undefined && voice === undefined && !missingVoices.has(frame.voice)) {
        missingVoices.add(frame.voice);
        input.warn(
          `The voice-over ${frame.voice} is not in the bundle, so the clips go without it.`,
        );
      }
      const still: VideoStill = {
        png,
        durationMs: frame.durationMs,
        motion: frame.motion,
        ...(voice === undefined ? {} : { voice }),
      };
      frames.push(still);
      if (frame.voice !== undefined) {
        open = voice === undefined ? undefined : { frame: still, end: start + voice.maxMs };
      }
    }
    if (frames.length === 0) {
      input.warn(`The clip ${clip.path} has no frames, so it was not made.`);
      continue;
    }
    const compose = (withFrames: VideoFrame[]) =>
      selected.plugin.compose(
        input.ctx,
        {
          frames: withFrames,
          width: sidecar.width,
          height: sidecar.height,
          fps: sidecar.fps,
          transition: sidecar.transition,
          ...(sidecar.background === undefined ? {} : { background: sidecar.background }),
        },
        selected.settings as never,
      );
    const voiced = frames.some((frame) => frame.kind !== "recording" && frame.voice !== undefined);
    try {
      made[clip.path] = new Uint8Array((await compose(frames)).mp4);
    } catch (error) {
      // A voice-over the tool cannot read (or an older tool that cannot mix it) costs that clip
      // its audio only: it is made again without, and the other clips are still tried.
      if (voiced) {
        const silent = frames.map((frame) => {
          if (frame.kind === "recording" || frame.voice === undefined) return frame;
          const { voice: _voice, ...rest } = frame;
          return rest;
        });
        try {
          made[clip.path] = new Uint8Array((await compose(silent)).mp4);
          input.warn(
            `The clip ${clip.path} was made without its voice-over, which the video plugin could not mix: ${messageOf(error)}`,
          );
          continue;
        } catch {
          // The tool itself failed: said once below.
        }
      }
      // The first failure is almost always the tool itself (not installed): say it once.
      input.warn(`No clip was made: ${messageOf(error)}`);
      break;
    }
  }
  return made;
}

/** A frame's voice-over from this run's files or the bundle, checked, or `undefined`. */
async function voiceOf(
  input: MakeClipsInput,
  path: string,
  maxMs: number,
): Promise<{ audio: Uint8Array; format: "mp3" | "wav"; maxMs: number } | undefined> {
  const format = voiceFormatOf(path);
  if (format === undefined) return undefined;
  const pending = input.pending?.[path];
  const audio =
    pending !== undefined && pending.length <= MAX_VOICE_BYTES
      ? pending
      : pending === undefined
        ? await readVoiceFile(input.dir, path)
        : undefined;
  if (audio === undefined || !isVoiceAudio(audio, format)) return undefined;
  const ms = Number.isFinite(maxMs) ? Math.round(maxMs) : MIN_VOICE_MS;
  return { audio, format, maxMs: Math.min(MAX_VOICE_MS, Math.max(MIN_VOICE_MS, ms)) };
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
 * inputs are the clip's sidecar, the sidecar of each frame it names and each screenshot,
 * recorded demo and voice-over it names, compared byte for byte between what this run writes (`current`) and the folder. A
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
      const inputs = [
        input,
        ...(frame.video === undefined ? [] : [frame.video]),
        ...(frame.voice === undefined ? [] : [frame.voice]),
      ];
      for (const path of inputs) {
        const now = current[path];
        if (now === undefined || !(await sameAsOnDisk(dir, path, now, MAX_DEMO_BYTES))) {
          unchanged = false;
          break;
        }
      }
      if (!unchanged) break;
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
  maxBytes = MAX_FRAME_BYTES,
): Promise<boolean> {
  const disk = await readBundleFile(dir, rel, maxBytes);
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
