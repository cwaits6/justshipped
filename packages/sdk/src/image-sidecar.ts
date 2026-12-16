// SPDX-License-Identifier: Apache-2.0
// The small file beside each image (its sidecar) records how it was drawn: the template, its
// words, and the designs it was offered in. Read and rewritten here for the studio's image
// editor and the CLI's `image` command alike, so a design picked or words typed in either
// place save the same file.

/**
 * Choices, not words: they pick a design and are never typed. `screenshot` names the capture a
 * card shows, a file in the bundle, so it is never typed either.
 */
export const IMAGE_CHOICE_FIELDS: ReadonlySet<string> = new Set([
  "variant",
  "emphasis",
  "screenshot",
]);

export interface ImageVariation {
  template: string;
  fields: Record<string, string>;
}

export interface ImageSidecar {
  /** The whole file as read: every key a save does not change is written back as it was. */
  raw: Record<string, unknown>;
  template: string;
  fields: Record<string, string>;
  /** The designs offered, empty when there is one. */
  variations: ImageVariation[];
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

/** The image's sidecar, or undefined when the text is missing or not as expected. */
export function readImageSidecar(text: string | undefined): ImageSidecar | undefined {
  if (text === undefined) return undefined;
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
    const record = raw as Record<string, unknown>;
    const fields = stringFields(record.fields);
    if (fields === undefined) return undefined;
    // A list with an entry not as expected is not offered at all: skipping the entry would
    // shift every later design off the index `variation` names.
    let variations: ImageVariation[] = [];
    if (Array.isArray(record.variations)) {
      for (const entry of record.variations) {
        const template = (entry as { template?: unknown })?.template;
        const words = stringFields((entry as { fields?: unknown })?.fields);
        if (typeof template !== "string" || words === undefined) {
          variations = [];
          break;
        }
        variations.push({ template, fields: words });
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

/** The words of a design a person can edit: everything but the choices. */
export function imageWords(fields: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(fields).filter(([key]) => !IMAGE_CHOICE_FIELDS.has(key)),
  );
}

/** What a save sets: the design drawn, its fields, and the picture behind the words. */
export interface ImageChoice {
  template: string;
  fields: Record<string, string>;
  /** The design picked, when the sidecar offers several. */
  variation?: number | undefined;
  /**
   * The picture behind the words: undefined keeps what the file named, null takes it away, a
   * path puts that picture there.
   */
  backdrop?: string | null | undefined;
  /** The image's alt text: undefined keeps what the file held (or its absence). */
  alt?: string | undefined;
}

/** The sidecar's new text: every other key kept as it was, in the format the studio saves. */
export function imageSidecarText(sidecar: ImageSidecar, choice: ImageChoice): string {
  const { backdrop: saved, ...rest } = sidecar.raw;
  const backdrop = choice.backdrop === undefined ? saved : (choice.backdrop ?? undefined);
  const next = {
    ...rest,
    template: choice.template,
    fields: choice.fields,
    ...(choice.variation === undefined ? {} : { variation: choice.variation }),
    ...(backdrop === undefined ? {} : { backdrop }),
    ...(choice.alt === undefined ? {} : { alt: choice.alt }),
  };
  return `${JSON.stringify(next, null, 2)}\n`;
}

/**
 * Picking design `index` (from 0): its template and its own fields, words included. Picking the
 * design drawn now keeps its saved words, edits included.
 */
export function pickImageDesign(sidecar: ImageSidecar, index: number): ImageChoice {
  const variation = sidecar.variations[index];
  if (variation === undefined) throw new RangeError("No such design.");
  if (index === sidecar.variation) {
    return { template: sidecar.template, fields: sidecar.fields, variation: index };
  }
  return {
    template: variation.template,
    fields: { ...variation.fields, ...imageWords(variation.fields) },
    variation: index,
  };
}

/** The design drawn now with some of its words replaced. Choices are never set as words. */
export function setImageWords(sidecar: ImageSidecar, words: Record<string, string>): ImageChoice {
  return {
    template: sidecar.template,
    fields: { ...sidecar.fields, ...imageWords(words) },
    variation: sidecar.variation,
  };
}
