// SPDX-License-Identifier: Apache-2.0
// The ffmpeg command line for a clip. Every argument is a fixed string or a number this module
// checked: no collected or model text, no path from outside the plugin's own temp folder, and
// a filter graph built only from fixed pieces and those numbers.
import type { VideoMotion, VideoRequest } from "@justshipped/sdk";

/** The longest a crossfade runs. A shorter frame fades for half its length. */
export const CROSSFADE_MS = 500;
/** How far a slow zoom goes by the end of its frame: 6%. */
const ZOOM_TO = 0.06;
export const MAX_FRAMES = 40;
export const MAX_SIDE = 4096;
const MIN_FRAME_MS = 200;
const MAX_FRAME_MS = 60_000;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const HEX = /^#[0-9a-f]{6}$/i;
const MOTIONS: readonly VideoMotion[] = ["none", "zoom"];

/** The file names in the plugin's temp folder: fixed, numbered, never from the request. */
export const frameName = (index: number): string =>
  `frame-${String(index + 1).padStart(3, "0")}.png`;
export const OUTPUT_NAME = "clip.mp4";

export function isPng(bytes: Uint8Array): boolean {
  return PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

/** Refuses a request ffmpeg should never be asked to make. */
export function checkRequest(req: VideoRequest): void {
  const { width, height, fps, frames } = req;
  for (const side of [width, height]) {
    if (!Number.isInteger(side) || side < 16 || side > MAX_SIDE || side % 2 !== 0) {
      throw new Error(
        `A clip's size must be even whole pixels from 16 to ${MAX_SIDE}, got ${width}x${height}`,
      );
    }
  }
  if (!Number.isInteger(fps) || fps < 1 || fps > 60) {
    throw new Error(`A clip's frame rate must be a whole number from 1 to 60, got ${fps}`);
  }
  if (frames.length === 0 || frames.length > MAX_FRAMES) {
    throw new Error(`A clip needs from 1 to ${MAX_FRAMES} frames, got ${frames.length}`);
  }
  for (const [index, frame] of frames.entries()) {
    if (
      !Number.isInteger(frame.durationMs) ||
      frame.durationMs < MIN_FRAME_MS ||
      frame.durationMs > MAX_FRAME_MS
    ) {
      throw new Error(
        `Frame ${index + 1} must last a whole number of milliseconds from ${MIN_FRAME_MS} to ${MAX_FRAME_MS}`,
      );
    }
    if (!MOTIONS.includes(frame.motion)) {
      throw new Error(`Frame ${index + 1} has an unknown motion`);
    }
    if (!isPng(frame.png)) throw new Error(`Frame ${index + 1} is not a PNG`);
  }
  if (req.transition !== undefined && req.transition !== "crossfade" && req.transition !== "cut") {
    throw new Error("A clip's transition must be crossfade or cut");
  }
  if (req.background !== undefined && !HEX.test(req.background)) {
    throw new Error("A clip's background must be a #rrggbb color");
  }
}

/** Seconds with at most three decimals, as ffmpeg reads them. */
const seconds = (ms: number): string => String(Math.round(ms) / 1000);

/** The length of each crossfade, in milliseconds: 0 for cuts or a single frame. */
export function fadeMs(req: VideoRequest): number {
  if ((req.transition ?? "crossfade") !== "crossfade" || req.frames.length < 2) return 0;
  const shortest = Math.min(...req.frames.map((frame) => frame.durationMs));
  return Math.min(CROSSFADE_MS, Math.floor(shortest / 2));
}

/** How long the clip runs: every frame, less the overlap of each crossfade. */
export function clipMs(req: VideoRequest): number {
  const total = req.frames.reduce((sum, frame) => sum + frame.durationMs, 0);
  return total - fadeMs(req) * (req.frames.length - 1);
}

/** The filter that fits one input inside the clip, moves it, and labels it `[v<index>]`. */
function frameFilter(req: VideoRequest, index: number): string {
  const { width: w, height: h, fps } = req;
  const frame = req.frames[index];
  if (frame === undefined) throw new Error("no such frame");
  const color = `0x${(req.background ?? "#000000").slice(1).toLowerCase()}`;
  const parts = [
    `scale=${w}:${h}:force_original_aspect_ratio=decrease`,
    `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=${color}`,
    "setsar=1",
  ];
  if (frame.motion === "zoom") {
    // Zooms in evenly over the frame's length: each frame shows a rectangle of the picture that
    // shrinks toward its centre, stretched to the whole clip. `perspective` samples between
    // pixels, so the picture moves by fractions of a pixel. (`zoompan` crops on whole pixels,
    // which makes a slow zoom shake back and forth.)
    const count = Math.max(1, Math.round((frame.durationMs / 1000) * fps));
    const zoom = `(1+${ZOOM_TO}*in/${count})`;
    const near = (side: string) => `${side}*(1-1/${zoom})/2`;
    const far = (side: string) => `${side}*(1+1/${zoom})/2`;
    parts.push(
      [
        `perspective=x0='${near("W")}':y0='${near("H")}'`,
        `x1='${far("W")}':y1='${near("H")}'`,
        `x2='${near("W")}':y2='${far("H")}'`,
        `x3='${far("W")}':y3='${far("H")}'`,
        "interpolation=cubic:eval=frame",
      ].join(":"),
    );
  }
  parts.push(`fps=${fps}`, "format=yuv420p");
  return `[${index}:v]${parts.join(",")}[v${index}]`;
}

/**
 * The argv for ffmpeg, run in the plugin's temp folder that holds `frame-NNN.png` for each
 * frame. It writes `clip.mp4` there: H.264, yuv420p, no audio, `faststart` for the web.
 */
export function ffmpegArgs(req: VideoRequest): string[] {
  checkRequest(req);
  const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y"];
  for (const [index, frame] of req.frames.entries()) {
    args.push(
      "-loop",
      "1",
      "-framerate",
      String(req.fps),
      "-t",
      seconds(frame.durationMs),
      "-i",
      frameName(index),
    );
  }
  const graph = req.frames.map((_, index) => frameFilter(req, index));
  const count = req.frames.length;
  const fade = fadeMs(req);
  let out = "v0";
  if (count > 1 && fade > 0) {
    let offset = 0;
    for (let index = 1; index < count; index++) {
      offset += (req.frames[index - 1]?.durationMs ?? 0) - fade;
      const next = `x${index}`;
      graph.push(
        `[${out}][v${index}]xfade=transition=fade:duration=${seconds(fade)}:offset=${seconds(offset)}[${next}]`,
      );
      out = next;
    }
  } else if (count > 1) {
    const inputs = req.frames.map((_, index) => `[v${index}]`).join("");
    graph.push(`${inputs}concat=n=${count}:v=1:a=0[out]`);
    out = "out";
  }
  args.push(
    "-filter_complex",
    graph.join(";"),
    "-map",
    `[${out}]`,
    "-an",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "23",
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(req.fps),
    "-movflags",
    "+faststart",
    OUTPUT_NAME,
  );
  return args;
}
