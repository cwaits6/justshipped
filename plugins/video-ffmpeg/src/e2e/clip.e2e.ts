// SPDX-License-Identifier: Apache-2.0
// Makes a real clip with the real ffmpeg: run by its own CI job, which installs ffmpeg. Its
// file name keeps it out of the main Vitest run.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { Ctx } from "@justshipped/sdk";
import { expect, test } from "vitest";
import { ffmpegVideo } from "../index";

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = (CRC_TABLE[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type, "ascii"), Buffer.from(data)]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** A solid-color RGB PNG. */
function solidPng(width: number, height: number, rgb: [number, number, number]): Uint8Array {
  return png(width, height, () => rgb);
}

/** An RGB PNG with each pixel's color from `color`. */
function png(
  width: number,
  height: number,
  color: (x: number, y: number) => [number, number, number],
): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.concat(
    Array.from({ length: height }, (_, y) => {
      const row = Buffer.alloc(1 + width * 3);
      for (let x = 0; x < width; x++) row.set(color(x, y), 1 + x * 3);
      return row;
    }),
  );
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", new Uint8Array()),
    ]),
  );
}

const ctx: Ctx = {
  cwd: ".",
  fetch: () => Promise.reject(new Error("no network")),
  env: () => undefined,
  signal: new AbortController().signal,
  logger: { debug() {}, info() {}, warn() {}, error() {} },
};

test("makes a small vertical clip with crossfades and a slow zoom", async () => {
  const result = await ffmpegVideo.compose(
    ctx,
    {
      width: 108,
      height: 192,
      fps: 10,
      frames: [
        { png: solidPng(108, 192, [20, 30, 40]), durationMs: 1000, motion: "zoom" },
        // Another size: fitted inside the clip on the background color.
        { png: solidPng(128, 80, [200, 220, 120]), durationMs: 1000, motion: "none" },
        { png: solidPng(108, 192, [240, 240, 240]), durationMs: 1000, motion: "zoom" },
      ],
      background: "#1f2a30",
    },
    { timeout_ms: 60_000 },
  );
  // An MP4 starts with an `ftyp` box.
  expect(new TextDecoder().decode(result.mp4.slice(4, 8))).toBe("ftyp");
  expect(result.durationMs).toBe(2000);
  const dir = await mkdtemp(join(tmpdir(), "clip-e2e-"));
  try {
    const file = join(dir, "clip.mp4");
    await writeFile(file, result.mp4);
    const probe = execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,codec_name:format=duration",
        "-of",
        "json",
        file,
      ],
      { encoding: "utf8" },
    );
    const info = JSON.parse(probe) as {
      streams: { width: number; height: number; codec_name: string }[];
      format: { duration: string };
    };
    expect(info.streams[0]).toMatchObject({ width: 108, height: 192, codec_name: "h264" });
    expect(Number(info.format.duration)).toBeGreaterThan(1.5);
    expect(Number(info.format.duration)).toBeLessThan(2.5);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("zooms smoothly: the picture never moves back between frames", async () => {
  // A dark bar left of centre on a light frame: as the frame zooms in, the bar only moves left.
  const [width, height, fps] = [360, 640, 30];
  const bar = png(width, height, (x) => (x >= 60 && x < 120 ? [20, 20, 20] : [240, 240, 240]));
  const result = await ffmpegVideo.compose(
    ctx,
    { width, height, fps, frames: [{ png: bar, durationMs: 3000, motion: "zoom" }] },
    { timeout_ms: 60_000 },
  );
  const dir = await mkdtemp(join(tmpdir(), "clip-e2e-"));
  try {
    const file = join(dir, "clip.mp4");
    await writeFile(file, result.mp4);
    const gray = execFileSync(
      "ffmpeg",
      ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "gray", "-"],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    const frames = Math.floor(gray.length / (width * height));
    expect(frames).toBeGreaterThan(80);
    // The bar's centre in each frame: its darkness-weighted mean x, between pixels.
    const centres: number[] = [];
    for (let f = 0; f < frames; f++) {
      let sum = 0;
      let weight = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width / 2; x++) {
          const dark = Math.max(0, 200 - (gray[f * width * height + y * width + x] ?? 255));
          sum += dark * x;
          weight += dark;
        }
      }
      centres.push(sum / weight);
    }
    const steps = centres.slice(1).map((centre, i) => centre - (centres[i] ?? centre));
    // It moves left overall, and no step moves it back right: a whole-pixel crop would jump
    // back and forth by about half a pixel.
    expect((centres.at(-1) ?? 0) - (centres[0] ?? 0)).toBeLessThan(-1);
    expect(Math.max(...steps)).toBeLessThan(0.1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** A tiny WebM made by ffmpeg itself (`testsrc`, VP8): a stand-in for a recorded demo. */
function tinyWebm(dir: string, width: number, height: number, seconds: number): Uint8Array {
  const file = join(dir, "demo.webm");
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `testsrc=size=${width}x${height}:rate=10:duration=${seconds}`,
    "-c:v",
    "libvpx",
    "-b:v",
    "200k",
    "-y",
    file,
  ]);
  return new Uint8Array(readFileSync(file));
}

function durationOf(file: string): number {
  const probe = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height,codec_name:format=duration",
      "-of",
      "json",
      file,
    ],
    { encoding: "utf8" },
  );
  return Number((JSON.parse(probe) as { format: { duration: string } }).format.duration);
}

test("cuts a recorded demo with a caption into a vertical and a square clip", async () => {
  const dir = await mkdtemp(join(tmpdir(), "clip-e2e-"));
  try {
    // A wide recording, shorter than its frame: it is fitted, held on its last picture and cut.
    const webm = tinyWebm(dir, 96, 54, 1);
    for (const [width, height] of [
      [108, 192],
      [108, 108],
    ] as const) {
      // The caption: transparent, with a band at the bottom.
      const caption = rgbaPng(width, height, (_x, y) =>
        y > height * 0.8 ? [20, 20, 20, 255] : [0, 0, 0, 0],
      );
      const result = await ffmpegVideo.compose(
        ctx,
        {
          width,
          height,
          fps: 10,
          frames: [
            { png: solidPng(width, height, [20, 30, 40]), durationMs: 1000, motion: "none" },
            {
              kind: "recording",
              webm,
              durationMs: 2000,
              focus: { x: 0.8, y: 0.3 },
              caption,
            },
            { png: solidPng(width, height, [240, 240, 240]), durationMs: 1000, motion: "zoom" },
          ],
        },
        { timeout_ms: 60_000 },
      );
      expect(result.durationMs).toBe(3000);
      const file = join(dir, `clip-${width}x${height}.mp4`);
      await writeFile(file, result.mp4);
      expect(durationOf(file)).toBeGreaterThan(2.5);
      expect(durationOf(file)).toBeLessThan(3.5);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** An RGBA PNG with each pixel's color from `color`. */
function rgbaPng(
  width: number,
  height: number,
  color: (x: number, y: number) => [number, number, number, number],
): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.concat(
    Array.from({ length: height }, (_, y) => {
      const row = Buffer.alloc(1 + width * 4);
      for (let x = 0; x < width; x++) row.set(color(x, y), 1 + x * 4);
      return row;
    }),
  );
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", new Uint8Array()),
    ]),
  );
}

/** A WAV of `ms` milliseconds of a 440 Hz tone: 8 kHz, mono, 16-bit. */
function toneWav(ms: number): Uint8Array {
  const rate = 8000;
  const samples = Math.round((rate * ms) / 1000);
  const out = Buffer.alloc(44 + samples * 2);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(36 + samples * 2, 4);
  out.write("WAVEfmt ", 8, "ascii");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36, "ascii");
  out.writeUInt32LE(samples * 2, 40);
  for (let n = 0; n < samples; n++) {
    out.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * n) / rate)), 44 + n * 2);
  }
  return new Uint8Array(out);
}

test("mixes a voice-over under its frame: an AAC track as long as the clip", async () => {
  const result = await ffmpegVideo.compose(
    ctx,
    {
      width: 108,
      height: 192,
      fps: 10,
      frames: [
        { png: solidPng(108, 192, [20, 30, 40]), durationMs: 1000, motion: "none" },
        {
          png: solidPng(108, 192, [200, 220, 120]),
          durationMs: 2000,
          motion: "none",
          // Longer than its part: cut at maxMs with a fade.
          voice: { audio: toneWav(3000), format: "wav", maxMs: 1500 },
        },
        { png: solidPng(108, 192, [240, 240, 240]), durationMs: 1000, motion: "none" },
      ],
    },
    { timeout_ms: 60_000 },
  );
  const dir = await mkdtemp(join(tmpdir(), "clip-e2e-"));
  try {
    const file = join(dir, "clip.mp4");
    await writeFile(file, result.mp4);
    const probe = execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,codec_name,duration",
        "-of",
        "json",
        file,
      ],
      { encoding: "utf8" },
    );
    const info = JSON.parse(probe) as {
      streams: { codec_type: string; codec_name: string; duration: string }[];
    };
    const audio = info.streams.find((stream) => stream.codec_type === "audio");
    expect(audio?.codec_name).toBe("aac");
    // The clip is 3 s (4 s of frames less two crossfades); the track runs as long, padded.
    expect(Number(audio?.duration)).toBeGreaterThan(2.5);
    expect(Number(audio?.duration)).toBeLessThan(3.5);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
