// SPDX-License-Identifier: Apache-2.0
// Paints a backdrop picture with OpenAI's image generation API.
// Request and response shape from OpenAI's API reference:
// https://developers.openai.com/api/reference/resources/images
// (redirected from https://platform.openai.com/docs/api-reference/images), read 2026-12-04:
// POST /v1/images/generations with { model, prompt, n, size, quality, output_format,
// moderation, background }; GPT image models always answer with base64 in `data[].b64_json`
// and may report `usage` in tokens. `gpt-image-1` was shut down on 2026-10-23.
import { defineImagePlugin, EnvVarName } from "@justshipped/sdk";
import { z } from "zod";

const ENDPOINT = "https://api.openai.com/v1/images/generations";
/** The most bytes a returned picture may decode to. */
const MAX_PNG_BYTES = 25 * 1024 * 1024;
const MAX_ERROR_CHARS = 300;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const OpenAiImageSettings = z.object({
  /** The NAME of the variable that holds the API key. */
  api_key_env: EnvVarName.default("OPENAI_API_KEY"),
  model: z.string().min(1).default("gpt-image-2"),
  quality: z.enum(["low", "medium", "high", "auto"]).default("medium"),
  moderation: z.enum(["auto", "low"]).default("auto"),
});
export type OpenAiImageSettings = z.infer<typeof OpenAiImageSettings>;

/** The sizes every GPT image model supports. */
export const STANDARD_SIZES = [
  { width: 1024, height: 1024 },
  { width: 1536, height: 1024 },
  { width: 1024, height: 1536 },
] as const;

/** The standard size whose shape is nearest to `width` × `height`, compared on a log scale. */
export function nearestSize(width: number, height: number): { width: number; height: number } {
  const wanted = Math.log(width / height);
  let best: { width: number; height: number } = STANDARD_SIZES[0];
  for (const size of STANDARD_SIZES) {
    if (
      Math.abs(Math.log(size.width / size.height) - wanted) <
      Math.abs(Math.log(best.width / best.height) - wanted)
    ) {
      best = size;
    }
  }
  return { width: best.width, height: best.height };
}

const ImagesResponse = z.object({
  data: z.array(z.object({ b64_json: z.string().optional() })).optional(),
  usage: z
    .object({
      input_tokens: z.number().int().nonnegative().optional(),
      output_tokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

/** A PNG's width and height from its IHDR chunk, or an error when the bytes are not a PNG. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } {
  const isPng =
    bytes.length >= 24 &&
    PNG_SIGNATURE.every((byte, index) => bytes[index] === byte) &&
    String.fromCharCode(...bytes.subarray(12, 16)) === "IHDR";
  if (!isPng) throw new Error("OpenAI did not return a PNG picture");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function decodeBase64(text: string): Uint8Array {
  // Base64 is 4 characters per 3 bytes: refuse a payload over the cap before decoding it.
  if ((text.length / 4) * 3 > MAX_PNG_BYTES + 3) {
    throw new Error("OpenAI returned a picture larger than 25 MiB");
  }
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    throw new Error("OpenAI returned picture data that is not base64");
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** The API's own error text, cut short, with the key taken out should it ever be echoed. */
async function errorText(response: Response, key: string): Promise<string> {
  let message = "";
  try {
    const body = (await response.json()) as { error?: { message?: unknown } };
    if (typeof body?.error?.message === "string") message = body.error.message;
  } catch {
    // Not JSON: the status alone.
  }
  message = message.split(key).join("[key]").replace(/\s+/g, " ").trim();
  if (message.length > MAX_ERROR_CHARS) message = `${message.slice(0, MAX_ERROR_CHARS - 1)}…`;
  return message;
}

export const openaiImage = defineImagePlugin({
  id: "openai",
  kind: "image",
  version: "0.0.0",
  settings: OpenAiImageSettings,
  async generate(ctx, req, settings) {
    const key = ctx.env(settings.api_key_env);
    if (key === undefined || key.trim() === "") {
      throw new Error(`${settings.api_key_env} is not set`);
    }
    const size = nearestSize(req.width, req.height);
    ctx.logger.debug(`Asking OpenAI for a ${size.width}x${size.height} picture.`);
    let response: Response;
    try {
      response = await ctx.fetch(ENDPOINT, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: settings.model,
          prompt: req.prompt,
          n: 1,
          size: `${size.width}x${size.height}`,
          quality: settings.quality,
          output_format: "png",
          moderation: settings.moderation,
          background: "opaque",
        }),
        signal: ctx.signal,
      });
    } catch (error) {
      // A network error's text can quote the request; its name is enough.
      throw new Error(`OpenAI could not be reached (${(error as Error)?.name ?? "error"})`);
    }
    if (!response.ok) {
      const message = await errorText(response, key);
      throw new Error(
        `OpenAI refused the picture request (HTTP ${response.status})${message ? `: ${message}` : ""}`,
      );
    }
    let parsed: z.infer<typeof ImagesResponse>;
    try {
      parsed = ImagesResponse.parse(await response.json());
    } catch {
      throw new Error("OpenAI's answer could not be read");
    }
    const data = parsed.data?.[0]?.b64_json;
    if (data === undefined || data === "") throw new Error("OpenAI returned no picture");
    const png = decodeBase64(data);
    if (png.length > MAX_PNG_BYTES) throw new Error("OpenAI returned a picture larger than 25 MiB");
    const { width, height } = pngSize(png);
    return {
      png,
      width,
      height,
      model: settings.model,
      usage: {
        images: 1,
        ...(parsed.usage?.input_tokens === undefined ? {} : { input: parsed.usage.input_tokens }),
        ...(parsed.usage?.output_tokens === undefined
          ? {}
          : { output: parsed.usage.output_tokens }),
      },
    };
  },
});
