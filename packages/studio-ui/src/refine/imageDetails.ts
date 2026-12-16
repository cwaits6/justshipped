// SPDX-License-Identifier: Apache-2.0
// The small file beside each image records how it was drawn: the template, its words, and the
// designs it was offered in. These helpers read it in plain terms for the image editor.

const LABELS: Record<string, string> = {
  title: "Headline",
  headline: "Headline",
  summary: "Supporting line",
  subtitle: "Supporting line",
  version: "Version",
  app: "App name",
  cta: "Call to action",
  item1: "First item",
  item2: "Second item",
  item3: "Third item",
};

/** A field's name in plain words. */
export function fieldLabel(key: string): string {
  const lower = key.toLowerCase();
  // Own keys only: a field named `constructor` is not the object's constructor.
  if (Object.hasOwn(LABELS, lower)) return LABELS[lower] as string;
  const words = key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Choices, not words: they pick a design and are never typed. `screenshot` names the capture a
 * card shows, a file in the bundle, so it is never typed either.
 */
export const CHOICE_FIELDS: ReadonlySet<string> = new Set(["variant", "emphasis", "screenshot"]);

/** The words a person edits first; the rest sit under "More words". */
export const MAIN_FIELDS: readonly string[] = ["title", "summary"];

export interface Variation {
  template: string;
  fields: Record<string, string>;
}

export interface Details {
  raw: Record<string, unknown>;
  template: string;
  fields: Record<string, string>;
  /** The designs offered, empty when there is one. */
  variations: Variation[];
  /** The design drawn now, when there are several. */
  variation: number | undefined;
}

function stringFields(value: unknown): Record<string, string> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

/** The image's details, or undefined when the file is missing or not as expected. */
export function readDetails(text: string | undefined): Details | undefined {
  if (text === undefined) return undefined;
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
    const record = raw as Record<string, unknown>;
    const fields = stringFields(record.fields);
    if (fields === undefined) return undefined;
    const variations: Variation[] = [];
    if (Array.isArray(record.variations)) {
      for (const entry of record.variations) {
        const template = (entry as { template?: unknown })?.template;
        const words = stringFields((entry as { fields?: unknown })?.fields);
        if (typeof template === "string" && words !== undefined) {
          variations.push({ template, fields: words });
        }
      }
    }
    const index = record.variation;
    const variation =
      variations.length < 2
        ? undefined
        : typeof index === "number" &&
            Number.isInteger(index) &&
            index >= 0 &&
            index < variations.length
          ? index
          : 0;
    return {
      raw: record,
      template: typeof record.template === "string" ? record.template : "",
      fields,
      variations: variations.length < 2 ? [] : variations,
      variation,
    };
  } catch {
    return undefined;
  }
}

const LAYOUTS: Record<string, string> = {
  "feature-card:panel": "Card",
  "feature-card:poster": "Poster",
  "feature-card:minimal": "Light",
  "feature-card:": "Card",
  "release-summary:list": "List",
  "release-summary:spotlight": "Spotlight",
  "release-summary:cards": "Cards",
  "release-summary:": "List",
};

/** A design in a few plain words, such as "Poster, bold color". */
export function describeDesign(variation: Variation): string {
  const layout =
    LAYOUTS[`${variation.template}:${variation.fields.variant ?? ""}`] ??
    (variation.template.includes("/") ? "Your template" : "Card");
  const emphasis =
    variation.fields.emphasis === "bold"
      ? ", bold color"
      : variation.fields.emphasis === "quiet"
        ? ", quiet"
        : "";
  return `${layout}${emphasis}`;
}

/** The words of a design a person can edit: everything but the choices. */
export function wordsOf(fields: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(fields).filter(([key]) => !CHOICE_FIELDS.has(key)));
}

export function sameFields(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((key) => a[key] === b[key]);
}

/** The longest alt text kept; each scheduler cuts it again to its own service's limit. */
export const ALT_TEXT_MAX = 1000;

/** Control and format characters as spaces, as the core does: a joiner inside an emoji stays. */
function withoutControls(text: string): string {
  const nonAscii = (at: number) => at >= 0 && at < text.length && text.charCodeAt(at) > 0x7f;
  return text.replace(/[\p{Cc}\p{Cf}]/gu, (char: string, at: number) =>
    (char === "\u200C" || char === "\u200D") && nonAscii(at - 1) && nonAscii(at + 1) ? char : " ",
  );
}

function phrase(text: string | undefined): string {
  return withoutControls(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.\s]+$/u, "");
}

/**
 * The alt text the tool writes by rules from a card's own words, as the core writes it: what
 * the image says. Shown when the file has none of its own.
 */
export function rulesAltText(fields: Record<string, string>): string {
  const lead = [phrase(fields.app), phrase(fields.version)].filter((part) => part !== "").join(" ");
  const sentences = [
    phrase(fields.title ?? fields.headline),
    phrase(fields.summary ?? fields.caption),
  ]
    .filter((part) => part !== "")
    .map((part) => `${part}.`)
    .join(" ");
  const text = lead === "" ? sentences : sentences === "" ? `${lead}.` : `${lead}: ${sentences}`;
  return cutAltText(text);
}

/**
 * Text over `ALT_TEXT_MAX` characters (code points) cut as the core cuts it: at a word, never
 * inside a grapheme, with "…". The same cut keeps a long rules alt equal to the core's.
 */
function cutAltText(text: string): string {
  const count = (part: string) => [...part].length;
  if (count(text) <= ALT_TEXT_MAX) return text;
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const parts = [...segmenter.segment(text)].map((part) => part.segment);
  const room = ALT_TEXT_MAX - count("…");
  let index = 0;
  for (let used = 0; index < parts.length; index++) {
    used += count(parts[index] ?? "");
    if (used > room) break;
  }
  const kept = parts.slice(0, index).join("");
  const atWord = /\s/u.test(parts[index] ?? "") ? kept.length : kept.search(/\s\S*$/u);
  const head = (atWord > 0 ? kept.slice(0, atWord) : kept).trimEnd().replace(/[,;:\-–—]+$/u, "");
  return head === "" ? "" : `${head}…`;
}

/** The image's alt text as saved: its own, or the rules alt when the file has none. */
export function savedAltText(details: Details): string {
  const alt = details.raw.alt;
  return typeof alt === "string" ? alt : rulesAltText(details.fields);
}
