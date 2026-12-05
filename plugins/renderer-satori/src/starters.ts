// SPDX-License-Identifier: Apache-2.0
// Declarative starting points, one per look of the shipped templates. The studio's
// **Duplicate** copies one into `templates/<name>.template.json` for a person to change. They
// echo the shipped layouts in the spec's terms; they are not the code templates converted.
import type { SpecLayout, TemplateSpec, TextSlot } from "@justshipped/sdk";

type Shape = keyof TemplateSpec["layouts"];

function slot(field: string, patch: Omit<TextSlot, "field" | "text">): TextSlot {
  return { field, ...patch };
}

function label(text: string, patch: Partial<TextSlot> = {}): TextSlot {
  return {
    text,
    region: "bottom",
    font: "heading",
    size: 22,
    weight: "bold",
    color: "accent",
    maxLines: 1,
    uppercase: true,
    ...patch,
  };
}

/** The same layout for every shape, with the title size and line count tuned to each. */
function perShape(make: (shape: Shape) => SpecLayout): TemplateSpec["layouts"] {
  return { wide: make("wide"), square: make("square"), tall: make("tall") };
}

const card: TemplateSpec = {
  format: 1,
  id: "card",
  name: "Card",
  basedOn: "feature-card",
  width: 1080,
  height: 1080,
  responsive: true,
  layouts: perShape((shape) => ({
    background: { type: "solid", color: "ink" },
    backdrop: true,
    padding: shape === "wide" ? "normal" : "roomy",
    gap: "normal",
    align: "start",
    logo: { position: "top-start", size: "medium", withName: true },
    decoration: "rule",
    slots: [
      label("New release"),
      slot("title", {
        region: "bottom",
        font: "heading",
        size: shape === "wide" ? 84 : 96,
        weight: "bold",
        color: "paper",
        maxLines: shape === "wide" ? 3 : 4,
      }),
      slot("summary", {
        region: "bottom",
        font: "body",
        size: shape === "wide" ? 28 : 32,
        weight: "regular",
        color: "paper",
        opacity: 0.75,
        maxLines: 3,
      }),
    ],
  })),
};

const poster: TemplateSpec = {
  format: 1,
  id: "poster",
  name: "Poster",
  basedOn: "feature-card",
  width: 1080,
  height: 1080,
  responsive: true,
  layouts: perShape((shape) => ({
    background: { type: "solid", color: "accent" },
    backdrop: false,
    padding: "roomy",
    gap: "roomy",
    align: "start",
    logo: { position: "top-start", size: "medium", withName: true },
    decoration: "none",
    slots: [
      slot("version", {
        region: "top",
        font: "heading",
        size: 26,
        weight: "bold",
        color: "ink",
        maxLines: 1,
      }),
      slot("title", {
        region: "bottom",
        font: "heading",
        size: shape === "wide" ? 104 : 128,
        weight: "bold",
        color: "ink",
        maxLines: shape === "wide" ? 3 : 5,
      }),
      slot("summary", {
        region: "bottom",
        font: "body",
        size: 30,
        weight: "regular",
        color: "ink",
        opacity: 0.85,
        maxLines: 2,
      }),
    ],
  })),
};

const minimal: TemplateSpec = {
  format: 1,
  id: "minimal",
  name: "Minimal",
  basedOn: "feature-card",
  width: 1080,
  height: 1080,
  responsive: true,
  layouts: perShape((shape) => ({
    background: { type: "solid", color: "paper" },
    backdrop: false,
    padding: "roomy",
    gap: "normal",
    align: "start",
    logo: { position: "top-start", size: "small", withName: true },
    decoration: "bar",
    slots: [
      slot("version", {
        region: "middle",
        font: "heading",
        size: 26,
        weight: "bold",
        color: "ink",
        opacity: 0.8,
        maxLines: 1,
      }),
      slot("title", {
        region: "middle",
        font: "heading",
        size: shape === "wide" ? 76 : 92,
        weight: "bold",
        color: "ink",
        maxLines: 4,
      }),
      slot("summary", {
        region: "middle",
        font: "body",
        size: 28,
        weight: "regular",
        color: "ink",
        opacity: 0.75,
        maxLines: 3,
      }),
    ],
  })),
};

const summary: TemplateSpec = {
  format: 1,
  id: "summary",
  name: "Summary",
  basedOn: "release-summary",
  width: 1200,
  height: 675,
  responsive: true,
  layouts: perShape((shape) => ({
    background: { type: "gradient", from: "ink", to: "primary", angle: 135 },
    backdrop: true,
    padding: "normal",
    gap: shape === "tall" ? "roomy" : "normal",
    align: "start",
    logo: { position: "top-start", size: "small", withName: true },
    decoration: "none",
    slots: [
      slot("version", {
        region: "top",
        font: "heading",
        size: shape === "wide" ? 72 : 96,
        weight: "bold",
        color: "accent",
        maxLines: 1,
      }),
      label("What's new", { region: "middle", color: "paper", opacity: 0.8 }),
      ...["item1", "item2", "item3"].map((field) =>
        slot(field, {
          region: "middle",
          font: "body",
          size: shape === "wide" ? 32 : 38,
          weight: "bold",
          color: "paper",
          maxLines: 2,
        }),
      ),
    ],
  })),
};

/** Specs to start a new template from, each a copy so a caller may change it. */
export function starterSpecs(): TemplateSpec[] {
  return structuredClone([card, poster, minimal, summary]);
}
