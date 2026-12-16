// SPDX-License-Identifier: Apache-2.0
// Reads a clip's voice-over aloud with a Kokoro text-to-speech server the user runs: the
// open-source Kokoro-FastAPI project. Request and answer shape from its README and API code,
// read 2026-12-16:
//   https://github.com/remsky/Kokoro-FastAPI (README.md)
//   api/src/structures/schemas.py (OpenAISpeechRequest)
//   api/src/routers/openai_compatible.py
// POST /v1/audio/speech with JSON { model, input, voice, response_format, speed, stream }.
// `model` defaults to "kokoro" (also "tts-1", "tts-1-hd"); `speed` is 0.25 to 4.0; formats
// include mp3 (audio/mpeg) and wav (audio/wav); `stream` defaults to true, so false is sent to
// get one whole file. Errors answer JSON with error, message and type; with `API_KEYS` set on
// the server, a request without `Authorization: Bearer <key>` gets 401. A streamed WAV carries
// 0xFFFFFFFF in its size fields, so the length is taken from the bytes actually present.
import { defineVoicePlugin, EnvVarName } from "@justshipped/sdk";
import { z } from "zod";

const SPEECH_PATH = "/v1/audio/speech";
/** The most bytes read from an answer: the host refuses more anyway. */
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

const MIME = { mp3: "audio/mpeg", wav: "audio/wav" } as const;
/** The content types each container may be answered under. */
const ACCEPTED_TYPES = {
  mp3: ["audio/mpeg", "audio/mp3"],
  wav: ["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"],
} as const;

/** A base voice such as `af_heart`, an optional weight `(0.5)`, joined with `+` or `-`. */
const VOICE = /^[A-Za-z0-9_]+(?:\(\d+(?:\.\d+)?\))?(?:[+-][A-Za-z0-9_]+(?:\(\d+(?:\.\d+)?\))?)*$/;

/** The server's address: http or https only, with no credentials, query or fragment. */
export function serverUrl(value: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    return undefined;
  }
  return url;
}

const KokoroSettings = z.object({
  /** Where your Kokoro server answers. */
  base_url: z
    .string()
    .max(2000)
    .default("http://localhost:8880")
    .refine((value) => serverUrl(value) !== undefined, {
      message: "must be an http or https URL with no user name, password, query or fragment",
    }),
  /** A voice the server has, or a mix such as `af_bella+af_sky`. */
  voice: z
    .string()
    .max(200)
    .regex(VOICE, "must be a voice name such as af_heart, or voices joined with + or -")
    .default("af_heart"),
  model: z.string().min(1).max(100).default("kokoro"),
  speed: z.number().min(0.25).max(4).default(1),
  /** How long one request may take, in milliseconds. */
  timeout_ms: z.number().int().min(1000).max(600_000).default(120_000),
  /** The NAME of a variable holding a bearer token, for a server behind a proxy that wants one. */
  api_key_env: EnvVarName.optional(),
});
export type KokoroSettings = z.infer<typeof KokoroSettings>;

/** The speech endpoint under `base`, which may carry a path prefix. */
export function speechUrl(base: string): string {
  const url = serverUrl(base);
  if (url === undefined) throw new Error("base_url is not an http or https URL");
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}${SPEECH_PATH}`;
}

/** The length of a WAV in milliseconds, from its `fmt ` and `data` chunks. */
export function wavDurationMs(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (at: number, text: string) =>
    [...text].every((character, index) => bytes[at + index] === character.charCodeAt(0));
  if (bytes.length < 12 || !ascii(0, "RIFF") || !ascii(8, "WAVE")) {
    throw new Error("the audio is not a WAV");
  }
  let byteRate = 0;
  let at = 12;
  while (at + 8 <= bytes.length) {
    const size = view.getUint32(at + 4, true);
    const body = at + 8;
    if (ascii(at, "fmt ")) {
      if (body + 16 > bytes.length) break;
      const channels = view.getUint16(body + 2, true);
      const rate = view.getUint32(body + 4, true);
      const bits = view.getUint16(body + 14, true);
      byteRate = view.getUint32(body + 8, true) || (rate * channels * bits) / 8;
    } else if (ascii(at, "data")) {
      if (byteRate <= 0) break;
      const present = bytes.length - body;
      // A streamed WAV says 0xFFFFFFFF (or 0) here: the bytes present are the data.
      const length = size === 0xffffffff || size === 0 ? present : Math.min(size, present);
      return (length / byteRate) * 1000;
    }
    // A chunk is padded to an even length.
    at = body + size + (size % 2);
  }
  throw new Error("the WAV has no readable format and data");
}

const MP3_BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
} as const;
const MP3_RATES = {
  3: [44100, 48000, 32000],
  2: [22050, 24000, 16000],
  0: [11025, 12000, 8000],
} as const;

/** An MPEG Layer III frame header at `at`: its length in bytes, sample rate and samples. */
function mp3Frame(
  bytes: Uint8Array,
  at: number,
): { length: number; rate: number; samples: number } | undefined {
  if (at + 4 > bytes.length) return undefined;
  const b1 = bytes[at + 1] as number;
  const b2 = bytes[at + 2] as number;
  if (bytes[at] !== 0xff || (b1 & 0xe0) !== 0xe0) return undefined;
  const version = (b1 >> 3) & 3;
  const layer = (b1 >> 1) & 3;
  if (version === 1 || layer !== 1) return undefined;
  const bitrateIndex = b2 >> 4;
  const rateIndex = (b2 >> 2) & 3;
  if (bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return undefined;
  const mpeg1 = version === 3;
  const kbps = MP3_BITRATES[mpeg1 ? 1 : 2][bitrateIndex] as number;
  const rate = MP3_RATES[version as 0 | 2 | 3][rateIndex] as number;
  const padding = (b2 >> 1) & 1;
  const length = Math.floor(((mpeg1 ? 144 : 72) * kbps * 1000) / rate) + padding;
  return { length, rate, samples: mpeg1 ? 1152 : 576 };
}

/** The length of an MP3 in milliseconds, by walking its MPEG Layer III frames. */
export function mp3DurationMs(bytes: Uint8Array): number {
  let at = 0;
  if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    // ID3v2: a 10-byte header, a synchsafe size, and a 10-byte footer when flagged.
    const size =
      (((bytes[6] as number) & 0x7f) << 21) |
      (((bytes[7] as number) & 0x7f) << 14) |
      (((bytes[8] as number) & 0x7f) << 7) |
      ((bytes[9] as number) & 0x7f);
    at = 10 + size + ((bytes[5] as number) & 0x10 ? 10 : 0);
    while (at < bytes.length && bytes[at] === 0) at++;
  }
  let seconds = 0;
  let frames = 0;
  for (;;) {
    const frame = mp3Frame(bytes, at);
    if (frame === undefined || at + frame.length > bytes.length) break;
    seconds += frame.samples / frame.rate;
    frames++;
    at += frame.length;
  }
  if (frames === 0) throw new Error("the audio has no MP3 frame");
  return seconds * 1000;
}

/** Whether the first bytes are `format`'s container. */
function looksLike(bytes: Uint8Array, format: "mp3" | "wav"): boolean {
  const ascii = (at: number, text: string) =>
    [...text].every((character, index) => bytes[at + index] === character.charCodeAt(0));
  if (format === "wav") return bytes.length >= 12 && ascii(0, "RIFF") && ascii(8, "WAVE");
  if (bytes.length < 4) return false;
  return ascii(0, "ID3") || (bytes[0] === 0xff && ((bytes[1] as number) & 0xe0) === 0xe0);
}

class TooLarge extends Error {}

/** The answer's bytes, read up to the cap. */
async function readCapped(response: Response): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_AUDIO_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new TooLarge();
  }
  if (response.body === null) return new Uint8Array();
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_AUDIO_BYTES) {
      await reader.cancel().catch(() => {});
      throw new TooLarge();
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export const kokoroVoice = defineVoicePlugin({
  id: "kokoro",
  kind: "voice",
  version: "0.0.0",
  settings: KokoroSettings,
  async speak(ctx, req, settings) {
    const url = speechUrl(settings.base_url);
    const origin = new URL(url).origin;
    const server = `Kokoro at ${origin}`;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (settings.api_key_env !== undefined) {
      const key = ctx.env(settings.api_key_env);
      if (key === undefined || key.trim() === "") {
        throw new Error(`${settings.api_key_env} is not set`);
      }
      headers.authorization = `Bearer ${key}`;
    }
    const timeout = AbortSignal.timeout(settings.timeout_ms);
    const signal = AbortSignal.any([ctx.signal, timeout]);
    const late = `${server} did not answer within ${Math.round(settings.timeout_ms / 1000)} s`;
    // The text is collected or model-written: it goes in the JSON body's `input` only, never in
    // the URL, a header or a log line.
    ctx.logger.debug(`Asking ${server} for ${req.format} audio.`);
    let response: Response;
    try {
      response = await ctx.fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: settings.model,
          input: req.text,
          voice: settings.voice,
          response_format: req.format,
          speed: settings.speed,
          stream: false,
        }),
        signal,
      });
    } catch (error) {
      if (timeout.aborted && !ctx.signal.aborted) throw new Error(late);
      // A network error's text can quote the request; its name is enough.
      throw new Error(`${server} could not be reached (${(error as Error)?.name ?? "error"})`);
    }
    if (!response.ok) {
      // The body may list the server's voices or echo the request: it is never read.
      await response.body?.cancel().catch(() => {});
      throw new Error(`${server} refused the speech request (HTTP ${response.status})`);
    }
    const type = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
    if (!(ACCEPTED_TYPES[req.format] as readonly string[]).includes(type ?? "")) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`${server} answered audio that is not ${req.format}`);
    }
    let audio: Uint8Array;
    try {
      audio = await readCapped(response);
    } catch (error) {
      if (timeout.aborted && !ctx.signal.aborted) throw new Error(late);
      if (error instanceof TooLarge) {
        throw new Error(`${server} answered audio over 10 MiB`);
      }
      throw new Error(`${server} stopped answering (${(error as Error)?.name ?? "error"})`);
    }
    if (!looksLike(audio, req.format)) {
      throw new Error(`${server} answered audio that is not ${req.format}`);
    }
    let ms: number;
    try {
      ms = req.format === "wav" ? wavDurationMs(audio) : mp3DurationMs(audio);
    } catch {
      throw new Error(`${server} answered ${req.format} audio whose length could not be read`);
    }
    return {
      audio,
      mime: MIME[req.format],
      // Measured from the bytes; the host refuses 0 or over 60 s.
      durationMs: Math.round(ms),
      model: settings.model,
    };
  },
  // A server you run has no per-character price: $0, so the run's cost line says so rather
  // than "no price", and it adds nothing toward `model.max_estimated_cost`.
  estimateUsd: () => 0,
});
