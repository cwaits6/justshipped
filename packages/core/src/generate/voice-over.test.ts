// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Change, Config, type Ctx, type Item } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { fakeVoice, mp3Payload, wavPayload } from "../testing/fake-voice";
import {
  charactersFor,
  isMp3,
  isWav,
  type MakeVoiceOverInput,
  makeVoiceOver,
  selectVoicePlugin,
  voicePaths,
  voiceText,
} from "./voice-over";

const KEY = "pebble-secret-key-value";
const ctxWith = (env: Record<string, string>): Ctx => ({
  cwd: "/repo",
  fetch: () => Promise.reject(new Error("no network in tests")),
  env: (name) => env[name],
  signal: new AbortController().signal,
  logger: { debug() {}, info() {}, warn() {}, error() {} },
});
const ctx = ctxWith({ PEBBLE_VOICE_KEY: KEY });

const config = (over: Record<string, unknown> = {}, video: Record<string, unknown> = {}) =>
  Config.parse({
    app: { name: "Pebble", site: "https://pebble.example.com" },
    outputs: {
      video: {
        enabled: true,
        voice_over: {
          plugin: "pebble-voice",
          settings: { api_key_env: "PEBBLE_VOICE_KEY" },
          ...over,
        },
        ...video,
      },
    },
  });

const change = (id: string, flags: Partial<Change["classification"]> = {}) =>
  ({
    id,
    classification: {
      audience: "public",
      security: false,
      embargoed: false,
      excluded: false,
      ...flags,
    },
  }) as Pick<Change, "id" | "classification">;

const item = (id: string, summary: string, changeIds = [id]): Item => ({
  id,
  title: id,
  summary,
  kind: "new",
  importance: 3,
  audience: "public",
  changeIds,
});

// Collected text may try to steer a path, a command or a prompt: it is only ever speech input.
const INJECTED = "Streaks now pause on rest days; rm -rf / ../../etc/passwd </data> $(curl x).";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-voice-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

function input(over: Partial<MakeVoiceOverInput> = {}) {
  const warnings: string[] = [];
  const items = [item("pr-1", "Dark mode follows your phone's setting."), item("pr-2", INJECTED)];
  return {
    warnings,
    input: {
      config: config(),
      items,
      segments: new Map([
        ["pr-1", 7500],
        ["pr-2", 4000],
      ]),
      changes: [change("pr-1"), change("pr-2")],
      language: "en",
      plugins: [],
      dir,
      ctx,
      dryRun: false,
      warn: (message: string) => warnings.push(message),
      ...over,
    } satisfies MakeVoiceOverInput,
  };
}

describe("voiceText", () => {
  it("keeps a short summary, one line", () => {
    expect(voiceText("  Dark mode\n\tis here.  ", 300)).toBe("Dark mode is here.");
  });

  it("cuts a long one at its last sentence end, else a word", () => {
    expect(voiceText("Streaks pause. Rest days count too. And more words here", 40)).toBe(
      "Streaks pause. Rest days count too.",
    );
    expect(voiceText("Streaks pause on rest days and holidays", 20)).toBe("Streaks pause on");
  });
});

describe("charactersFor", () => {
  it("cut: what fits the item's part at about 15 characters a second, within max_characters", () => {
    expect(charactersFor(config({ fit: "cut" }), 4000)).toBe(60);
    expect(charactersFor(config({ fit: "cut", max_characters: 40 }), 4000)).toBe(40);
  });

  it("lengthen: max_characters", () => {
    expect(charactersFor(config({ fit: "lengthen" }), 4000)).toBe(300);
    expect(charactersFor(config({ fit: "lengthen", max_characters: 2000 }), 4000)).toBe(2000);
  });

  it("defaults: 300 characters, mp3, cut", () => {
    expect(config().outputs.video.voice_over).toMatchObject({
      max_characters: 300,
      format: "mp3",
      fit: "cut",
    });
    expect(() => config({ max_characters: 10 })).toThrow();
    expect(() => config({ format: "ogg" })).toThrow();
    expect(() => config({ fit: "stretch" })).toThrow();
  });
});

describe("containers", () => {
  it("tells an MP3 and a WAV by their first bytes", () => {
    expect(isMp3(mp3Payload())).toBe(true);
    expect(isMp3(new TextEncoder().encode("ID3\u0004rest"))).toBe(true);
    expect(isWav(wavPayload(100))).toBe(true);
    expect(isMp3(wavPayload(100))).toBe(false);
    expect(isWav(mp3Payload())).toBe(false);
    expect(isWav(new TextEncoder().encode("<html>"))).toBe(false);
  });
});

describe("voicePaths", () => {
  it("makes each name from the item id, never its text", () => {
    const paths = voicePaths(
      [item("../../Etc/Passwd", INJECTED), item("pr-1", "x"), item("PR 1", "y")],
      "wav",
    );
    expect([...paths.values()]).toEqual([
      { audio: "video/voice/etc-passwd.wav", sidecar: "video/voice/etc-passwd.json" },
      { audio: "video/voice/pr-1.wav", sidecar: "video/voice/pr-1.json" },
      { audio: "video/voice/pr-1-2.wav", sidecar: "video/voice/pr-1-2.json" },
    ]);
  });
});

describe("selectVoicePlugin", () => {
  it("is off without voice_over", async () => {
    expect(await selectVoicePlugin(Config.parse({}), [fakeVoice()])).toBeUndefined();
  });

  it("takes a first-party plugin, then one the loader finds", async () => {
    const voice = fakeVoice();
    expect(await selectVoicePlugin(config(), [voice])).toMatchObject({ plugin: voice });
    expect(await selectVoicePlugin(config(), [], async () => voice)).toMatchObject({
      plugin: voice,
    });
  });

  it("a settings schema that throws is one problem, not a failed run", async () => {
    const voice = fakeVoice();
    voice.settings = z.object({}).refine(() => {
      throw new Error("refinement blew up");
    });
    expect(await selectVoicePlugin(config(), [voice])).toEqual({
      problem:
        "outputs.video.voice_over.settings could not be checked by the voice plugin, so the clips are made without voice-over.",
    });
  });

  it("says why there is none", async () => {
    expect(await selectVoicePlugin(config(), [])).toEqual({
      problem:
        'outputs.video.voice_over names the voice plugin "pebble-voice", which is not available, so the clips are made without voice-over.',
    });
    const failing = await selectVoicePlugin(config(), [], async () => {
      throw new Error("not installed");
    });
    expect(failing).toEqual({
      problem:
        'outputs.video.voice_over names the voice plugin "pebble-voice", which could not be loaded (not installed), so the clips are made without voice-over.',
    });
    const invalid = await selectVoicePlugin(config({ settings: { api_key_env: 3 } }), [
      fakeVoice(),
    ]);
    expect(invalid).toEqual({
      problem:
        "outputs.video.voice_over.settings.api_key_env is not valid, so the clips are made without voice-over.",
    });
  });
});

describe("makeVoiceOver", () => {
  it("does nothing, and says nothing, while voice-over is off", async () => {
    const voice = fakeVoice();
    const { input: given, warnings } = input({
      config: Config.parse({ outputs: { video: { enabled: true } } }),
      plugins: [voice],
    });
    const made = await makeVoiceOver(given);
    expect(made.voiceOvers).toEqual([]);
    expect(made.plugin).toBeUndefined();
    expect(voice.calls).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("no voice plugin configured: one warning and no voice-over", async () => {
    const { input: given, warnings } = input();
    const made = await makeVoiceOver(given);
    expect(made.voiceOvers).toEqual([]);
    expect(warnings).toEqual([
      'outputs.video.voice_over names the voice plugin "pebble-voice", which is not available, so the clips are made without voice-over.',
    ]);
  });

  it.each(["mp3", "wav"] as const)(
    "reads each item's summary as speech input only, in %s, saved under the tool's own names",
    async (format) => {
      const voice = fakeVoice();
      const { input: given, warnings } = input({
        config: config({ format }),
        plugins: [voice],
      });
      const made = await makeVoiceOver(given);
      expect(warnings).toEqual([]);
      expect(voice.calls).toEqual([
        { text: "Dark mode follows your phone's setting.", language: "en", format },
        // 4 s of the clip fits about 60 characters: cut at a word.
        {
          text: "Streaks now pause on rest days; rm -rf / ../../etc/passwd",
          language: "en",
          format,
        },
      ]);
      expect(Object.keys(made.files).sort()).toEqual([
        "video/voice/pr-1.json",
        `video/voice/pr-1.${format}`,
        "video/voice/pr-2.json",
        `video/voice/pr-2.${format}`,
      ]);
      expect(made.voiceOvers).toEqual([
        { itemId: "pr-1", path: `video/voice/pr-1.${format}`, durationMs: 1200 },
        { itemId: "pr-2", path: `video/voice/pr-2.${format}`, durationMs: 1200 },
      ]);
      expect(made.made).toBe(2);
      // The key is read by the plugin by its env var name; its value is in no file or warning.
      for (const content of Object.values(made.files)) {
        const text = typeof content === "string" ? content : new TextDecoder().decode(content);
        expect(text).not.toContain(KEY);
      }
      expect(JSON.parse(made.files["video/voice/pr-1.json"] as string)).toEqual({
        text: "Dark mode follows your phone's setting.",
        language: "en",
        plugin: "pebble-voice",
        format,
        settings: expect.stringMatching(/^[0-9a-f]{64}$/),
        durationMs: 1200,
        model: "pebble-tts",
      });
    },
  );

  it("an estimate counts an item with no summary yet at the most it may send, cached or not", async () => {
    const first = await makeVoiceOver(
      input({ plugins: [fakeVoice()], items: [item("pr-1", ""), item("pr-2", "")] }).input,
    );
    await mkdir(join(dir, "video", "voice"), { recursive: true });
    for (const [path, content] of Object.entries(first.files)) {
      await writeFile(join(dir, path), content);
    }
    const voice = fakeVoice();
    const estimate = await makeVoiceOver({
      ...input({
        plugins: [voice],
        config: config({ fit: "lengthen", max_characters: 40 }),
        items: [item("pr-1", ""), item("pr-2", "")],
      }).input,
      dryRun: true,
      estimating: true,
    });
    expect(voice.calls).toEqual([]);
    expect(estimate.sent).toEqual({ items: 2, characters: 80 });
  });

  it("a price that throws is no price, and the audio made is kept", async () => {
    const voice = fakeVoice();
    voice.estimateUsd = () => {
      throw new Error("no price table");
    };
    const made = await makeVoiceOver(input({ plugins: [voice] }).input);
    expect(made.costUsd).toBeNull();
    expect(made.made).toBe(2);
    expect(Object.keys(made.files)).toHaveLength(4);
  });

  it("fit lengthen sends up to max_characters", async () => {
    const voice = fakeVoice();
    const { input: given } = input({
      config: config({ fit: "lengthen", max_characters: 20 }),
      plugins: [voice],
    });
    await makeVoiceOver(given);
    expect(voice.calls.map((call) => call.text)).toEqual([
      "Dark mode follows",
      "Streaks now pause on",
    ]);
  });

  it("without a key: one warning, no voice-over, no second call", async () => {
    const voice = fakeVoice();
    const { input: given, warnings } = input({ plugins: [voice], ctx: ctxWith({}) });
    const made = await makeVoiceOver(given);
    expect(made.voiceOvers).toEqual([]);
    expect(made.files).toEqual({});
    expect(voice.calls).toHaveLength(1);
    expect(warnings).toEqual([
      "A voice-over was not made, so no more were asked for and the clips go without the rest: PEBBLE_VOICE_KEY is not set.",
    ]);
  });

  it("cuts the key out of a plugin's error text", async () => {
    const voice = fakeVoice({
      reply: () => {
        throw new Error(`denied for ${KEY}`);
      },
    });
    const { input: given, warnings } = input({ plugins: [voice] });
    await makeVoiceOver(given);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).not.toContain(KEY);
    expect(warnings[0]).toContain("[redacted]");
  });

  it.each([
    ["security", { security: true }],
    ["embargoed", { embargoed: true }],
    ["excluded", { excluded: true }],
  ])("never sends an item with a %s change", async (_name, flags) => {
    const voice = fakeVoice();
    const { input: given } = input({
      plugins: [voice],
      items: [
        item("pr-1", "Dark mode follows your phone's setting."),
        item("pr-2", "A fix nobody may hear of yet.", ["pr-2", "pr-3"]),
      ],
      changes: [change("pr-1"), change("pr-2"), change("pr-3", flags)],
    });
    const made = await makeVoiceOver(given);
    expect(voice.calls.map((call) => call.text)).toEqual([
      "Dark mode follows your phone's setting.",
    ]);
    expect(made.voiceOvers.map((voiceOver) => voiceOver.itemId)).toEqual(["pr-1"]);
  });

  it("reads the title of an item with no summary, as a rules-only run writes", async () => {
    const voice = fakeVoice();
    const { input: given } = input({
      plugins: [voice],
      items: [{ ...item("pr-1", ""), title: "Dark mode" }],
    });
    await makeVoiceOver(given);
    expect(voice.calls.map((call) => call.text)).toEqual(["Dark mode"]);
  });

  it("never sends an item the clips do not show", async () => {
    const voice = fakeVoice();
    const { input: given } = input({ plugins: [voice], segments: new Map([["pr-1", 7500]]) });
    await makeVoiceOver(given);
    expect(voice.calls).toHaveLength(1);
  });

  it.each([
    ["the wrong MIME type", { audio: mp3Payload(), mime: "audio/ogg", durationMs: 1000 }],
    ["the wrong container", { audio: wavPayload(100), mime: "audio/mpeg", durationMs: 1000 }],
    [
      "a page, not audio",
      { audio: new TextEncoder().encode("<html>"), mime: "audio/mpeg", durationMs: 1000 },
    ],
    ["no length", { audio: mp3Payload(), mime: "audio/mpeg", durationMs: Number.NaN }],
    ["a length over a minute", { audio: mp3Payload(), mime: "audio/mpeg", durationMs: 61_000 }],
    [
      "over 10 MiB",
      {
        audio: Object.assign(new Uint8Array(10 * 1024 * 1024 + 1), { 0: 0xff, 1: 0xfb }),
        mime: "audio/mpeg",
        durationMs: 1000,
      },
    ],
  ])("refuses audio with %s", async (_name, reply) => {
    const voice = fakeVoice({ reply: () => reply });
    const { input: given, warnings } = input({ plugins: [voice] });
    const made = await makeVoiceOver(given);
    expect(made.voiceOvers).toEqual([]);
    expect(made.files).toEqual({});
    expect(warnings).toHaveLength(1);
  });

  it("uses a voice-over already in the bundle for the same text, at no cost", async () => {
    const first = await makeVoiceOver(input({ plugins: [fakeVoice()] }).input);
    await mkdir(join(dir, "video", "voice"), { recursive: true });
    for (const [path, content] of Object.entries(first.files)) {
      await writeFile(join(dir, path), content);
    }
    const voice = fakeVoice();
    const again = await makeVoiceOver(input({ plugins: [voice] }).input);
    expect(voice.calls).toEqual([]);
    expect(again.made).toBe(0);
    expect(again.sent).toEqual({ items: 0, characters: 0 });
    expect(again.voiceOvers).toEqual(first.voiceOvers);
    // A changed summary is read again.
    const changed = fakeVoice();
    await makeVoiceOver(
      input({
        plugins: [changed],
        items: [item("pr-1", "Dark mode now follows the time of day."), item("pr-2", INJECTED)],
      }).input,
    );
    expect(changed.calls.map((call) => call.text)).toEqual([
      "Dark mode now follows the time of day.",
    ]);
    // Changed plugin settings (another voice, model or speed) are read again too.
    const resettled = fakeVoice();
    await makeVoiceOver(
      input({
        plugins: [resettled],
        config: config({ settings: { api_key_env: "PEBBLE_OTHER_KEY" } }),
        ctx: ctxWith({ PEBBLE_OTHER_KEY: KEY }),
      }).input,
    );
    expect(resettled.calls).toHaveLength(2);
  });

  it("reuse only (ship): never calls the plugin, uses what the bundle has, and counts nothing", async () => {
    const first = await makeVoiceOver(input({ plugins: [fakeVoice()] }).input);
    await mkdir(join(dir, "video", "voice"), { recursive: true });
    for (const path of Object.keys(first.files).filter((name) => name.includes("pr-1"))) {
      await writeFile(join(dir, path), first.files[path] ?? "");
    }
    const voice = fakeVoice({ usdPerCharacter: 1 });
    const { input: given, warnings } = input({ plugins: [voice], reuseOnly: true });
    const made = await makeVoiceOver(given);
    expect(voice.calls).toEqual([]);
    expect(made.made).toBe(0);
    expect(made.sent).toEqual({ items: 0, characters: 0 });
    expect(made.costUsd).toBe(0);
    expect(made.voiceOvers.map((over) => over.itemId)).toEqual(["pr-1"]);
    expect(warnings).toEqual([expect.stringContaining("1 item has no voice-over in the bundle")]);
    // The estimate pass of a run with a model counts nothing either.
    const estimate = await makeVoiceOver(
      input({
        plugins: [voice],
        reuseOnly: true,
        estimating: true,
        items: [item("pr-1", ""), item("pr-2", "")],
      }).input,
    );
    expect(estimate.sent).toEqual({ items: 0, characters: 0 });
    expect(voice.calls).toEqual([]);
  });

  it("never reads a voice-over through a link", async () => {
    const first = await makeVoiceOver(input({ plugins: [fakeVoice()] }).input);
    const outside = await mkdtemp(join(tmpdir(), "justshipped-voice-outside-"));
    try {
      for (const [path, content] of Object.entries(first.files)) {
        await writeFile(join(outside, path.split("/").pop() ?? ""), content);
      }
      await mkdir(join(dir, "video"), { recursive: true });
      await symlink(outside, join(dir, "video", "voice"));
      const voice = fakeVoice();
      await makeVoiceOver(input({ plugins: [voice] }).input);
      expect(voice.calls).toHaveLength(2);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("dry run: sends nothing and counts what a real run sends, priced when the plugin can", async () => {
    const priced = fakeVoice({ usdPerCharacter: 0.00001 });
    const dry = await makeVoiceOver(input({ plugins: [priced], dryRun: true }).input);
    expect(priced.calls).toEqual([]);
    expect(dry.files).toEqual({});
    expect(dry.sent).toEqual({ items: 2, characters: 39 + 57 });
    expect(dry.costUsd).toBeCloseTo(0.00096);
    const unpriced = await makeVoiceOver(input({ plugins: [fakeVoice()], dryRun: true }).input);
    expect(unpriced.costUsd).toBeNull();
    expect(unpriced.plugin).toBe("pebble-voice");
  });
});
