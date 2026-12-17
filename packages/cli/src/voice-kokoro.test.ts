// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { buildFixtureRepo, type FixtureRepo, wavPayload } from "@justshipped/core/testing";
import { defineRendererPlugin, defineVideoPlugin, type VideoRequest } from "@justshipped/sdk";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { VISUALS } from "./registry";
import { type RunEnv, run } from "./run";

// The first-party kokoro voice plugin, found by its id in the CLI's registry, run against a
// fake fetch: no Kokoro server and no network. Its answers are WAVs built from the documented
// shape, not recordings.

const NOW = new Date("2026-05-04T12:00:00.000Z");
const SPEECH = "http://localhost:8880/v1/audio/speech";
const TOKEN = "pebble-proxy-token-not-real";
const CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
outputs:
  video:
    enabled: true
    voice_over:
      plugin: kokoro
      settings: { voice: af_heart, speed: 1.1 }
      format: wav
`;

const repos: FixtureRepo[] = [];
afterAll(async () => {
  for (const made of repos) await made.cleanup();
});

async function repo(config = CONFIG): Promise<string> {
  const made = await buildFixtureRepo("squash-merge");
  repos.push(made);
  await writeFile(join(made.dir, "justshipped.config.yaml"), config);
  return made.dir;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** A real solid-color RGB PNG, so a real ffmpeg can read the frames. */
function png(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const header = new Uint8Array(13);
  new DataView(header.buffer).setUint32(0, width);
  new DataView(header.buffer).setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rows.set([40, 120, 90], y * (width * 3 + 1) + 1 + x * 3);
  }
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", new Uint8Array(deflateSync(rows))),
    chunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const FRAME = png(108, 192);
const renderer = {
  plugin: defineRendererPlugin({
    id: "fake",
    kind: "renderer",
    version: "0.0.0",
    settings: z.object({}),
    render: async () => ({ files: [{ path: "image.png", bytes: FRAME }] }),
  }),
  size: VISUALS.size,
};

function recorder() {
  const requests: VideoRequest[] = [];
  const plugin = defineVideoPlugin({
    id: "ffmpeg",
    kind: "video",
    version: "0.0.0",
    settings: z.object({}),
    async compose(_ctx, req) {
      requests.push(req);
      return { mp4: new TextEncoder().encode(`mp4 ${req.width}x${req.height}`), durationMs: 1 };
    },
  });
  return { plugin, requests };
}

const voicedFrames = (requests: readonly VideoRequest[]) =>
  requests.flatMap((req) => req.frames).filter((frame) => "voice" in frame && frame.voice);

/** A fake Kokoro server: every call recorded, answered by `answer`. */
function kokoro(answer: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    if (String(url) !== SPEECH || init?.method !== "POST") {
      throw new Error(`unexpected request to ${String(url)}`);
    }
    return answer();
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const spoken = () =>
  new Response(new Uint8Array(wavPayload(1800)), {
    status: 200,
    headers: { "content-type": "audio/wav" },
  });

function generate(cwd: string, env: RunEnv) {
  return run(["generate", "--no-ai"], {
    cwd,
    now: () => NOW,
    getEnv: () => undefined,
    renderer,
    ...env,
  });
}

describe("generate with the kokoro voice plugin", () => {
  it("reads each item aloud through the server into both clips, at $0", async () => {
    const dir = await repo();
    const server = kokoro(spoken);
    const video = recorder();
    const result = await generate(dir, { fetch: server.fetch, videos: [video.plugin] });
    expect(result.code).toBe(0);
    expect(result.stderr).not.toMatch(/voice/i);
    expect(server.calls.length).toBeGreaterThan(0);
    for (const call of server.calls) {
      const body = JSON.parse(String(call.init?.body));
      expect(body).toMatchObject({
        model: "kokoro",
        voice: "af_heart",
        speed: 1.1,
        response_format: "wav",
        stream: false,
      });
      expect(typeof body.input).toBe("string");
      expect(call.init?.headers).not.toHaveProperty("authorization");
    }
    const bundle = join(dir, "releases", "1.1.0");
    const files = await readdir(join(bundle, "video", "voice"));
    expect(files.filter((name) => name.endsWith(".wav"))).toHaveLength(server.calls.length);
    const sidecar = JSON.parse(
      await readFile(
        join(bundle, "video", "voice", files.find((n) => n.endsWith(".json")) ?? ""),
        "utf8",
      ),
    );
    // The length measured from the WAV's bytes, and the model named in the settings.
    expect(sidecar).toMatchObject({ plugin: "kokoro", durationMs: 1800, model: "kokoro" });
    expect(voicedFrames(video.requests)).toHaveLength(2 * server.calls.length);
    expect(result.stdout).toMatch(
      /Voice-over by kokoro: sent \d+ characters for \d+ items?, about \$0\.00\./,
    );
  });

  it("sends the proxy's bearer token by env var name, and writes it nowhere", async () => {
    const dir = await repo(
      CONFIG.replace("speed: 1.1 }", "speed: 1.1, api_key_env: PEBBLE_TTS_TOKEN }"),
    );
    const server = kokoro(spoken);
    const result = await generate(dir, {
      fetch: server.fetch,
      videos: [recorder().plugin],
      getEnv: (name) => (name === "PEBBLE_TTS_TOKEN" ? TOKEN : undefined),
    });
    expect(result.code).toBe(0);
    expect(server.calls.length).toBeGreaterThan(0);
    for (const call of server.calls) {
      expect((call.init?.headers as Record<string, string> | undefined)?.authorization).toBe(
        `Bearer ${TOKEN}`,
      );
    }
    const bundle = join(dir, "releases", "1.1.0");
    for (const entry of await readdir(bundle, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const content = await readFile(join(entry.parentPath, entry.name));
      expect(content.toString("latin1")).not.toContain(TOKEN);
    }
    expect(result.stdout).not.toContain(TOKEN);
    expect(result.stderr).not.toContain(TOKEN);
  });

  it("with the token's variable unset: one warning naming it, no call, clips without voice", async () => {
    const dir = await repo(
      CONFIG.replace("speed: 1.1 }", "speed: 1.1, api_key_env: PEBBLE_TTS_TOKEN }"),
    );
    const server = kokoro(spoken);
    const video = recorder();
    const result = await generate(dir, { fetch: server.fetch, videos: [video.plugin] });
    expect(result.code).toBe(0);
    expect(result.stderr.match(/voice-over/g)).toHaveLength(1);
    expect(result.stderr).toContain("PEBBLE_TTS_TOKEN is not set");
    expect(server.calls).toEqual([]);
    expect(video.requests).toHaveLength(2);
    expect(voicedFrames(video.requests)).toEqual([]);
  });

  it("with no server reachable: one warning naming its address, and clips without voice", async () => {
    const dir = await repo();
    const server = kokoro(() => {
      throw new TypeError("fetch failed: connect ECONNREFUSED 127.0.0.1:8880");
    });
    const video = recorder();
    const result = await generate(dir, { fetch: server.fetch, videos: [video.plugin] });
    expect(result.code).toBe(0);
    expect(result.stderr.match(/voice-over/g)).toHaveLength(1);
    expect(result.stderr).toContain(
      "Kokoro at http://localhost:8880 could not be reached (TypeError)",
    );
    expect(result.stderr).not.toContain("ECONNREFUSED");
    // The first failure stops further calls.
    expect(server.calls).toHaveLength(1);
    expect(video.requests).toHaveLength(2);
    expect(voicedFrames(video.requests)).toEqual([]);
  });

  it("with a server that refuses: one warning with the status, never the answer's body", async () => {
    const dir = await repo();
    const server = kokoro(
      () =>
        new Response(
          JSON.stringify({
            detail: {
              error: "processing_error",
              message: "Kokoro could not read: Pebble internal note",
              type: "server_error",
            },
          }),
          { status: 500, headers: { "content-type": "application/json" } },
        ),
    );
    const video = recorder();
    const result = await generate(dir, { fetch: server.fetch, videos: [video.plugin] });
    expect(result.code).toBe(0);
    expect(result.stderr.match(/voice-over/g)).toHaveLength(1);
    expect(result.stderr).toContain(
      "Kokoro at http://localhost:8880 refused the speech request (HTTP 500)",
    );
    expect(result.stderr).not.toContain("Pebble internal note");
    expect(server.calls).toHaveLength(1);
    expect(voicedFrames(video.requests)).toEqual([]);
  });
});

// The real ffmpeg mixes the voice-over in: run where ffmpeg is installed, skipped elsewhere.
const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;

describe.skipIf(!hasFfmpeg)(
  "kokoro voice-over in real clips (skipped when ffmpeg is not on PATH)",
  () => {
    it("makes clips that carry an AAC voice track", { timeout: 120_000 }, async () => {
      const dir = await repo(
        CONFIG.replace("    enabled: true\n", "    enabled: true\n    shapes: [vertical]\n"),
      );
      const server = kokoro(spoken);
      const result = await generate(dir, { fetch: server.fetch });
      expect(result.code).toBe(0);
      expect(result.stderr).not.toMatch(/voice|clip/i);
      expect(server.calls.length).toBeGreaterThan(0);
      const clip = join(dir, "releases", "1.1.0", "video", "release-vertical.mp4");
      expect(existsSync(clip)).toBe(true);
      // An AAC track's sample entry in the MP4.
      expect((await readFile(clip)).includes(Buffer.from("mp4a"))).toBe(true);
    });
  },
);
