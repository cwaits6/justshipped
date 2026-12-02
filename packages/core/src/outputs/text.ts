// SPDX-License-Identifier: Apache-2.0

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The user-perceived characters of `text`: an emoji family or a letter with combining marks is one. */
export function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (s) => s.segment);
}

export function graphemeLength(text: string): number {
  let count = 0;
  for (const _ of segmenter.segment(text)) count++;
  return count;
}

/**
 * Cuts `text` to at most `limit` graphemes, ellipsis included, without splitting a grapheme.
 * When the limit has no room for the ellipsis the text is cut bare.
 */
export function truncateGraphemes(text: string, limit: number, ellipsis = "…"): string {
  if (limit <= 0) return "";
  const parts = graphemes(text);
  if (parts.length <= limit) return text;
  const room = limit - graphemeLength(ellipsis);
  if (room <= 0) return parts.slice(0, limit).join("");
  return `${parts.slice(0, room).join("").trimEnd()}${ellipsis}`;
}

/** Collapses every run of whitespace, line breaks included, to one space. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
