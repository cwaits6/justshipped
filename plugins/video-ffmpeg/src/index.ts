// SPDX-License-Identifier: Apache-2.0
// Short clips from still frames with ffmpeg, an optional tool found on PATH or at
// `ffmpeg_path`. Each clip is made in a temp folder of its own: the frames and voice-overs are written there
// under fixed names, ffmpeg runs there with a fixed argv, and the folder is removed after.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { defineVideoPlugin } from "@justshipped/sdk";
import { z } from "zod";
import { clipMs, ffmpegArgs, inputsOf, OUTPUT_NAME } from "./args";
import { runFfmpeg } from "./run";

export {
  CROSSFADE_MS,
  captionName,
  checkRequest,
  clipMs,
  demoName,
  fadeMs,
  ffmpegArgs,
  frameName,
  isAudio,
  voiceName,
} from "./args";
export { INSTALL_HINT, runFfmpeg, VideoUnavailableError } from "./run";

/** The most bytes a clip may be read back as. */
const MAX_CLIP_BYTES = 200 * 1024 * 1024;

const FfmpegSettings = z.object({
  /**
   * The ffmpeg program: a bare name is looked up on PATH, a relative path is relative to the
   * repository. Default: `ffmpeg`.
   */
  ffmpeg_path: z.string().min(1).optional(),
  /** How long one clip may take before ffmpeg is stopped. */
  timeout_ms: z.number().int().min(100).max(600_000).default(120_000),
});
export type FfmpegSettings = z.infer<typeof FfmpegSettings>;

/**
 * The program to spawn for `ffmpeg_path`: `ffmpeg` when unset, a bare name as it is (looked up
 * on PATH), and a relative path against the repository `cwd`, since ffmpeg itself runs in a
 * temp folder. `doctor` uses this too, so it checks the program a run would start.
 */
export function ffmpegProgram(path: string | undefined, cwd: string): string {
  if (path === undefined) return "ffmpeg";
  return isAbsolute(path) || !/[\\/]/.test(path) ? path : resolve(cwd, path);
}

/**
 * Makes MP4 clips from PNG frames and recorded demos with ffmpeg: crossfades, slow zoom, and a
 * voice-over mixed under a frame that carries one (otherwise no audio).
 */
export const ffmpegVideo = defineVideoPlugin({
  id: "ffmpeg",
  kind: "video",
  version: "0.0.0",
  settings: FfmpegSettings,
  async compose(ctx, req, settings) {
    const args = ffmpegArgs(req);
    const dir = await mkdtemp(join(tmpdir(), "justshipped-video-"));
    try {
      for (const { name, bytes } of inputsOf(req)) await writeFile(join(dir, name), bytes);
      await runFfmpeg({
        program: ffmpegProgram(settings.ffmpeg_path, ctx.cwd),
        args,
        cwd: dir,
        timeoutMs: settings.timeout_ms,
        signal: ctx.signal,
      });
      const mp4 = await readFile(join(dir, OUTPUT_NAME));
      if (mp4.byteLength === 0) throw new Error("ffmpeg wrote an empty clip");
      if (mp4.byteLength > MAX_CLIP_BYTES) throw new Error("ffmpeg wrote a clip over 200 MiB");
      return { mp4: new Uint8Array(mp4), durationMs: clipMs(req) };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
});
