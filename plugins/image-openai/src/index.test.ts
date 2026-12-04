// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { deflateSync } from "node:zlib";
import type { Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { nearestSize, openaiImage, pngSize } from "./index";

const KEY = "test-not-a-real-key-0000";

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** A real, solid-color RGB PNG of the given size. */
function png(width: number, height: number): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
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

const PICTURE = png(24, 16);

/** What OpenAI answers for one picture, as recorded in the shape the reference documents. */
const SUCCESS = {
  created: 1_796_000_000,
  background: "opaque",
  output_format: "png",
  quality: "medium",
  size: "1536x1024",
  data: [{ b64_json: Buffer.from(PICTURE).toString("base64") }],
  usage: {
    input_tokens: 52,
    input_tokens_details: { image_tokens: 0, text_tokens: 52 },
    output_tokens: 1056,
    total_tokens: 1108,
  },
};

const ERROR = {
  error: {
    message: "Your request was rejected as a result of our safety system.",
    type: "image_generation_user_error",
    param: null,
    code: "moderation_blocked",
  },
};

function harness(answer: () => Response, env: Record<string, string> = { OPENAI_API_KEY: KEY }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const debug: string[] = [];
  const ctx: Ctx = {
    logger: { debug: (m) => debug.push(m), info() {}, warn() {}, error() {} },
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return answer();
    }) as typeof fetch,
    env: (name) => env[name],
    cwd: ".",
    signal: new AbortController().signal,
  };
  return { ctx, calls, debug };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const settings = openaiImage.settings.parse({});
const request = { prompt: "Soft abstract waves in deep green, no text", width: 1200, height: 627 };

describe("nearestSize", () => {
  it("maps each platform shape to the nearest standard size", () => {
    expect(nearestSize(1200, 627)).toEqual({ width: 1536, height: 1024 });
    expect(nearestSize(1080, 1350)).toEqual({ width: 1024, height: 1536 });
    expect(nearestSize(1080, 1080)).toEqual({ width: 1024, height: 1024 });
    expect(nearestSize(1080, 1920)).toEqual({ width: 1024, height: 1536 });
  });
});

describe("the openai image plugin", () => {
  it("defaults to a current model and the key in OPENAI_API_KEY", () => {
    expect(settings).toEqual({
      api_key_env: "OPENAI_API_KEY",
      model: "gpt-image-2",
      quality: "medium",
      moderation: "auto",
    });
    expect(openaiImage.settings.safeParse({ api_key_env: "sk-live value" }).success).toBe(false);
  });

  it("asks for one PNG at the nearest size and returns its bytes, size and usage", async () => {
    const { ctx, calls, debug } = harness(() => json(SUCCESS));
    const result = await openaiImage.generate(ctx, request, settings);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe("https://api.openai.com/v1/images/generations");
    expect(call?.init.method).toBe("POST");
    expect(call?.init.signal).toBe(ctx.signal);
    expect((call?.init.headers as Record<string, string> | undefined)?.authorization).toBe(
      `Bearer ${KEY}`,
    );
    expect(JSON.parse(String(call?.init.body))).toEqual({
      model: "gpt-image-2",
      prompt: request.prompt,
      n: 1,
      size: "1536x1024",
      quality: "medium",
      output_format: "png",
      moderation: "auto",
      background: "opaque",
    });
    expect(result.png).toEqual(PICTURE);
    expect(result).toMatchObject({
      width: 24,
      height: 16,
      model: "gpt-image-2",
      usage: { images: 1, input: 52, output: 1056 },
    });
    // The log names the size only: no key, no prompt.
    expect(debug.join("\n")).not.toContain(KEY);
    expect(debug.join("\n")).not.toContain(request.prompt);
  });

  it("reads the key from the variable the settings name", async () => {
    const { ctx, calls } = harness(() => json(SUCCESS), { PEBBLE_IMAGES_KEY: KEY });
    await openaiImage.generate(
      ctx,
      request,
      openaiImage.settings.parse({ api_key_env: "PEBBLE_IMAGES_KEY", quality: "low" }),
    );
    expect((calls[0]?.init.headers as Record<string, string> | undefined)?.authorization).toBe(
      `Bearer ${KEY}`,
    );
    expect(JSON.parse(String(calls[0]?.init.body)).quality).toBe("low");
  });

  it("names a missing key by its variable and sends nothing", async () => {
    const { ctx, calls } = harness(() => json(SUCCESS), {});
    await expect(openaiImage.generate(ctx, request, settings)).rejects.toThrow(
      "OPENAI_API_KEY is not set",
    );
    expect(calls).toHaveLength(0);
  });

  it("reports an API error with its status and message, never the key", async () => {
    const { ctx } = harness(() => json(ERROR, 400));
    const error = await openaiImage.generate(ctx, request, settings).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("HTTP 400");
    expect((error as Error).message).toContain("rejected as a result of our safety system");
    expect((error as Error).message).not.toContain(KEY);
  });

  it("takes the key out of an error message that echoes it", async () => {
    const { ctx } = harness(() =>
      json({ error: { message: `Incorrect API key provided: ${KEY}.` } }, 401),
    );
    const error = (await openaiImage.generate(ctx, request, settings).catch((e) => e)) as Error;
    expect(error.message).toContain("HTTP 401");
    expect(error.message).not.toContain(KEY);
  });

  it("refuses an answer that is not a PNG or holds no picture", async () => {
    const notPng = harness(() =>
      json({ data: [{ b64_json: Buffer.from("GIF89a not a png at all").toString("base64") }] }),
    );
    await expect(openaiImage.generate(notPng.ctx, request, settings)).rejects.toThrow(
      "did not return a PNG",
    );
    const empty = harness(() => json({ data: [] }));
    await expect(openaiImage.generate(empty.ctx, request, settings)).rejects.toThrow(
      "returned no picture",
    );
  });

  it("reads a PNG's size from its header", () => {
    expect(pngSize(png(3, 7))).toEqual({ width: 3, height: 7 });
    expect(() => pngSize(new Uint8Array(30))).toThrow();
  });
});
