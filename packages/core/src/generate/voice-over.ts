// SPDX-License-Identifier: Apache-2.0
// Voice-over: each item's summary (its title when it has none) read aloud by a `voice` plugin and laid under the item's part
// of each clip. Off unless `outputs.video.voice_over` names a plugin. The summary is collected
// or model-written text: it is sent only as the plugin's speech input and never forms a path
// or an argument. The audio it answers is untrusted bytes: its container, size and length are
// checked, and it is saved at `video/voice/<slug>.<mp3|wav>`, the slug made from the item id.
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import type { Change, Config, Ctx, Item, VoicePlugin } from "@justshipped/sdk";
import { z } from "zod";
import { redactCause, redactText } from "../ai/errors";
import { linkOnBundlePath, safeJoin } from "../bundle";
import { envSettings, secretEnvNames } from "../readiness/readiness";

export type VoiceFormat = "mp3" | "wav";

export const VOICE_DIR = "video/voice";
/** Where a voice-over may be: `video/voice/<slug>.mp3|wav`, the slug made from an item id. */
export const VOICE_PATH = /^video\/voice\/[a-z0-9][a-z0-9-]{0,63}\.(?:mp3|wav)$/;
/** The most bytes one voice-over may be. */
export const MAX_VOICE_BYTES = 10 * 1024 * 1024;
/** The longest one voice-over may last, as the video plugin allows. */
export const MAX_VOICE_MS = 60_000;
/** The shortest part of a clip a voice-over is laid under. */
export const MIN_VOICE_MS = 500;
/** The largest voice-over the bundle branch carries; a larger one stays off the branch. */
export const MAX_BRANCH_VOICE_BYTES = 2 * 1024 * 1024;
/** The most voice-over bytes one bundle carries on the bundle branch. */
export const MAX_BRANCH_VOICES_BYTES = 16 * 1024 * 1024;
/** About how many characters are read aloud in a second: how much text fits a part of a clip. */
export const CHARS_PER_SECOND = 15;

const MIME: Readonly<Record<VoiceFormat, string>> = { mp3: "audio/mpeg", wav: "audio/wav" };

/** What is kept beside a voice-over: what it reads and how, so it is used again only for that. */
const VoiceSidecar = z.object({
  text: z.string(),
  language: z.string(),
  plugin: z.string(),
  format: z.enum(["mp3", "wav"]),
  /** A sha256 of the plugin's checked settings (voice, model, speed; keys only by env var name). */
  settings: z.string(),
  durationMs: z.number().int().min(1).max(MAX_VOICE_MS),
  model: z.string(),
});
type VoiceSidecar = z.infer<typeof VoiceSidecar>;

/** An MP3: an ID3 tag or an MPEG audio frame's sync bits first. */
export function isMp3(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  return bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0;
}

/** A WAV: `RIFF`, a length, then `WAVE`. */
export function isWav(bytes: Uint8Array): boolean {
  const ascii = (from: number, text: string) =>
    [...text].every((character, index) => bytes[from + index] === character.charCodeAt(0));
  return bytes.length >= 12 && ascii(0, "RIFF") && ascii(8, "WAVE");
}

/** Whether `bytes` are audio in `format`'s container. */
export function isVoiceAudio(bytes: Uint8Array, format: VoiceFormat): boolean {
  return format === "mp3" ? isMp3(bytes) : isWav(bytes);
}

/** The container a voice-over path names, from its checked extension. */
export function voiceFormatOf(path: string): VoiceFormat | undefined {
  if (!VOICE_PATH.test(path)) return undefined;
  return path.endsWith(".wav") ? "wav" : "mp3";
}

/**
 * The text read aloud for a summary: control characters and runs of space made one space, and
 * a text longer than `max` characters cut at the last sentence end within it, else the last
 * space, else at `max`.
 */
export function voiceText(summary: string, max: number): string {
  const visible = [...summary]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 0x20 || code === 0x7f ? " " : character;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  const characters = [...visible];
  if (characters.length <= max) return visible;
  const head = characters.slice(0, max).join("");
  let stop = -1;
  for (const end of head.matchAll(/[.!?。！？]["'”’)]?(?=\s|$)/gu)) {
    stop = (end.index ?? 0) + end[0].length;
  }
  if (stop > 0) return head.slice(0, stop).trim();
  // A cut that falls just before a space already ends on a whole word.
  if (characters[max] === " ") return head.trim();
  const space = head.lastIndexOf(" ");
  return (space > 0 ? head.slice(0, space) : head).trim();
}

/** The most characters of an item's text sent for a part of the clip `segmentMs` long. */
export function charactersFor(config: Config, segmentMs: number): number {
  const entry = config.outputs.video.voice_over;
  const max = entry?.max_characters ?? 300;
  if (entry?.fit === "lengthen") return max;
  return Math.max(1, Math.min(max, Math.floor((segmentMs / 1000) * CHARS_PER_SECOND)));
}

/** Loads a voice plugin that is not first-party by the name the config gives it. */
export type LoadVoicePlugin = (name: string) => Promise<VoicePlugin | undefined>;

export type SelectedVoice = { plugin: VoicePlugin; settings: unknown } | { problem: string };

/**
 * The voice plugin `outputs.video.voice_over` names with its checked settings, or why there
 * is none, or `undefined` when voice-over is off. A first-party plugin by id first, then one
 * `load` finds (an npm package).
 */
export async function selectVoicePlugin(
  config: Config,
  plugins: readonly VoicePlugin[],
  load?: LoadVoicePlugin,
): Promise<SelectedVoice | undefined> {
  const entry = config.outputs.video.voice_over;
  if (entry === undefined) return undefined;
  const unavailable = (why: string) => ({
    problem: `outputs.video.voice_over names the voice plugin ${JSON.stringify(entry.plugin)}, which ${why}, so the clips are made without voice-over.`,
  });
  let plugin = plugins.find((candidate) => candidate.id === entry.plugin);
  if (plugin === undefined && load !== undefined) {
    try {
      plugin = await load(entry.plugin);
    } catch (error) {
      return unavailable(`could not be loaded (${redactText(messageOf(error))})`);
    }
  }
  if (plugin === undefined || plugin.kind !== "voice" || typeof plugin.speak !== "function") {
    return unavailable("is not available");
  }
  // A plugin's schema may throw from a refinement: that is settings it refuses, not a failed run.
  let parsed: ReturnType<VoicePlugin["settings"]["safeParse"]>;
  try {
    parsed = plugin.settings.safeParse(entry.settings);
  } catch {
    return {
      problem:
        "outputs.video.voice_over.settings could not be checked by the voice plugin, so the clips are made without voice-over.",
    };
  }
  if (!parsed.success) {
    const where = parsed.error.issues
      .map((issue) => `outputs.video.voice_over.settings.${issue.path.join(".") || "(settings)"}`)
      .join(", ");
    return { problem: `${where} is not valid, so the clips are made without voice-over.` };
  }
  return { plugin, settings: parsed.data };
}

/** The voice-over files of each item: a slug of its id, never of any text. */
export function voicePaths(
  items: readonly Item[],
  format: VoiceFormat,
): Map<string, { audio: string; sidecar: string }> {
  const paths = new Map<string, { audio: string; sidecar: string }>();
  const taken = new Set<string>();
  for (const item of items) {
    const stem =
      item.id
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 58)
        .replace(/-+$/, "") || "item";
    let slug = stem;
    for (let n = 2; taken.has(slug); n++) slug = `${stem}-${n}`;
    const audio = `${VOICE_DIR}/${slug}.${format}`;
    if (!VOICE_PATH.test(audio)) continue;
    taken.add(slug);
    paths.set(item.id, { audio, sidecar: `${VOICE_DIR}/${slug}.json` });
  }
  return paths;
}

/** An item's voice-over for the clip planner. */
export interface VoiceOver {
  itemId: string;
  /** `video/voice/<slug>.mp3|wav`. */
  path: string;
  durationMs: number;
}

export interface MakeVoiceOverInput {
  config: Config;
  /** The items the clips show, with each one's part of the clip in milliseconds. */
  items: readonly Item[];
  segments: ReadonlyMap<string, number>;
  /** The release's changes: an item holding a security, embargoed or excluded one is never sent. */
  changes: readonly Pick<Change, "id" | "classification">[];
  /** The language tag of the items' text. */
  language: string;
  plugins: readonly VoicePlugin[];
  load?: LoadVoicePlugin | undefined;
  /** The bundle folder: a voice-over already there for the same text is used again, at no cost. */
  dir: string;
  ctx: Ctx;
  /** Nothing is sent: only voice-overs already made are used, and what would be sent is counted. */
  dryRun: boolean;
  /**
   * The estimate of a run with a model, whose summaries are not written yet: an item without
   * one is counted at the most it may send, as the real run reads the summary the model
   * writes, and no earlier voice-over stands in for it.
   */
  estimating?: boolean | undefined;
  /**
   * Nothing is sent and nothing counted: only voice-overs already made are used, and the items
   * left without one are told of in one warning. `ship` generates this way.
   */
  reuseOnly?: boolean | undefined;
  warn: (message: string) => void;
}

export interface MadeVoiceOver {
  /** Audio and sidecar files by bundle path: new and earlier ones, to write with the bundle. */
  files: Record<string, string | Uint8Array<ArrayBuffer>>;
  voiceOvers: VoiceOver[];
  /** Voice-overs made by this run. */
  made: number;
  /** The plugin, when one is configured and usable. */
  plugin?: string | undefined;
  /** What a run sends (counted on a dry run, sent on a real one): items and characters. */
  sent: { items: number; characters: number };
  /** The plugin's price for `sent`, `null` when it gives none. */
  costUsd: number | null;
}

/** Whether an item may be read aloud: none of its changes is security, embargoed or excluded. */
function mayBeSent(item: Item, changes: ReadonlyMap<string, Pick<Change, "classification">>) {
  return item.changeIds.every((id) => {
    const c = changes.get(id)?.classification;
    return c !== undefined && !c.security && !c.embargoed && !c.excluded;
  });
}

/**
 * One voice-over per item the clips show. A voice-over already in the bundle for the same text,
 * language, plugin, format and plugin settings is used again; the first failed call stops the
 * rest with one warning; an item with a security, embargoed or excluded change is never sent.
 * Nothing happens when voice-over is off.
 */
export async function makeVoiceOver(input: MakeVoiceOverInput): Promise<MadeVoiceOver> {
  const result: MadeVoiceOver = {
    files: {},
    voiceOvers: [],
    made: 0,
    sent: { items: 0, characters: 0 },
    costUsd: null,
  };
  const entry = input.config.outputs.video.voice_over;
  if (entry === undefined || !input.config.outputs.video.enabled) return result;
  const selected = await selectVoicePlugin(input.config, input.plugins, input.load);
  if (selected === undefined) return result;
  if ("problem" in selected) {
    input.warn(selected.problem);
    return result;
  }
  result.plugin = selected.plugin.id;
  const format = entry.format;
  const changes = new Map(input.changes.map((change) => [change.id, change]));
  const shown = input.items.filter((item) => input.segments.has(item.id));
  const paths = voicePaths(shown, format);
  const settingsPrint = settingsFingerprint(selected.settings);
  const reuseOnly = input.reuseOnly === true;
  let stopped = false;
  let unmade = 0;
  for (const item of shown) {
    const where = paths.get(item.id);
    if (where === undefined || !mayBeSent(item, changes)) continue;
    const most = charactersFor(input.config, input.segments.get(item.id) ?? 0);
    if (input.estimating === true && item.summary.trim() === "") {
      if (!reuseOnly) {
        result.sent.items++;
        result.sent.characters += most;
      }
      continue;
    }
    // A rules-only run writes no summary: then the item's title is read.
    const spoken = item.summary.trim() === "" ? item.title : item.summary;
    const text = voiceText(spoken, most);
    if (text === "") continue;
    const want = {
      text,
      language: input.language,
      plugin: selected.plugin.id,
      format,
      settings: settingsPrint,
    };
    const earlier = await readEarlier(input.dir, where, want);
    if (earlier !== undefined) {
      result.files[where.audio] = earlier.audio;
      result.files[where.sidecar] = earlier.sidecarText;
      result.voiceOvers.push({
        itemId: item.id,
        path: where.audio,
        durationMs: earlier.sidecar.durationMs,
      });
      continue;
    }
    if (reuseOnly) {
      unmade++;
      continue;
    }
    if (stopped) continue;
    result.sent.items++;
    result.sent.characters += [...text].length;
    if (input.dryRun) continue;
    try {
      const spoken = await selected.plugin.speak(
        input.ctx,
        { text, language: input.language, format },
        selected.settings as never,
      );
      const audio = checkedAudio(spoken, format);
      const sidecar: VoiceSidecar = {
        ...want,
        durationMs: audio.durationMs,
        model: typeof spoken.model === "string" ? spoken.model.slice(0, 200) : "",
      };
      result.made++;
      result.files[where.audio] = audio.bytes;
      result.files[where.sidecar] = `${JSON.stringify(sidecar, null, 2)}\n`;
      result.voiceOvers.push({ itemId: item.id, path: where.audio, durationMs: audio.durationMs });
    } catch (error) {
      stopped = true;
      input.warn(
        `A voice-over was not made, so no more were asked for and the clips go without the rest: ${redactCause(messageOf(error), secretValues(input.config, selected.settings, input.ctx))}`,
      );
    }
  }
  if (unmade > 0) {
    input.warn(
      `${unmade} ${unmade === 1 ? "item has" : "items have"} no voice-over in the bundle, and this run never asks the voice plugin for one, so the clips go without ${unmade === 1 ? "it" : "them"}. Run preview or generate before ship to make them.`,
    );
  }
  // A plugin's price that throws is no price: the audio already made is still written. Nothing
  // sent costs nothing.
  let price: unknown;
  try {
    price =
      selected.plugin.estimateUsd === undefined
        ? undefined
        : result.sent.characters === 0
          ? 0
          : selected.plugin.estimateUsd(result.sent.characters, selected.settings as never);
  } catch {
    price = undefined;
  }
  result.costUsd = typeof price === "number" && Number.isFinite(price) && price >= 0 ? price : null;
  return result;
}

/** The plugin's audio, checked: the asked container, its MIME type, its size and its length. */
function checkedAudio(
  spoken: { audio: unknown; mime: unknown; durationMs: unknown },
  format: VoiceFormat,
): { bytes: Uint8Array<ArrayBuffer>; durationMs: number } {
  if (!(spoken.audio instanceof Uint8Array)) throw new Error("the voice plugin returned no audio");
  if (spoken.audio.length > MAX_VOICE_BYTES) {
    throw new Error("the voice plugin returned audio over 10 MiB");
  }
  if (spoken.mime !== MIME[format] || !isVoiceAudio(spoken.audio, format)) {
    throw new Error(`the voice plugin did not answer with ${format} audio`);
  }
  const ms = spoken.durationMs;
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 1 || ms > MAX_VOICE_MS) {
    throw new Error("the voice plugin gave no length from 1 ms to 60 s for its audio");
  }
  return { bytes: new Uint8Array(spoken.audio), durationMs: Math.round(ms) };
}

/**
 * The plugin's checked settings as a sha256, keys in order: a changed voice, model or speed is
 * read again. Settings hold secrets only by env var name, so no secret value is hashed.
 */
function settingsFingerprint(settings: unknown): string {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([key, child]) => [key, sorted(child)]),
          )
        : value;
  return createHash("sha256")
    .update(JSON.stringify(sorted(settings) ?? null))
    .digest("hex");
}

/** A voice-over already in the bundle for exactly `want`, or `undefined`. */
async function readEarlier(
  dir: string,
  where: { audio: string; sidecar: string },
  want: Omit<VoiceSidecar, "durationMs" | "model">,
): Promise<
  { audio: Uint8Array<ArrayBuffer>; sidecar: VoiceSidecar; sidecarText: string } | undefined
> {
  const raw = await readVoiceFile(dir, where.sidecar, 64 * 1024);
  if (raw === undefined) return undefined;
  const sidecarText = new TextDecoder().decode(raw);
  let sidecar: VoiceSidecar;
  try {
    const parsed = VoiceSidecar.safeParse(JSON.parse(sidecarText));
    if (!parsed.success) return undefined;
    sidecar = parsed.data;
  } catch {
    return undefined;
  }
  const same =
    sidecar.text === want.text &&
    sidecar.language === want.language &&
    sidecar.plugin === want.plugin &&
    sidecar.format === want.format &&
    sidecar.settings === want.settings;
  if (!same) return undefined;
  const audio = await readVoiceFile(dir, where.audio);
  if (audio === undefined || !isVoiceAudio(audio, want.format)) return undefined;
  return { audio: new Uint8Array(audio), sidecar, sidecarText };
}

/**
 * A voice-over file's bytes from the bundle, or `undefined` when it is missing, larger than
 * `maxBytes`, reached through a link or not where voice-overs go.
 */
export async function readVoiceFile(
  dir: string,
  rel: string,
  maxBytes = MAX_VOICE_BYTES,
): Promise<Uint8Array | undefined> {
  const audio = VOICE_PATH.test(rel);
  const sidecar = /^video\/voice\/[a-z0-9][a-z0-9-]{0,63}\.json$/.test(rel);
  if (!audio && !sidecar) return undefined;
  try {
    if (await linkOnBundlePath(dir, rel)) return undefined;
    const at = safeJoin(dir, rel);
    const stat = await lstat(at);
    if (!stat.isFile() || stat.size > maxBytes) return undefined;
    return new Uint8Array(await readFile(at));
  } catch {
    return undefined;
  }
}

/**
 * The values of the secrets the config and the plugin's checked settings (a defaulted
 * `*_env` among them) name, so a plugin's error text can be cut of them.
 */
function secretValues(config: Config, settings: unknown, ctx: Ctx): string[] {
  const names = new Set([...secretEnvNames(config), ...envSettings(settings)]);
  return [...names].flatMap((name) => ctx.env(name) || []);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
