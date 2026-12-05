// SPDX-License-Identifier: Apache-2.0
// Plain helpers for the template editor: names in plain words, the shape a size uses, and the
// exact text a template is saved as, so the change a save makes can be shown before it is made.
import type { BrandToken, SpecLayout, TemplateSpec, TextSlot } from "@justshipped/sdk";
import { type DiffLine, lineDiff } from "../settings/lineDiff.js";

export type Shape = keyof TemplateSpec["layouts"];

export const SHAPES: { key: Shape; label: string }[] = [
  { key: "wide", label: "Wide" },
  { key: "square", label: "Square" },
  { key: "tall", label: "Tall" },
];

/** The layout a size uses: the renderer's thresholds. */
export function shapeOf(width: number, height: number): Shape {
  const ratio = width / height;
  return ratio >= 1.4 ? "wide" : ratio <= 0.9 ? "tall" : "square";
}

/** The words each field holds, in plain words. Other fields are shown by their name. */
export const FIELD_LABELS: Record<string, string> = {
  title: "Headline",
  summary: "Supporting line",
  version: "Version",
  app: "App name",
  item1: "First new thing",
  item2: "Second new thing",
  item3: "Third new thing",
};

export const fieldLabel = (field: string) => FIELD_LABELS[field] ?? field;

export function slotLabel(slot: TextSlot): string {
  return slot.field === undefined ? `Fixed words: “${slot.text ?? ""}”` : fieldLabel(slot.field);
}

export const COLOR_LABELS: Record<BrandToken, string> = {
  ink: "Ink",
  paper: "Paper",
  accent: "Accent",
  primary: "Primary",
};

export const REGION_LABELS: Record<TextSlot["region"], string> = {
  top: "Top",
  middle: "Middle",
  bottom: "Bottom",
};

/** The text a template is saved as: the server writes exactly this. */
export function specText(spec: TemplateSpec): string {
  return `${JSON.stringify(spec, null, 2)}\n`;
}

/** A spec with one shape's layout changed. */
export function withLayout(
  spec: TemplateSpec,
  shape: Shape,
  change: (layout: SpecLayout) => SpecLayout,
): TemplateSpec {
  return { ...spec, layouts: { ...spec.layouts, [shape]: change(spec.layouts[shape]) } };
}

/** A new slot for a field (or fixed words), sized for where it usually goes. */
export function newSlot(field: string | undefined): TextSlot {
  const base = { region: "bottom", color: "paper", maxLines: 2 } as const;
  if (field === undefined) {
    return {
      ...base,
      text: "New",
      font: "heading",
      size: 22,
      weight: "bold",
      color: "accent",
      maxLines: 1,
      uppercase: true,
    };
  }
  if (field === "title") return { ...base, field, font: "heading", size: 88, weight: "bold" };
  if (field === "version") {
    return {
      ...base,
      field,
      region: "top",
      font: "heading",
      size: 28,
      weight: "bold",
      maxLines: 1,
    };
  }
  return { ...base, field, font: "body", size: 30, weight: "regular", maxLines: 3 };
}

export type DiffRow = DiffLine | { kind: "gap"; count: number };

/** The changed lines with two lines around each change; runs between are counted, not shown. */
export function changedLines(before: string, after: string, context = 2): DiffRow[] {
  const lines = lineDiff(before, after);
  const keep = lines.map(() => false);
  lines.forEach((line, index) => {
    if (line.kind === "same") return;
    for (let at = Math.max(0, index - context); at <= index + context; at++) {
      if (at < keep.length) keep[at] = true;
    }
  });
  const rows: DiffRow[] = [];
  let skipped = 0;
  lines.forEach((line, index) => {
    if (keep[index]) {
      if (skipped > 0) rows.push({ kind: "gap", count: skipped });
      skipped = 0;
      rows.push(line);
    } else {
      skipped++;
    }
  });
  if (skipped > 0 && rows.length > 0) rows.push({ kind: "gap", count: skipped });
  return rows;
}
