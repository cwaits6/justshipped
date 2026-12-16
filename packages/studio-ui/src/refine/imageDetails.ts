// SPDX-License-Identifier: Apache-2.0
// The small file beside each image records how it was drawn: the template, its words, and the
// designs it was offered in. These helpers read it in plain terms for the image editor.
import {
  IMAGE_CHOICE_FIELDS,
  type ImageSidecar,
  type ImageVariation,
  imageWords,
  readImageSidecar,
} from "@justshipped/sdk";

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

// Reading and saving the file is shared with the CLI's `image` command.
export const CHOICE_FIELDS = IMAGE_CHOICE_FIELDS;

/** The words a person edits first; the rest sit under "More words". */
export const MAIN_FIELDS: readonly string[] = ["title", "summary"];

export type Variation = ImageVariation;
export type Details = ImageSidecar;

/** The image's details, or undefined when the file is missing or not as expected. */
export const readDetails = readImageSidecar;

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
export const wordsOf = imageWords;

export function sameFields(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((key) => a[key] === b[key]);
}
