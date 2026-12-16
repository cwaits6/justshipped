// SPDX-License-Identifier: Apache-2.0
import type { VoicePlugin, VoiceRequest } from "@justshipped/sdk";
import { z } from "zod";

/** A WAV of `ms` milliseconds of a quiet 440 Hz tone: 8 kHz, mono, 16-bit. */
export function wavPayload(ms = 1200): Uint8Array<ArrayBuffer> {
  const rate = 8000;
  const samples = Math.round((rate * ms) / 1000);
  const bytes = new Uint8Array(44 + samples * 2);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, text: string) => {
    for (const [index, character] of [...text].entries()) {
      view.setUint8(at + index, character.charCodeAt(0));
    }
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples * 2, true);
  for (let n = 0; n < samples; n++) {
    view.setInt16(44 + n * 2, Math.round(2000 * Math.sin((2 * Math.PI * 440 * n) / rate)), true);
  }
  return bytes;
}

/** One silent MPEG-1 Layer III frame (128 kb/s, 44.1 kHz): what a provider's MP3 starts with. */
export function mp3Payload(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(417);
  bytes.set([0xff, 0xfb, 0x90, 0x64]);
  return bytes;
}

export interface FakeVoiceOptions {
  /** Answers this instead of audio of the asked format. */
  reply?: (req: VoiceRequest) => {
    audio: Uint8Array;
    mime: string;
    durationMs: number;
    model?: string;
  };
  durationMs?: number;
  /** The price per character, for `estimateUsd`; without it the plugin gives no price. */
  usdPerCharacter?: number;
}

export type FakeVoice = VoicePlugin & {
  /** Every request received, in order. */
  calls: VoiceRequest[];
};

/**
 * A voice plugin that answers a fixed payload of the asked format, with its key by env var
 * name (`api_key_env`) read from the run's env: unset, it fails with an error that names the
 * variable only. It never touches the network.
 */
export function fakeVoice(options: FakeVoiceOptions = {}): FakeVoice {
  const calls: VoiceRequest[] = [];
  const plugin: FakeVoice = {
    id: "pebble-voice",
    kind: "voice",
    version: "0.0.0",
    settings: z.object({ api_key_env: z.string().default("PEBBLE_VOICE_KEY") }),
    calls,
    async speak(ctx, req, settings) {
      calls.push(req);
      const name = (settings as { api_key_env: string }).api_key_env;
      if (ctx.env(name) === undefined) throw new Error(`${name} is not set`);
      if (options.reply !== undefined) {
        const reply = options.reply(req);
        return { model: "pebble-tts", ...reply } as never;
      }
      return {
        audio: req.format === "wav" ? wavPayload(options.durationMs) : mp3Payload(),
        mime: req.format === "wav" ? "audio/wav" : "audio/mpeg",
        durationMs: options.durationMs ?? 1200,
        model: "pebble-tts",
      };
    },
  };
  if (options.usdPerCharacter !== undefined) {
    const rate = options.usdPerCharacter;
    plugin.estimateUsd = (characters) => characters * rate;
  }
  return plugin;
}
