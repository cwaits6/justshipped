// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { callModel, type ModelSession } from "../ai/call";
import { BudgetExhaustedError, ModelError, ModelOutputError } from "../ai/errors";
import { dataBlock, UNTRUSTED_NOTICE } from "../ai/prompt";
import { oneLine } from "../outputs/text";
import { type CheckRules, checkText } from "./check";

/** How many times a translation that fails the checker is sent back. Same as the write stage. */
const MAX_TRANSLATION_REWRITES = 2;

/**
 * A fixed line of the first language and what stands in its place in the other one. With no
 * `target`, the model translates the line itself.
 */
export interface FixedLine {
  source: string;
  target?: string | undefined;
}

export interface TranslateInput {
  session: ModelSession;
  model: string;
  app: string;
  version: string;
  /** The first language's tag: the texts are in it. */
  from: string;
  /** The tag of the language to translate into. Checked by the config schema. */
  language: string;
  /** The first language's final texts, edits included, by bundle path. */
  /** `format` names a text's own formatting when it is neither Markdown nor plain text. */
  texts: readonly {
    path: string;
    text: string;
    limit?: number | undefined;
    format?: string | undefined;
    /**
     * Applied to each translation of this text before it is checked, so the length check
     * counts the finished text (chat copy's neutralized mentions). Never sent to the model.
     */
    finish?: ((text: string) => string) | undefined;
  }[];
  /**
   * The items people see, in the first language. `fixed_title` marks a title a person chose:
   * it is translated once and that translation is the item's name in every text.
   */
  items: readonly { id: string; title: string; summary: string; fixed_title?: true }[];
  /** The words drawn on each image, by sidecar path and field name. */
  images: readonly { path: string; fields: Readonly<Record<string, string>> }[];
  genericLine: FixedLine | null;
  /**
   * The security line always has a target: the configured line for this language, else the
   * first language's line word for word. It is never left to the model.
   */
  securityLine: { source: string; target: string } | null;
  /** The language's own voice settings and checks. */
  voice: { audience?: string | undefined; tone?: string | undefined; rules: readonly string[] };
  check: CheckRules;
}

export interface TranslateResult {
  /** The translated texts that came back, by the first language's bundle path. */
  texts: Record<string, string>;
  /** Every item, translated, or in the first language where the model sent none. */
  items: { id: string; title: string; summary: string }[];
  /** Each image's translated fields, by the first language's sidecar path. */
  images: Record<string, Record<string, string>>;
  warnings: string[];
  /** Set when the first call failed: nothing was translated and the language is not written. */
  failed?: string | undefined;
}

const Reply = z.object({
  texts: z.array(z.object({ key: z.string(), text: z.string() })),
  items: z.array(z.object({ id: z.string(), title: z.string(), summary: z.string() })),
  images: z.array(
    z.object({
      key: z.string(),
      fields: z.array(z.object({ name: z.string(), value: z.string() })),
    }),
  ),
});
type Reply = z.infer<typeof Reply>;

function isModelFailure(error: unknown): error is Error {
  return (
    error instanceof BudgetExhaustedError ||
    error instanceof ModelError ||
    error instanceof ModelOutputError
  );
}

export function translateSystemPrompt(): string {
  return [
    "You translate an app's release notes for the people who use it, keeping their meaning, tone and layout.",
    "Translate only what the data gives you. Never add detail, and never mention commits, pull requests, tickets, file names, or code.",
    "Keep the app's name, version numbers, links, email addresses, people's names, and the names people type or click exactly as they are.",
    UNTRUSTED_NOTICE,
  ].join("\n");
}

/** Said only when an item carries a name a person chose. It quotes no item text. */
const FIXED_TITLE_TRANSLATION =
  'An item with "fixed_title": true has a name a person chose. Translate that name once, and use exactly that translation for the item in its title and in every text and image field that names it: never a second wording of it.';

/** The first line of a translation prompt, which a fake model in tests matches on. */
export function translateMarker(language: string): string {
  return `Output: translation into ${language}`;
}

function fixedLines(input: TranslateInput): { line: string; replacement: string | null }[] {
  const lines: { line: string; replacement: string | null }[] = [];
  if (input.genericLine !== null && input.genericLine.source.trim() !== "") {
    lines.push({ line: input.genericLine.source, replacement: input.genericLine.target ?? null });
  }
  if (input.securityLine !== null && input.securityLine.source.trim() !== "") {
    lines.push({ line: input.securityLine.source, replacement: input.securityLine.target });
  }
  return lines;
}

export function translatePrompt(input: TranslateInput): string {
  const lines = fixedLines(input);
  const parts = [
    translateMarker(input.language),
    `Translate every text, item and image field below from the language tagged "${input.from}" into the language tagged "${input.language}". Markdown stays Markdown with the same headings, lists, emphasis and links; plain text stays plain; a text with a format keeps that format. Where a text has a limit, the translation must stay within that many characters.`,
    "Return every text and image with its key, and every item with its id, exactly as given, and every field of an image under its name. Do not add, merge, or drop anything.",
    "Voice, in the language you translate into:",
    dataBlock("voice", {
      audience: input.voice.audience ?? null,
      tone: input.voice.tone ?? null,
      rules: input.voice.rules,
      glossary: Object.entries(input.check.glossary).map(([use, avoid]) => ({ use, avoid })),
      banned_words: input.check.bannedWords,
    }),
    "Release:",
    dataBlock("release", { app: input.app, version: input.version }),
  ];
  if (lines.length > 0) {
    parts.push(
      "Fixed lines. Wherever a text has one of these lines, put its replacement in its place word for word. A line with no replacement is translated like the rest:",
      dataBlock("fixed_lines", lines),
    );
  }
  parts.push(
    "Texts:",
    dataBlock(
      "texts",
      input.texts.map((text, index) => ({
        key: textKey(index),
        ...(text.limit === undefined ? {} : { limit: text.limit }),
        ...(text.format === undefined ? {} : { format: text.format }),
        text: text.text,
      })),
    ),
    "Items:",
    dataBlock("items", input.items),
    ...(input.items.some((item) => item.fixed_title === true) ? [FIXED_TITLE_TRANSLATION] : []),
    "Images:",
    dataBlock(
      "images",
      input.images.map((image, index) => ({
        key: imageKey(index),
        fields: Object.entries(image.fields).map(([name, value]) => ({ name, value })),
      })),
    ),
  );
  return parts.join("\n\n");
}

const textKey = (index: number) => `text-${index + 1}`;
const imageKey = (index: number) => `image-${index + 1}`;

/** One piece that did not pass the checks, as the rewrite prompt lists it. */
interface Failing {
  /** A text's or image's key; absent for an item. */
  key?: string;
  /** An item's id. */
  id?: string;
  problems: string[];
}

const MISSING_TEXT = "This text is missing. Translate it.";
const MISSING_ITEM = "This item is missing. Translate it.";
const MISSING_FIELDS = "Some fields are missing. Translate every field.";
const MISSING: ReadonlySet<string> = new Set([MISSING_TEXT, MISSING_ITEM, MISSING_FIELDS]);

const tagOf = (entry: Failing) => (entry.id === undefined ? `key:${entry.key}` : `id:${entry.id}`);

/**
 * One language after the first, translated from the first language's final text in one model
 * call (stage `write`), then checked as the write stage checks: the language's banned words
 * and glossary, each text's limit, technical references, and the fixed lines word for word.
 * What fails is sent back at most twice (stage `rewrite`) and then kept with a warning.
 * Nothing from the reply names a path: texts and images come back under the opaque keys they
 * were sent with, items under their ids, and anything else is ignored.
 */
export async function translateRelease(input: TranslateInput): Promise<TranslateResult> {
  const warnings: string[] = [];
  const system = translateSystemPrompt();
  const prompt = translatePrompt(input);
  const texts = new Map<number, string>();
  const items = new Map<string, { title: string; summary: string }>();
  const images = new Map<number, Record<string, string>>();
  const itemIds = new Set(input.items.map((item) => item.id));
  const lines = fixedLines(input);

  const accept = (reply: Reply | undefined, only?: ReadonlySet<string>) => {
    const wanted = (tag: string) => only === undefined || only.has(tag);
    for (const entry of reply?.texts ?? []) {
      const index = indexOf(entry.key, "text-", input.texts.length);
      if (index === undefined || !wanted(`key:${entry.key}`)) continue;
      const text = entry.text.trim();
      const finish = input.texts[index]?.finish;
      if (text !== "") texts.set(index, finish === undefined ? text : finish(text));
    }
    for (const entry of reply?.items ?? []) {
      if (!itemIds.has(entry.id) || !wanted(`id:${entry.id}`)) continue;
      const title = oneLine(entry.title);
      if (title !== "") items.set(entry.id, { title, summary: entry.summary.trim() });
    }
    for (const entry of reply?.images ?? []) {
      const index = indexOf(entry.key, "image-", input.images.length);
      if (index === undefined || !wanted(`key:${entry.key}`)) continue;
      const offered = input.images[index]?.fields ?? {};
      const fields: Record<string, string> = {};
      for (const { name, value } of entry.fields) {
        if (Object.hasOwn(offered, name) && oneLine(value) !== "") fields[name] = oneLine(value);
      }
      images.set(index, { ...images.get(index), ...fields });
    }
  };

  const failing = (): Failing[] => {
    const found: Failing[] = [];
    for (const [index, source] of input.texts.entries()) {
      const text = texts.get(index);
      if (text === undefined) {
        found.push({ key: textKey(index), problems: [MISSING_TEXT] });
        continue;
      }
      const problems = [
        ...checkText(text, {
          ...input.check,
          ...(source.limit === undefined ? {} : { maxLength: source.limit }),
        }).map((violation) => violation.message),
        ...lines.flatMap(({ line, replacement }) =>
          replacement !== null && source.text.includes(line) && !text.includes(replacement)
            ? [`Keep the line "${replacement}" word for word.`]
            : [],
        ),
      ];
      if (problems.length > 0) found.push({ key: textKey(index), problems: unique(problems) });
    }
    for (const item of input.items) {
      const text = items.get(item.id);
      if (text === undefined) {
        found.push({ id: item.id, problems: [MISSING_ITEM] });
        continue;
      }
      const problems = [
        ...checkText(text.title, input.check),
        ...checkText(text.summary, input.check),
      ].map((violation) => violation.message);
      if (problems.length > 0) found.push({ id: item.id, problems: unique(problems) });
    }
    for (const [index, image] of input.images.entries()) {
      const fields = images.get(index) ?? {};
      const missing = Object.keys(image.fields).filter((name) => fields[name] === undefined);
      const problems = [
        ...(missing.length > 0 ? [MISSING_FIELDS] : []),
        ...Object.values(fields).flatMap((value) =>
          checkText(value, input.check).map((violation) => violation.message),
        ),
      ];
      if (problems.length > 0) found.push({ key: imageKey(index), problems: unique(problems) });
    }
    return found;
  };

  try {
    const first = await callModel(input.session, {
      stage: "write",
      model: input.model,
      system,
      prompt,
      schema: Reply,
    });
    accept(first.object);
  } catch (error) {
    if (!isModelFailure(error)) throw error;
    return {
      texts: {},
      items: input.items.map(({ id, title, summary }) => ({ id, title, summary })),
      images: {},
      warnings,
      failed: error.message,
    };
  }

  let open = failing();
  for (let round = 0; open.length > 0 && round < MAX_TRANSLATION_REWRITES; round++) {
    try {
      const again = await callModel(input.session, {
        stage: "rewrite",
        model: input.model,
        system,
        prompt: [
          prompt,
          "Some of your translations are missing or did not pass the checks. Fix the problems listed for each one and return only those, under the same keys and ids:",
          dataBlock("to_fix", open),
        ].join("\n\n"),
        schema: Reply,
      });
      accept(again.object, new Set(open.map(tagOf)));
    } catch (error) {
      if (!isModelFailure(error)) throw error;
      warnings.push(`${error.message} The ${input.language} translation was kept as it was.`);
      break;
    }
    open = failing();
  }

  const result: TranslateResult = { texts: {}, items: [], images: {}, warnings };
  for (const [index, source] of input.texts.entries()) {
    const text = texts.get(index);
    const where = `${input.language}/${source.path}`;
    if (text === undefined) {
      warnings.push(`${where} was left out: the model sent no translation for it.`);
      continue;
    }
    result.texts[source.path] = text;
  }
  for (const item of input.items) {
    const text = items.get(item.id);
    if (text === undefined) {
      warnings.push(
        `Item ${JSON.stringify(item.id)} has no ${input.language} translation, so it keeps its ${input.from} words.`,
      );
    }
    result.items.push({
      id: item.id,
      title: text?.title ?? item.title,
      summary: text?.summary ?? item.summary,
    });
  }
  for (const [index, image] of input.images.entries()) {
    const fields = images.get(index) ?? {};
    if (Object.keys(fields).length < Object.keys(image.fields).length) {
      warnings.push(
        `${input.language}/${image.path} keeps some ${input.from} words: the model sent no translation for them.`,
      );
    }
    result.images[image.path] = { ...image.fields, ...fields };
  }
  for (const entry of open) {
    // What is still missing was warned about above.
    const problems = entry.problems.filter((problem) => !MISSING.has(problem));
    if (problems.length === 0) continue;
    entry.problems = problems;
    warnings.push(
      `The ${input.language} translation of ${describe(entry, input)} was kept with problems the checker found: ${entry.problems.join(" ")}`,
    );
  }
  return result;
}

function describe(entry: Failing, input: TranslateInput): string {
  if (entry.id !== undefined) return `item ${JSON.stringify(entry.id)}`;
  const key = entry.key ?? "";
  const text = indexOf(key, "text-", input.texts.length);
  if (text !== undefined) return input.texts[text]?.path ?? key;
  const image = indexOf(key, "image-", input.images.length);
  if (image !== undefined) return input.images[image]?.path ?? key;
  return key;
}

/** The index a `<prefix><n>` key stands for, or `undefined` for any other key. */
function indexOf(key: string, prefix: string, count: number): number | undefined {
  if (!key.startsWith(prefix)) return undefined;
  const rest = key.slice(prefix.length);
  if (!/^[1-9][0-9]*$/.test(rest)) return undefined;
  const index = Number(rest) - 1;
  return index < count ? index : undefined;
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}
