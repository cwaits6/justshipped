// SPDX-License-Identifier: Apache-2.0
import type { Config, Item, Override, RenderJob } from "@justshipped/sdk";
import { type ModelSession, recordModelFailure } from "../ai/call";
import { ModelError } from "../ai/errors";
import { applyTextOverrides, localizedPath } from "../bundle";
import { cardAltText } from "../outputs/alt-text";
import { type ChatPlatform, finishChat } from "../outputs/chat";
import { renderAtom, renderWhatsNewJson } from "../outputs/feed";
import { CHAT_LIMITS, limitFor, STORE_LIMITS } from "../outputs/limits";
import { translateRelease } from "../write/translate";
import { feedEntries } from "./feed";
import type { PlannedImage } from "./visuals";

const CHANGELOG = "changelog.md";
const FEED_JSON = "whats-new.json";
const FEED_ATOM = "feed.xml";
const SOCIAL = /^social\/([a-z0-9][a-z0-9_-]*)\.md$/;
/** The prose files a language after the first gets, translated from the first language's. */
const PROSE =
  /^(?:changelog\.md|post\.md|email\.md|store\/(?:app-store|play)\.txt|social\/[a-z0-9][a-z0-9_-]*\.md|chat\/(?:slack|discord)\.md)$/;
const CHAT = /^chat\/(slack|discord)\.md$/;
/** The words an image draws that are translated; the version, app name and layout stay. */
const IMAGE_WORDS = ["title", "summary", "item1", "item2", "item3"] as const;

/** One language after the first, as this run wrote it. */
export interface WrittenLanguage {
  language: string;
  /** Every item shown in the first language, with its words in this one. */
  items: { id: string; title: string; summary: string }[];
  /** Its images, under `<tag>/images/`, each drawn from its own sidecar. */
  images: PlannedImage[];
}

export interface LanguagesInput {
  config: Config;
  /**
   * The write model's session while it can be asked. Left out for a rules-only run:
   * nothing is translated.
   */
  session?: (() => ModelSession | undefined) | undefined;
  model: string;
  app: string;
  version: string;
  generatedAt: string;
  /** The first language's files as they will be written: a person's edits are in them. */
  texts: Readonly<Record<string, string>>;
  /** The items the first language shows. */
  items: readonly Item[];
  /** The first language's images that were made. */
  images: readonly PlannedImage[];
  genericLine: string | null;
  securityLine: string | null;
  overrides: readonly Override[];
  /** The bundle folder, and the folder of every bundle, for the feed. */
  dir: string;
  bundleDir: string;
  warn: (message: string) => void;
}

export interface LanguagesResult {
  languages: WrittenLanguage[];
  /** The files of every language after the first as written, a person's edits in place. */
  files: Record<string, string>;
  /** Those files as this run made them, before a person's edits. */
  generated: Record<string, string>;
  kept: string[];
}

/**
 * Every language in `outputs.languages` after the first, each translated from the first
 * language's final text (a person's edits included) in one model call, checked with that
 * language's rules, and written under `<tag>/`. Feeds are rendered from the translated items.
 * A file a person edited in a language is kept and not asked for again. Without a model,
 * or when the model fails for a language, that language is not written, with a warning.
 */
export async function writeLanguages(input: LanguagesInput): Promise<LanguagesResult> {
  const { config } = input;
  const all = config.outputs.languages;
  const [first, ...others] = all;
  const result: LanguagesResult = { languages: [], files: {}, generated: {}, kept: [] };
  if (first === undefined || others.length === 0) return result;
  if (input.session === undefined) {
    input.warn(
      `Only ${first} was written: ${others.join(", ")} ${others.length === 1 ? "is" : "are"} translated by a model, and this run has none.`,
    );
    return result;
  }
  const prose = Object.keys(input.texts)
    .filter((path) => PROSE.test(path))
    .sort();
  const sources = input.images.flatMap((image) => {
    const sidecar = parseSidecar(input.texts[image.sidecarPath]);
    return sidecar === undefined ? [] : [{ image, sidecar }];
  });

  for (const language of others) {
    const at = (path: string) => localizedPath(path, language, all);
    // A file a person edited in this language stays as they left it: it is not asked for.
    const edited = new Set(
      applyTextOverrides(
        input.dir,
        Object.fromEntries(
          [...prose, ...sources.map(({ image }) => image.sidecarPath)].map((path) => [
            at(path),
            "",
          ]),
        ),
        input.overrides,
      ).kept,
    );
    const session = input.session?.();
    if (session === undefined) {
      input.warn(
        `The ${language} files were not written: the model could not be asked (the token cap was reached, or an earlier call failed).`,
      );
      continue;
    }
    const lines = Object.hasOwn(config.rules.lines ?? {}, language)
      ? config.rules.lines?.[language]
      : undefined;
    const checks = Object.hasOwn(config.voice.languages ?? {}, language)
      ? config.voice.languages?.[language]
      : undefined;
    const translated = await translateRelease({
      session,
      model: input.model,
      app: input.app,
      version: input.version,
      from: first,
      language,
      texts: prose
        .filter((path) => !edited.has(at(path)))
        .map((path) => ({
          path,
          text: input.texts[path] as string,
          limit: limitOf(path),
          ...formatOf(path),
          ...finishOf(path),
        })),
      items: input.items.map(({ id, title, summary, overridden }) => ({
        id,
        title,
        summary,
        ...(overridden?.includes("title") ? { fixed_title: true as const } : {}),
      })),
      images: sources
        .filter(({ image }) => !edited.has(at(image.sidecarPath)))
        .map(({ image, sidecar }) => ({ path: image.sidecarPath, fields: wordsOf(sidecar) }))
        .filter((image) => Object.keys(image.fields).length > 0),
      genericLine:
        input.genericLine === null ? null : { source: input.genericLine, target: lines?.generic },
      // Never the model's: the configured line, else the first language's word for word.
      securityLine:
        input.securityLine === null
          ? null
          : { source: input.securityLine, target: lines?.security ?? input.securityLine },
      voice: { audience: config.app.audience, tone: config.voice.tone, rules: config.voice.rules },
      check: {
        bannedWords: [...config.voice.banned_words, ...(checks?.banned_words ?? [])],
        glossary: { ...config.voice.glossary, ...(checks?.glossary ?? {}) },
        allowTokens: [input.app],
      },
    });
    for (const warning of translated.warnings) input.warn(warning);
    if (translated.failed !== undefined) {
      // A session that only estimates counted the call: nothing failed, so nothing to say.
      if (session.estimate === undefined) {
        input.warn(`The ${language} files were not written: ${translated.failed}`);
      }
      continue;
    }
    // A reply that fits the schema but holds no usable text is a failed call like any other:
    // no changelog, or, when a person's edit stands in for the changelog, none of the files
    // that were asked for.
    const asked = prose.filter((path) => !edited.has(at(path)));
    const missing = edited.has(at(CHANGELOG))
      ? asked.length > 0 && !asked.some((path) => Object.hasOwn(translated.texts, path))
        ? "text"
        : undefined
      : Object.hasOwn(translated.texts, CHANGELOG)
        ? undefined
        : "changelog";
    if (missing !== undefined) {
      recordModelFailure(
        session,
        "write",
        new ModelError(
          `Model plugin "${session.plugin.id}" returned no ${language} ${missing} after the rewrites.`,
        ),
      );
      input.warn(`The ${language} files were not written: the model sent no ${missing} for it.`);
      continue;
    }

    const generated: Record<string, string> = {};
    for (const path of prose) {
      // An edited file stands in with the first language's text: its edit replaces it below.
      const text = edited.has(at(path)) ? input.texts[path] : translated.texts[path];
      if (text !== undefined) generated[at(path)] = text;
    }
    const kinds = new Map(input.items.map((item) => [item.id, item]));
    const items = translated.items;
    const { json, rss } = config.outputs.feed;
    if (json || rss) {
      const entries = await feedEntries(
        input.bundleDir,
        input.dir,
        {
          app: input.app,
          version: input.version,
          generatedAt: input.generatedAt,
          items: items.flatMap((item) => {
            const known = kinds.get(item.id);
            return known === undefined ? [] : [{ ...known, ...item }];
          }),
        },
        { site: config.app.site, language, areas: config.app.areas },
      );
      if (json) generated[at(FEED_JSON)] = renderWhatsNewJson(entries);
      if (rss)
        generated[at(FEED_ATOM)] = renderAtom(entries, { app: input.app, site: config.app.site });
    }
    const images: PlannedImage[] = [];
    for (const { image, sidecar } of sources) {
      const fields = { ...sidecar.fields, ...(translated.images[image.sidecarPath] ?? {}) };
      // One design per language: the one in use in the first language, in this one's words.
      const { variation: _variation, variations: _variations, ...rest } = sidecar.raw;
      // The rules alt is written again from the translated words; "" (alt text off) and a
      // person's own alt are kept as they are.
      const alt = rest.alt;
      if (typeof alt === "string" && alt !== "" && alt === cardAltText(sidecar.fields)) {
        rest.alt = cardAltText(fields);
      }
      generated[at(image.sidecarPath)] = `${JSON.stringify({ ...rest, fields }, null, 2)}\n`;
      const job: RenderJob = { ...sidecar.job, fields };
      images.push({
        ...image,
        path: at(image.path),
        sidecarPath: at(image.sidecarPath),
        job,
        variations: [],
      });
    }
    const applied = applyTextOverrides(input.dir, generated, input.overrides);
    Object.assign(result.files, applied.files);
    Object.assign(result.generated, generated);
    result.kept.push(...applied.kept);
    result.languages.push({ language, items, images });
  }
  return result;
}

/** A social post's, a store's or a chat app's length limit, from the one table of limits. */
function limitOf(path: string): number | undefined {
  if (path === "store/app-store.txt") return STORE_LIMITS.app_store;
  if (path === "store/play.txt") return STORE_LIMITS.play;
  const chat = CHAT.exec(path)?.[1] as ChatPlatform | undefined;
  if (chat !== undefined) return CHAT_LIMITS[chat];
  const channel = SOCIAL.exec(path)?.[1];
  return channel === undefined ? undefined : limitFor(channel);
}

/**
 * For a chat text, what makes each translation safe to paste before it is checked: a
 * translator may drop what kept a mention from working, and the check counts what is added.
 */
function finishOf(path: string): { finish?: (text: string) => string } {
  const chat = CHAT.exec(path)?.[1] as ChatPlatform | undefined;
  return chat === undefined ? {} : { finish: (text) => finishChat(chat, text) };
}

/** The formatting a chat text keeps, which is not Markdown's. */
function formatOf(path: string): { format?: string } {
  const chat = CHAT.exec(path)?.[1];
  if (chat === "slack") {
    return {
      format:
        "Slack message text: keep *bold* with single asterisks, the • list marks and bare URLs exactly as they are; no Markdown links or headings.",
    };
  }
  if (chat === "discord") return { format: "Discord Markdown." };
  return {};
}

interface ReadSidecar {
  raw: Record<string, unknown>;
  fields: Record<string, string>;
  job: RenderJob;
}

/** The first language's sidecar as written, or `undefined` when it is not a render job. */
function parseSidecar(text: string | undefined): ReadSidecar | undefined {
  if (text === undefined) return undefined;
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const { template, fields, width, height } = raw;
    if (typeof template !== "string" || typeof width !== "number" || typeof height !== "number") {
      return undefined;
    }
    if (typeof fields !== "object" || fields === null || Array.isArray(fields)) return undefined;
    const strings: Record<string, string> = {};
    for (const [name, value] of Object.entries(fields)) {
      if (typeof value !== "string") return undefined;
      strings[name] = value;
    }
    return { raw, fields: strings, job: { template, fields: strings, width, height } };
  } catch {
    return undefined;
  }
}

/** The fields of a sidecar that hold words to translate. */
function wordsOf(sidecar: ReadSidecar): Record<string, string> {
  const words: Record<string, string> = {};
  for (const name of IMAGE_WORDS) {
    const value = sidecar.fields[name];
    if (value !== undefined && value.trim() !== "") words[name] = value;
  }
  return words;
}
