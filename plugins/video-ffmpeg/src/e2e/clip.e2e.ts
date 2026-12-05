// SPDX-License-Identifier: Apache-2.0
// Makes a real clip with the real ffmpeg: run by its own CI job, which installs ffmpeg. Its
// file name keeps it out of the main Vitest run.
import { execFileSync } from "node:child_process";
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
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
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
