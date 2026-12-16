// SPDX-License-Identifier: Apache-2.0
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx, VideoRequest } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  checkRequest,
  clipMs,
  ffmpegArgs,
  ffmpegProgram,
  ffmpegVideo,
  VideoUnavailableError,
} from "./index";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const MP3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0]);
const WAV = new TextEncoder().encode("RIFF\u0000\u0000\u0000\u0000WAVEfmt ");

/** Three frames, the second and third with a voice-over. */
function voiced(): VideoRequest {
  return request({
    frames: [
      { png: PNG, durationMs: 3000, motion: "zoom" },
      {
        png: PNG,
        durationMs: 4000,
        motion: "none",
        voice: { audio: MP3, format: "mp3", maxMs: 3500 },
      },
      {
        png: PNG,
        durationMs: 3000,
        motion: "zoom",
        voice: { audio: WAV, format: "wav", maxMs: 2500 },
      },
    ],
  });
}

function ctx(signal: AbortSignal = new AbortController().signal): Ctx {
  return {
    cwd: ".",
    fetch: () => Promise.reject(new Error("no network in tests")),
    env: () => undefined,
    signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
}

function request(over: Partial<VideoRequest> = {}): VideoRequest {
  return {
    width: 1080,
    height: 1920,
    fps: 30,
    frames: [
      { png: PNG, durationMs: 3000, motion: "zoom" },
      { png: PNG, durationMs: 4000, motion: "none" },
      { png: PNG, durationMs: 3000, motion: "zoom" },
    ],
    ...over,
  };
}

// A stand-in ffmpeg: it writes what it was run with (argv, cwd, the files there, its
// environment's names) into the output file, the last argument.
const FAKE = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const files = fs.readdirSync(process.cwd()).sort();
fs.writeFileSync(args[args.length - 1], JSON.stringify({ args, files, env: Object.keys(process.env) }));
`;
const SLOW = `#!/usr/bin/env node
setInterval(() => {}, 1000);
`;
const FAILING = `#!/usr/bin/env node
process.stderr.write("first line\\nError opening output file clip.mp4\\n");
process.exit(1);
`;

let dir: string;
let fake: string;
let slow: string;
let failing: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "fake-ffmpeg-"));
  fake = join(dir, "ffmpeg");
  slow = join(dir, "slow-ffmpeg");
  failing = join(dir, "failing-ffmpeg");
  for (const [path, text] of [
    [fake, FAKE],
    [slow, SLOW],
    [failing, FAILING],
  ] as const) {
    await writeFile(path, text);
    await chmod(path, 0o755);
  }
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const posixOnly = process.platform === "win32" ? test.skip : test;

describe("ffmpegArgs", () => {
  test("crossfades fixed filters over numbered inputs into clip.mp4", () => {
    const args = ffmpegArgs(request());
    expect(args.slice(0, 5)).toEqual(["-hide_banner", "-loglevel", "error", "-nostdin", "-y"]);
    expect(args.filter((arg) => arg.endsWith(".png"))).toEqual([
      "frame-001.png",
      "frame-002.png",
      "frame-003.png",
    ]);
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).toBe(
      [
        "[0:v]scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=0x000000,setsar=1,perspective=x0='W*(1-1/(1+0.06*in/90))/2':y0='H*(1-1/(1+0.06*in/90))/2':x1='W*(1+1/(1+0.06*in/90))/2':y1='H*(1-1/(1+0.06*in/90))/2':x2='W*(1-1/(1+0.06*in/90))/2':y2='H*(1+1/(1+0.06*in/90))/2':x3='W*(1+1/(1+0.06*in/90))/2':y3='H*(1+1/(1+0.06*in/90))/2':interpolation=cubic:eval=frame,fps=30,format=yuv420p[v0]",
        "[1:v]scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=0x000000,setsar=1,fps=30,format=yuv420p[v1]",
        "[2:v]scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=0x000000,setsar=1,perspective=x0='W*(1-1/(1+0.06*in/90))/2':y0='H*(1-1/(1+0.06*in/90))/2':x1='W*(1+1/(1+0.06*in/90))/2':y1='H*(1-1/(1+0.06*in/90))/2':x2='W*(1-1/(1+0.06*in/90))/2':y2='H*(1+1/(1+0.06*in/90))/2':x3='W*(1+1/(1+0.06*in/90))/2':y3='H*(1+1/(1+0.06*in/90))/2':interpolation=cubic:eval=frame,fps=30,format=yuv420p[v2]",
        "[v0][v1]xfade=transition=fade:duration=0.5:offset=2.5[x1]",
        "[x1][v2]xfade=transition=fade:duration=0.5:offset=6[x2]",
      ].join(";"),
    );
    expect(args.slice(args.indexOf("-map"), args.indexOf("-map") + 2)).toEqual(["-map", "[x2]"]);
    expect(args.at(-1)).toBe("clip.mp4");
    expect(args).toContain("-an");
    expect(clipMs(request())).toBe(9000);
  });

  test("cuts with concat, and pads with the background color", () => {
    const args = ffmpegArgs(request({ transition: "cut", background: "#1F2A30" }));
    const graph = args[args.indexOf("-filter_complex") + 1] ?? "";
    expect(graph).toContain("color=0x1f2a30");
    expect(graph.endsWith("[v0][v1][v2]concat=n=3:v=1:a=0[out]")).toBe(true);
    expect(clipMs(request({ transition: "cut" }))).toBe(10000);
  });

  test("a single frame is mapped as it is", () => {
    const args = ffmpegArgs(request({ frames: [{ png: PNG, durationMs: 15000, motion: "none" }] }));
    expect(args.slice(args.indexOf("-map"), args.indexOf("-map") + 2)).toEqual(["-map", "[v0]"]);
  });

  test("cuts a recorded demo in with fixed names, a zoom toward its focus and its caption", () => {
    const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]);
    const args = ffmpegArgs(
      request({
        frames: [
          { png: PNG, durationMs: 3000, motion: "none" },
          {
            kind: "recording",
            webm: WEBM,
            durationMs: 6000,
            focus: { x: 0.25, y: 0.75 },
            caption: PNG,
          },
          { png: PNG, durationMs: 3000, motion: "none" },
        ],
      }),
    );
    expect(args.filter((arg) => /\.(?:png|webm)$/.test(arg))).toEqual([
      "frame-001.png",
      "demo-002.webm",
      "caption-002.png",
      "frame-003.png",
    ]);
    // The recording is read for its frame's length only.
    expect(args.slice(args.indexOf("demo-002.webm") - 3, args.indexOf("demo-002.webm"))).toEqual([
      "-t",
      "6",
      "-i",
    ]);
    const graph = args[args.indexOf("-filter_complex") + 1] ?? "";
    expect(graph).toContain(
      "[1:v]setpts=PTS-STARTPTS,fps=30,tpad=stop_mode=clone:stop_duration=6,trim=duration=6,perspective=x0='W*0.25*(1-1/(1+0.12*in/180))':y0='H*0.75*(1-1/(1+0.12*in/180))':x1='W*(0.25+(1-0.25)/(1+0.12*in/180))'",
    );
    // Zoomed in the recording's own picture, then fitted: the focus is a point of the recording.
    expect(graph).toContain(
      "interpolation=cubic:eval=frame,scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=0x000000,setsar=1[r1]",
    );
    expect(graph).toContain("[2:v]scale=1080:1920,setsar=1,format=rgba[c1]");
    expect(graph).toContain(
      "[r1][c1]overlay=0:0:eof_action=repeat,trim=duration=6,fps=30,format=yuv420p[v1]",
    );
    // The last still is the fourth input.
    expect(graph).toContain("[3:v]scale=");
    expect(clipMs(request({ frames: [{ kind: "recording", webm: WEBM, durationMs: 6000 }] }))).toBe(
      6000,
    );
  });

  test("refuses a recording that is not a WebM, too long, or focused outside the picture", () => {
    const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1]);
    const one = (frame: Record<string, unknown>) =>
      ffmpegArgs(
        request({
          frames: [{ kind: "recording", webm: WEBM, durationMs: 4000, ...frame } as never],
        }),
      );
    expect(() => one({ webm: PNG })).toThrow(/not a WebM/);
    expect(() => one({ durationMs: 25_000 })).toThrow(/milliseconds/);
    expect(() => one({ durationMs: 100 })).toThrow(/milliseconds/);
    expect(() => one({ focus: { x: 1.5, y: 0.5 } })).toThrow(/focus/);
    expect(() => one({ focus: { x: Number.NaN, y: 0.5 } })).toThrow(/focus/);
    expect(() => one({ focus: { x: "0.5);drawtext", y: 0.5 } })).toThrow(/focus/);
    expect(() => one({ caption: WEBM })).toThrow(/caption/);
    expect(() =>
      ffmpegArgs(request({ frames: [{ kind: "audio", png: PNG, durationMs: 1000 } as never] })),
    ).toThrow(/unknown kind/);
  });

  test("refuses anything that could reach the filter graph unchecked", () => {
    expect(() => ffmpegArgs(request({ background: "red;drawtext=text=x" }))).toThrow(/#rrggbb/);
    expect(() => ffmpegArgs(request({ width: 1081 }))).toThrow(/even whole pixels/);
    expect(() => ffmpegArgs(request({ fps: 29.97 }))).toThrow(/frame rate/);
    expect(() => ffmpegArgs(request({ frames: [] }))).toThrow(/frames/);
    expect(() =>
      ffmpegArgs(
        request({ frames: [{ png: PNG, durationMs: 1000, motion: "spin" as unknown as "none" }] }),
      ),
    ).toThrow(/motion/);
    expect(() =>
      ffmpegArgs(request({ frames: [{ png: PNG, durationMs: 1000.5, motion: "none" }] })),
    ).toThrow(/milliseconds/);
    expect(() =>
      ffmpegArgs(
        request({
          frames: [{ png: new TextEncoder().encode("GIF89a"), durationMs: 1000, motion: "none" }],
        }),
      ),
    ).toThrow(/not a PNG/);
  });
});

describe("voice-over", () => {
  test("no voice-over: no audio, as before", () => {
    const args = ffmpegArgs(request());
    expect(args).toContain("-an");
    expect(args).not.toContain("-c:a");
  });

  test("mixes each voice-over from its frame's start, cut at its length with a fade", () => {
    const args = ffmpegArgs(voiced());
    expect(args.filter((arg) => /^voice-\d{3}\.(mp3|wav)$/.test(arg))).toEqual([
      "voice-002.mp3",
      "voice-003.wav",
    ]);
    // Each voice-over's demuxer is named, never probed from its bytes.
    for (const [name, format] of [
      ["voice-002.mp3", "mp3"],
      ["voice-003.wav", "wav"],
    ]) {
      const at = args.indexOf(name ?? "");
      expect(args.slice(at - 3, at)).toEqual(["-f", format, "-i"]);
    }
    // Inputs 0 to 2 are the frames; the voice-overs come after them.
    const graph = (args[args.indexOf("-filter_complex") + 1] ?? "").split(";");
    expect(graph.slice(-3)).toEqual([
      "[3:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=duration=3.5,asetpts=PTS-STARTPTS,afade=t=out:st=3.25:d=0.25,adelay=delays=2500:all=1[a0]",
      "[4:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=duration=2.5,asetpts=PTS-STARTPTS,afade=t=out:st=2.25:d=0.25,adelay=delays=6000:all=1[a1]",
      "[a0][a1]amix=inputs=2:duration=longest:normalize=0,apad[aout]",
    ]);
    const tail = args.slice(args.indexOf("-filter_complex") + 2);
    expect(tail.slice(0, 10)).toEqual([
      "-map",
      "[x2]",
      "-map",
      "[aout]",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-t",
      "9",
    ]);
    expect(args).not.toContain("-an");
  });

  test.each([
    ["not the container it says", { audio: WAV, format: "mp3" as const, maxMs: 1000 }],
    ["an unknown format", { audio: MP3, format: "ogg" as never, maxMs: 1000 }],
    [
      "over 10 MiB",
      {
        audio: Object.assign(new Uint8Array(10 * 1024 * 1024 + 1), { 0: 0xff, 1: 0xfb }),
        format: "mp3" as const,
        maxMs: 1000,
      },
    ],
    ["too short", { audio: MP3, format: "mp3" as const, maxMs: 100 }],
    ["too long", { audio: MP3, format: "mp3" as const, maxMs: 61_000 }],
    ["not whole milliseconds", { audio: MP3, format: "mp3" as const, maxMs: 1000.5 }],
  ])("refuses a voice-over %s", (_name, voice) => {
    expect(() =>
      checkRequest(request({ frames: [{ png: PNG, durationMs: 3000, motion: "none", voice }] })),
    ).toThrow(/voice-over of frame 1/);
  });
});

describe("ffmpegProgram", () => {
  test("a bare name stays a PATH lookup; a relative path is the repository's", () => {
    const repo = join(tmpdir(), "pebble");
    expect(ffmpegProgram(undefined, repo)).toBe("ffmpeg");
    expect(ffmpegProgram("ffmpeg7", repo)).toBe("ffmpeg7");
    expect(ffmpegProgram("tools/ffmpeg", repo)).toBe(join(repo, "tools", "ffmpeg"));
    expect(ffmpegProgram("/opt/ffmpeg/bin/ffmpeg", repo)).toBe("/opt/ffmpeg/bin/ffmpeg");
  });
});

describe("compose", () => {
  posixOnly("runs ffmpeg with the argv in a temp folder that holds only the frames", async () => {
    const result = await ffmpegVideo.compose(ctx(), request(), {
      ffmpeg_path: fake,
      timeout_ms: 30_000,
    });
    const seen = JSON.parse(new TextDecoder().decode(result.mp4)) as {
      args: string[];
      files: string[];
      env: string[];
    };
    expect(seen.args).toEqual(ffmpegArgs(request()));
    expect(seen.files).toEqual(["frame-001.png", "frame-002.png", "frame-003.png"]);
    expect(result.durationMs).toBe(9000);
  });

  posixOnly(
    "writes each voice-over under a name of its own, never one from the request",
    async () => {
      const result = await ffmpegVideo.compose(ctx(), voiced(), {
        ffmpeg_path: fake,
        timeout_ms: 30_000,
      });
      const seen = JSON.parse(new TextDecoder().decode(result.mp4)) as {
        args: string[];
        files: string[];
      };
      expect(seen.args).toEqual(ffmpegArgs(voiced()));
      expect(seen.files).toEqual([
        "frame-001.png",
        "frame-002.png",
        "frame-003.png",
        "voice-002.mp3",
        "voice-003.wav",
      ]);
    },
  );

  posixOnly("hands ffmpeg a minimal environment, never a secret", async () => {
    process.env.PEBBLE_SECRET_TOKEN = "not-for-ffmpeg";
    try {
      const result = await ffmpegVideo.compose(ctx(), request(), {
        ffmpeg_path: fake,
        timeout_ms: 30_000,
      });
      const seen = JSON.parse(new TextDecoder().decode(result.mp4)) as { env: string[] };
      expect(seen.env).not.toContain("PEBBLE_SECRET_TOKEN");
    } finally {
      delete process.env.PEBBLE_SECRET_TOKEN;
    }
  });

  test("missing ffmpeg is an unavailable error that says how to install it", async () => {
    const error = await ffmpegVideo
      .compose(ctx(), request(), { ffmpeg_path: join(dir, "no-such-ffmpeg"), timeout_ms: 5000 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(VideoUnavailableError);
    expect((error as Error).message).toMatch(/Install ffmpeg/);
  });

  posixOnly("is stopped on timeout", async () => {
    await expect(
      ffmpegVideo.compose(ctx(), request(), { ffmpeg_path: slow, timeout_ms: 300 }),
    ).rejects.toThrow(/did not finish within 300 ms/);
  });

  posixOnly("is stopped on abort", async () => {
    const controller = new AbortController();
    const made = ffmpegVideo.compose(ctx(controller.signal), request(), {
      ffmpeg_path: slow,
      timeout_ms: 30_000,
    });
    setTimeout(() => controller.abort(), 100);
    await expect(made).rejects.toThrow(/cancelled/);
  });

  posixOnly("a failure carries ffmpeg's last stderr line", async () => {
    await expect(
      ffmpegVideo.compose(ctx(), request(), { ffmpeg_path: failing, timeout_ms: 30_000 }),
    ).rejects.toThrow("ffmpeg failed (exit 1): Error opening output file clip.mp4");
  });
});
