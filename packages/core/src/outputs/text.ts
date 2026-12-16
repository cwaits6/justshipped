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

const CONTROL = /[\p{Cc}\p{Cf}]/gu;
const JOINERS = new Set(["‌", "‍"]);

function nonAscii(text: string, at: number): boolean {
  return at >= 0 && at < text.length && text.charCodeAt(at) > 0x7f;
}

/**
 * `text` with every control and format character (C0, DEL, C1, bidi overrides, zero-width
 * marks) made a space: a screen reader would read them out or a service would refuse them.
 * Line breaks stay when `lines` is set. A zero-width joiner or non-joiner between two non-ASCII
 * characters stays too: it joins an emoji or shapes a word, and a credential is ASCII.
 */
export function withoutControls(text: string, lines = false): string {
  return text.replace(CONTROL, (char: string, at: number) =>
    (lines && char === "\n") ||
    (JOINERS.has(char) && nonAscii(text, at - 1) && nonAscii(text, at + 1))
      ? char
      : " ",
  );
}
