// SPDX-License-Identifier: Apache-2.0
// The ffmpeg command line for a clip. Every argument is a fixed string or a number this module
// checked: no collected or model text, no path from outside the plugin's own temp folder, and
// a filter graph built only from fixed pieces and those numbers.
import type { VideoFrame, VideoMotion, VideoRecording, VideoRequest } from "@justshipped/sdk";

/** The longest a crossfade runs. A shorter frame fades for half its length. */
export const CROSSFADE_MS = 500;
/** How far a slow zoom goes by the end of its frame: 6%. */
const ZOOM_TO = 0.06;
export const MAX_FRAMES = 40;
export const MAX_SIDE = 4096;
/** How far a recorded demo zooms toward its focus by the end: 12%. */
const DEMO_ZOOM_TO = 0.12;
const MIN_FRAME_MS = 200;
const MAX_FRAME_MS = 60_000;
/** A recorded demo is shown from half a second to twenty. */
const MIN_RECORDING_MS = 500;
const MAX_RECORDING_MS = 20_000;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** Every WebM (Matroska) file starts with the EBML header's id. */
const EBML_SIGNATURE = [0x1a, 0x45, 0xdf, 0xa3];
const HEX = /^#[0-9a-f]{6}$/i;
const MOTIONS: readonly VideoMotion[] = ["none", "zoom"];

/** The file names in the plugin's temp folder: fixed, numbered, never from the request. */
export const frameName = (index: number): string =>
  `frame-${String(index + 1).padStart(3, "0")}.png`;
export const demoName = (index: number): string =>
  `demo-${String(index + 1).padStart(3, "0")}.webm`;
export const captionName = (index: number): string =>
  `caption-${String(index + 1).padStart(3, "0")}.png`;
export const OUTPUT_NAME = "clip.mp4";

export function isPng(bytes: Uint8Array): boolean {
  return PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

export function isWebm(bytes: Uint8Array): boolean {
  return EBML_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

const isRecording = (frame: VideoFrame): frame is VideoRecording => frame.kind === "recording";

/**
 * The files ffmpeg reads, in input order: a still frame is one PNG, a recording its WebM and
 * then its caption when it has one. Names are fixed and numbered by the frame's place.
 */
export function inputsOf(req: VideoRequest): { name: string; bytes: Uint8Array }[] {
  return req.frames.flatMap((frame, index) => {
    if (!isRecording(frame)) return [{ name: frameName(index), bytes: frame.png }];
    return [
      { name: demoName(index), bytes: frame.webm },
      ...(frame.caption === undefined ? [] : [{ name: captionName(index), bytes: frame.caption }]),
    ];
  });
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
    if (isRecording(frame)) {
      checkRecording(frame, index);
      continue;
    }
    if (frame.kind !== undefined && frame.kind !== "still") {
      throw new Error(`Frame ${index + 1} is of an unknown kind`);
    }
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

function checkRecording(frame: VideoRecording, index: number): void {
  if (
    !Number.isInteger(frame.durationMs) ||
    frame.durationMs < MIN_RECORDING_MS ||
    frame.durationMs > MAX_RECORDING_MS
  ) {
    throw new Error(
      `Recording ${index + 1} must last a whole number of milliseconds from ${MIN_RECORDING_MS} to ${MAX_RECORDING_MS}`,
    );
  }
  if (!isWebm(frame.webm)) throw new Error(`Recording ${index + 1} is not a WebM video`);
  if (frame.focus !== undefined) {
    const { x, y } = frame.focus;
    if (![x, y].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1)) {
      throw new Error(`Recording ${index + 1} has a focus outside the picture`);
    }
  }
  if (frame.caption !== undefined && !isPng(frame.caption)) {
    throw new Error(`The caption of recording ${index + 1} is not a PNG`);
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

/** `0.1234`: a checked number between 0 and 1, written for a filter expression. */
const fraction = (n: number): string =>
  String(Math.round(Math.min(1, Math.max(0, n)) * 10_000) / 10_000);

/**
 * `perspective` zooming in evenly over `count` frames, by `to`, with the `focus` point (0 to 1
 * of the picture, the centre when absent) held in place: each frame shows a rectangle of the picture that
 * shrinks toward that point, stretched to the whole clip, and never leaves the picture. With the
 * centre it is a zoom toward the middle. `perspective` samples between pixels, so the picture
 * moves by fractions of a pixel. (`zoompan` crops on whole pixels, which makes a slow zoom shake
 * back and forth.)
 */
function zoomFilter(count: number, to: number, focus?: { x: number; y: number }): string {
  const zoom = `(1+${to}*in/${count})`;
  let near = (side: string) => `${side}*(1-1/${zoom})/2`;
  let far = (side: string) => `${side}*(1+1/${zoom})/2`;
  if (focus !== undefined) {
    const at = (side: string) => fraction(side === "W" ? focus.x : focus.y);
    near = (side) => `${side}*${at(side)}*(1-1/${zoom})`;
    far = (side) => `${side}*(${at(side)}+(1-${at(side)})/${zoom})`;
  }
  return [
    `perspective=x0='${near("W")}':y0='${near("H")}'`,
    `x1='${far("W")}':y1='${near("H")}'`,
    `x2='${near("W")}':y2='${far("H")}'`,
    `x3='${far("W")}':y3='${far("H")}'`,
    "interpolation=cubic:eval=frame",
  ].join(":");
}

/**
 * The filter that fits one frame inside the clip, moves it, and labels it `[v<index>]`. `input`
 * is the frame's first input; a recording's caption is the next one.
 */
function frameFilter(req: VideoRequest, index: number, input: number): string {
  const { width: w, height: h, fps } = req;
  const frame = req.frames[index];
  if (frame === undefined) throw new Error("no such frame");
  const color = `0x${(req.background ?? "#000000").slice(1).toLowerCase()}`;
  const fit = [
    `scale=${w}:${h}:force_original_aspect_ratio=decrease`,
    `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=${color}`,
    "setsar=1",
  ];
  const count = Math.max(1, Math.round((frame.durationMs / 1000) * fps));
  if (isRecording(frame)) {
    // The recording from its start, at the clip's rate, held on its last picture to the frame's
    // length and cut there, zooming toward the element the last step touched. The zoom comes
    // before the fit, as the focus is a point of the recording and not of a padded frame.
    const length = seconds(frame.durationMs);
    const parts = [
      "setpts=PTS-STARTPTS",
      `fps=${fps}`,
      `tpad=stop_mode=clone:stop_duration=${length}`,
      `trim=duration=${length}`,
      zoomFilter(count, DEMO_ZOOM_TO, frame.focus),
      ...fit,
    ];
    if (frame.caption === undefined) {
      parts.push(`fps=${fps}`, "format=yuv420p");
      return `[${input}:v]${parts.join(",")}[v${index}]`;
    }
    return [
      `[${input}:v]${parts.join(",")}[r${index}]`,
      `[${input + 1}:v]scale=${w}:${h},setsar=1,format=rgba[c${index}]`,
      `[r${index}][c${index}]overlay=0:0:eof_action=repeat,trim=duration=${length},fps=${fps},format=yuv420p[v${index}]`,
    ].join(";");
  }
  const parts = [...fit];
  if (frame.motion === "zoom") parts.push(zoomFilter(count, ZOOM_TO));
  parts.push(`fps=${fps}`, "format=yuv420p");
  return `[${input}:v]${parts.join(",")}[v${index}]`;
}

/**
 * The argv for ffmpeg, run in the plugin's temp folder that holds `frame-NNN.png` for each
 * frame. It writes `clip.mp4` there: H.264, yuv420p, no audio, `faststart` for the web.
 */
export function ffmpegArgs(req: VideoRequest): string[] {
  checkRequest(req);
  const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y"];
  const first: number[] = [];
  let inputs = 0;
  const still = (name: string, durationMs: number) => {
    args.push("-loop", "1", "-framerate", String(req.fps), "-t", seconds(durationMs), "-i", name);
    inputs++;
  };
  for (const [index, frame] of req.frames.entries()) {
    first.push(inputs);
    if (!isRecording(frame)) {
      still(frameName(index), frame.durationMs);
      continue;
    }
    args.push("-t", seconds(frame.durationMs), "-i", demoName(index));
    inputs++;
    if (frame.caption !== undefined) still(captionName(index), frame.durationMs);
  }
  const graph = req.frames.map((_, index) => frameFilter(req, index, first[index] ?? 0));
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
